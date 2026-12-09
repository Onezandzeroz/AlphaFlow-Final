import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { auditCreate, auditUpdate, requestMetadata } from '@/lib/audit';
import { logger } from '@/lib/logger';
import { tenantFilter, companyScope, Permission, type AuthContext } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { notifyDataChanges } from '@/lib/notify-data-change';
import { batchMatch, batchAiMatch } from '@/lib/matching-engine';
import { LLMError, llmErrorUserMessage } from '@/lib/openrouter';

// Helper to round to 2 decimals
const r = (n: number) => Math.round(n * 100) / 100;

// Mark a bank statement as reconciled iff it has no UNMATCHED or AI_SUGGESTED
// lines left. (AI_SUGGESTED counts as not-yet-reconciled — the user must
// accept or reject each suggestion.)
async function checkStatementReconciled(statementId: string): Promise<void> {
  const pending = await db.bankStatementLine.count({
    where: {
      bankStatementId: statementId,
      reconciliationStatus: { in: ['UNMATCHED', 'AI_SUGGESTED'] },
    },
  });
  if (pending === 0) {
    await db.bankStatement.update({
      where: { id: statementId },
      data: { reconciled: true, reconciledAt: new Date() },
    });
  }
}

// ── Received e-invoice settlement ──────────────────────────────────
// When a bank-recon match links a bank payment to a PAYABLES-group
// JournalEntryLine, check if that line belongs to a JournalEntry created
// from a posted ReceivedInvoice. If so, flip the invoice POSTED → SETTLED
// (afregnet). Reversed on unmatch.
//
// This closes the gap: previously posted e-invoices stayed POSTED forever
// with no payment tracking. Now a verified bank match marks them as
// "afregnet", and the Køb & Kvittering stats + badges reflect the real
// outstanding/settled picture.
async function maybeSettleReceivedInvoice(
  journalLineId: string,
  bankLineId: string,
  ctx: AuthContext
): Promise<{ invoiceId: string | null; settled: boolean }> {
  try {
    const jl = await db.journalEntryLine.findUnique({
      where: { id: journalLineId },
      include: { journalEntry: true, account: true },
    });
    if (!jl) return { invoiceId: null, settled: false };

    // Only PAYABLES-group lines can settle a received invoice — that's the
    // supplier-liability side of the posted e-invoice's accrual JE.
    if (jl.account?.group !== 'PAYABLES') return { invoiceId: null, settled: false };

    // Find the ReceivedInvoice that owns this JournalEntry (via the bare
    // journalEntryId FK string — no Prisma @relation on this field).
    const ri = await db.receivedInvoice.findFirst({
      where: {
        journalEntryId: jl.journalEntryId,
        companyId: ctx.activeCompanyId!,
      },
    });
    if (!ri || ri.status !== 'POSTED') return { invoiceId: ri?.id ?? null, settled: false };

    await db.receivedInvoice.update({
      where: { id: ri.id },
      data: {
        status: 'SETTLED',
        settledAt: new Date(),
        settledBy: ctx.id,
        settledByBankStatementLineId: bankLineId,
      },
    });

    logger.info(
      `Received invoice ${ri.invoiceNumber} settled by bank line ${bankLineId}`
    );
    return { invoiceId: ri.id, settled: true };
  } catch (err) {
    logger.warn('maybeSettleReceivedInvoice failed (non-fatal):', err);
    return { invoiceId: null, settled: false };
  }
}

// Reverse the settlement when a bank line is unmatched. Finds any
// ReceivedInvoice settled by this bank line and flips it SETTLED → POSTED.
async function maybeUnsettleReceivedInvoice(
  bankLineId: string,
  ctx: AuthContext
): Promise<void> {
  try {
    const ri = await db.receivedInvoice.findFirst({
      where: {
        settledByBankStatementLineId: bankLineId,
        companyId: ctx.activeCompanyId!,
      },
    });
    if (!ri || ri.status !== 'SETTLED') return;

    await db.receivedInvoice.update({
      where: { id: ri.id },
      data: {
        status: 'POSTED',
        settledAt: null,
        settledBy: null,
        settledByBankStatementLineId: null,
      },
    });

    logger.info(
      `Received invoice ${ri.invoiceNumber} unsettled (bank line ${bankLineId} unmatched)`
    );
  } catch (err) {
    logger.warn('maybeUnsettleReceivedInvoice failed (non-fatal):', err);
  }
}

// GET candidates for manual matching
async function getCandidates(request: Request, ctx: AuthContext) {
  const { searchParams } = new URL(request.url);
  const bankLineId = searchParams.get('bankLineId');

  if (!bankLineId) {
    return NextResponse.json({ error: 'Missing bankLineId parameter' }, { status: 400 });
  }

  // Fetch the bank statement line
  const bankLine = await db.bankStatementLine.findUnique({
    where: { id: bankLineId },
    include: { bankStatement: true },
  });

  const scope = companyScope(ctx);
  if (!bankLine || (scope.companyId && bankLine.bankStatement.companyId !== scope.companyId)) {
    return NextResponse.json({ error: 'Bank statement line not found' }, { status: 404 });
  }

  // Find bank + payables accounts (filtered by tenant).
  // PAYABLES accounts are included so the user can match a bank payment
  // directly to the supplier-liability line of a posted received e-invoice's
  // accrual JournalEntry — which triggers settlement (POSTED → SETTLED).
  const bankAccounts = await db.account.findMany({
    where: {
      ...tenantFilter(ctx),
      group: { in: ['BANK', 'PAYABLES'] },
      isActive: true,
    },
  });

  const bankAccountIds = bankAccounts.map((a) => a.id);
  if (bankAccountIds.length === 0) {
    return NextResponse.json({ candidates: [] });
  }

  // Fetch unmatched journal entry lines on bank accounts within ±30 days.
  //
  // The wider ±30 day window (vs ±7 for auto-match) gives the user a broader
  // pool of candidates when manually matching — a bank line from Aug 7 might
  // correspond to a JE from late July or mid-August. We NO LONGER hard-filter
  // by amount; instead we sort by amount proximity (closest first) so the
  // most likely matches appear at the top, while still showing less-likely
  // candidates for the user to choose from.
  //
  // EXCLUDED from candidates:
  //   • cancelled JEs (journalEntry.cancelled = true)
  //   • Reversal JEs (reference starts with 'REVERSAL-') — these are the
  //     counter-entries created when a transaction is cancelled. They net
  //     the original to zero, so matching them would double-count.
  //   • JEs belonging to cancelled Transactions — the original booking of a
  //     cancelled transaction should not be offered as a match candidate.
  //     Detected via reference pattern 'TX-<id8>' where the Transaction row
  //     has cancelled: true. (We can't join Transaction here directly, so we
  //     exclude by the REVERSAL-* pattern + cancelled flag, which covers the
  //     practical cases.)
  const lineDate = new Date(bankLine.date);
  const searchStart = new Date(lineDate);
  searchStart.setDate(searchStart.getDate() - 30);
  const searchEnd = new Date(lineDate);
  searchEnd.setDate(searchEnd.getDate() + 30);

  const journalLines = await db.journalEntryLine.findMany({
    where: {
      accountId: { in: bankAccountIds },
      journalEntry: {
        ...companyScope(ctx),
        status: 'POSTED',
        cancelled: false,
        // Exclude reversal (counter) entries from cancelled transactions —
        // they net the original to zero and must not be match candidates.
        NOT: {
          reference: { startsWith: 'REVERSAL-' },
        },
        date: { gte: searchStart, lte: searchEnd },
      },
      bankMatches: { none: {} }, // Not already matched
    },
    include: {
      account: true,
      journalEntry: true,
    },
    orderBy: { journalEntry: { date: 'asc' } },
  });

  const candidates = journalLines
    .map((jl) => {
      const jlAmount = Number(jl.debit) > 0 ? Number(jl.debit) : -Number(jl.credit);
      return {
        id: jl.id,
        date: jl.journalEntry.date.toISOString().split('T')[0],
        description: jl.journalEntry.description || jl.journalEntry.reference || '',
        accountNumber: jl.account.number,
        accountName: jl.account.name,
        debit: r(Number(jl.debit) || 0),
        credit: r(Number(jl.credit) || 0),
        // Sign convention: debit (money in) = positive, credit (money out) = negative.
        amount: r(jlAmount), // Bank perspective
        // Amount difference for sorting (closest amounts first)
        _amountDiff: Math.abs(jlAmount - Number(bankLine.amount)),
      };
    })
    // Sort by amount proximity (closest first), then by date proximity
    .sort((a, b) => {
      const diffDiff = a._amountDiff - b._amountDiff;
      if (Math.abs(diffDiff) > 0.01) return diffDiff;
      // If amounts are equally close, sort by date proximity
      const aDate = new Date(a.date).getTime();
      const bDate = new Date(b.date).getTime();
      const aDateDiff = Math.abs(aDate - lineDate.getTime());
      const bDateDiff = Math.abs(bDate - lineDate.getTime());
      return aDateDiff - bDateDiff;
    })
    .slice(0, 50) // Limit to 50 candidates to keep the UI manageable
    // Remove the internal _amountDiff field from the response
    .map(({ _amountDiff, ...rest }) => rest);

  return NextResponse.json({ candidates });
}

// Run AI-assisted matching on all unmatched lines
async function runAiMatch(request: Request, ctx: AuthContext) {
  try {
    const { searchParams } = new URL(request.url);
    const statementId = searchParams.get('statementId');

    // Find unmatched bank statement lines
    const lineWhere: Record<string, unknown> = {
      reconciliationStatus: 'UNMATCHED',
      bankStatement: { ...tenantFilter(ctx) },
    };

    if (statementId) {
      lineWhere.bankStatementId = statementId;
    }

    const unmatchedLines = await db.bankStatementLine.findMany({
      where: lineWhere,
      include: { bankStatement: true },
      take: 50,
    });

    if (unmatchedLines.length === 0) {
      return NextResponse.json({ matches: [], message: 'Ingen uafstemte linjer' });
    }

    // Get bank accounts
    const bankAccounts = await db.account.findMany({
      where: { ...tenantFilter(ctx), group: 'BANK', isActive: true },
    });

    if (bankAccounts.length === 0) {
      return NextResponse.json({ matches: [], message: 'Ingen bankkonti fundet' });
    }

    // Get journal lines for matching.
    //
    // EXCLUDE cancelled + reversal JEs — counter-entries from cancelled
    // transactions must not be offered as auto-match or AI-match candidates.
    // (see getCandidates above for the full rationale.)
    const bankAccountIds = bankAccounts.map(a => a.id);
    const journalLines = await db.journalEntryLine.findMany({
      where: {
        accountId: { in: bankAccountIds },
        journalEntry: {
          ...companyScope(ctx),
          status: 'POSTED',
          cancelled: false,
          NOT: {
            reference: { startsWith: 'REVERSAL-' },
          },
        },
        bankMatches: { none: {} },
      },
      include: { account: true, journalEntry: true },
    });

    if (journalLines.length === 0) {
      return NextResponse.json({ matches: [], message: 'Ingen journalposter at matche mod' });
    }

    // Use matching engine (static import — no longer dynamic now that the AI
    // path calls OpenRouter directly instead of the sandbox-only SDK).
    const bankLineInputs = unmatchedLines.map(l => ({
      id: l.id,
      date: new Date(l.date),
      description: l.description,
      reference: l.reference,
      amount: Number(l.amount),
    }));

    const journalLineInputs = journalLines.map(jl => ({
      id: jl.id,
      date: new Date(jl.journalEntry.date),
      description: jl.journalEntry.description || jl.journalEntry.reference || '',
      accountNumber: jl.account.number,
      accountName: jl.account.name,
      // Sign convention: debit (money INTO bank) = positive bank statement amount;
      // credit (money OUT of bank) = negative bank statement amount.
      // This matches the normal Danish bank statement convention where
      // incoming payments are positive and outgoing are negative.
      amount: Number(jl.debit) > 0 ? Number(jl.debit) : -Number(jl.credit),
    }));

    // First run rule-based + fuzzy matching (synchronous, deterministic)
    const ruleMatches = batchMatch(bankLineInputs, journalLineInputs, {
      autoMatchThreshold: 0.95,
    });

    // Then run batched AI matching on the remaining unmatched lines.
    // batchAiMatch packs up to 10 bank lines into a single LLM call.
    const aiCandidates = bankLineInputs.filter(bl => !ruleMatches.has(bl.id));
    let aiError: string | null = null;
    let aiMatches: Map<string, import('@/lib/matching-engine').MatchCandidate> = new Map();
    try {
      aiMatches = await batchAiMatch(aiCandidates, journalLineInputs, {
        aiConfidenceThreshold: 0.80,
        batchSize: 10,
      });
    } catch (error) {
      // Surface a user-facing error for AI failures (missing key, rate limit,
      // etc.) while keeping the rule-based matches already found.
      if (error instanceof LLMError) {
        aiError = llmErrorUserMessage(error.kind);
        logger.warn(`[AI match] LLM error (kind=${error.kind}): ${error.message}`);
      } else {
        aiError = 'AI-matchning fejlte uventet.';
        logger.error('[AI match] Unexpected error:', error);
      }
    }

    // Combine results
    const allMatches = new Map([...ruleMatches, ...aiMatches]);

    // Apply matches
    let autoMatched = 0;
    let suggested = 0;

    for (const [bankLineId, match] of allMatches) {
      const status = match.confidence >= 0.95 ? 'MATCHED' : 'AI_SUGGESTED';
      await db.bankStatementLine.update({
        where: { id: bankLineId },
        data: {
          reconciliationStatus: status,
          matchedJournalLineId: match.journalLineId,
          matchedAt: new Date(),
          matchConfidence: match.confidence,
          matchMethod: match.method,
          aiReasons: match.reasons.join(' · ') || null,
        },
      });

      if (status === 'MATCHED') {
        autoMatched++;
      } else {
        suggested++;
      }
    }

    // Check statement reconciliation status
    const statementIds = [...new Set(unmatchedLines.map(l => l.bankStatementId))];
    for (const stmtId of statementIds) {
      const unmatchedCount = await db.bankStatementLine.count({
        where: {
          bankStatementId: stmtId,
          reconciliationStatus: { in: ['UNMATCHED'] },
        },
      });
      if (unmatchedCount === 0) {
        await db.bankStatement.update({
          where: { id: stmtId },
          data: { reconciled: true, reconciledAt: new Date() },
        });
      }
    }

    return NextResponse.json({
      matches: Array.from(allMatches.entries()).map(([id, m]) => ({
        bankLineId: id,
        ...m,
        reasons: m.reasons,
      })),
      summary: {
        totalUnmatched: unmatchedLines.length,
        autoMatched,
        suggested,
        remaining: unmatchedLines.length - autoMatched - suggested,
        aiError,
      },
    });
  } catch (error) {
    logger.error('AI match error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// GET - List bank statements or get matching candidates
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx) => {
    try {
      const { searchParams } = new URL(request.url);
      const action = searchParams.get('action');

      // Handle candidates action for manual matching
      if (action === 'candidates') {
        return getCandidates(request, ctx);
      }

      // Handle AI match action
      if (action === 'ai-match') {
        return runAiMatch(request, ctx);
      }

      const statusFilter = searchParams.get('status') || 'all';

      const where: Record<string, unknown> = { ...tenantFilter(ctx) };

      if (statusFilter === 'unmatched') {
        where.lines = {
          some: { reconciliationStatus: 'UNMATCHED' },
        };
      } else if (statusFilter === 'matched') {
        where.reconciled = true;
      }

      const statements = await db.bankStatement.findMany({
        where,
        orderBy: { startDate: 'desc' },
        include: {
          lines: {
            include: {
              matchedJournalLine: {
                include: {
                  account: true,
                  journalEntry: true,
                },
              },
            },
            orderBy: { date: 'asc' },
          },
        },
      });

      // ── Unreconciled journal entries (always-on stat) ──────────────
      //
      // POSTED, non-cancelled entries that have BANK-account lines but none
      // of their lines are matched to a bank statement line. Entries without
      // bank lines (depreciation, accruals, cash-only entries…) are excluded —
      // they can never be reconciled against a bank statement. The BANK group
      // mirrors what the matching engine targets (group: 'BANK').
      //
      // Returned regardless of whether any bank connection or statement
      // exists, so the page can always show the outstanding reconciliation
      // work — the count + the net unexplained bank movement
      // (Σ debit − Σ credit over the unreconciled bank lines).
      const [unreconciledEntries, matchableEntryCount] = await Promise.all([
        db.journalEntry.findMany({
          where: {
            ...tenantFilter(ctx),
            status: 'POSTED',
            cancelled: false,
            AND: [
              { lines: { some: { account: { group: 'BANK' } } } },
              { lines: { none: { bankMatches: { some: {} } } } },
            ],
          },
          // Only the bank lines are needed for the outstanding amount
          include: {
            lines: {
              where: { account: { group: 'BANK' } },
              select: { debit: true, credit: true },
            },
          },
        }),
        db.journalEntry.count({
          where: {
            ...tenantFilter(ctx),
            status: 'POSTED',
            cancelled: false,
            lines: { some: { account: { group: 'BANK' } } },
          },
        }),
      ]);

      const unreconciledAmount = r(
        unreconciledEntries.reduce(
          (sum, e) =>
            sum +
            e.lines.reduce(
              (s, l) => s + (Number(l.debit) || 0) - (Number(l.credit) || 0),
              0
            ),
          0
        )
      );

      return NextResponse.json({
        bankStatements: statements,
        unreconciledEntries: {
          count: unreconciledEntries.length,
          totalCount: matchableEntryCount,
          amount: unreconciledAmount,
        },
      });
    } catch (error) {
      logger.error('List bank statements error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

// POST - Import a bank statement
export const POST = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.BANK_SYNC] },
  async (request, ctx) => {
    try {
      const body = await request.json();
      const { bankAccount, lines, fileName, importSource, bankConnectionId } = body;

      if (!bankAccount || !lines || !Array.isArray(lines) || lines.length === 0) {
        return NextResponse.json(
          { error: 'Missing required fields: bankAccount and lines array' },
          { status: 400 }
        );
      }

      // Validate each line
      for (const line of lines) {
        if (!line.date || !line.description || typeof line.amount !== 'number' || typeof line.balance !== 'number') {
          return NextResponse.json(
            { error: 'Each line must have date (string), description (string), amount (number), and balance (number)' },
            { status: 400 }
          );
        }
      }

      // Sort lines by date
      const sortedLines = [...lines].sort((a: { date: string }, b: { date: string }) =>
        new Date(a.date).getTime() - new Date(b.date).getTime()
      );

      const startDate = new Date(sortedLines[0].date);
      const endDate = new Date(sortedLines[sortedLines.length - 1].date);
      const openingBalance = Number(sortedLines[0].balance) - Number(sortedLines[0].amount);
      const closingBalance = Number(sortedLines[sortedLines.length - 1].balance);

      // Fetch journal entry lines for the bank account for auto-matching
      const bankAccounts = await db.account.findMany({
        where: {
          ...tenantFilter(ctx),
          group: 'BANK',
          isActive: true,
        },
      });

      // Also try to match by account number if provided
      const matchedBankAccount = bankAccounts.find(
        (a) => a.number === bankAccount || a.name.toLowerCase().includes(bankAccount.toLowerCase())
      );

      // Fetch all journal entry lines on bank accounts for the statement period
      const statementStart = new Date(startDate);
      statementStart.setDate(statementStart.getDate() - 3);
      const statementEnd = new Date(endDate);
      statementEnd.setDate(statementEnd.getDate() + 3);

      const bankAccountIds = bankAccounts.map((a) => a.id);
      const journalLines = bankAccountIds.length > 0
        ? await db.journalEntryLine.findMany({
            where: {
              accountId: { in: bankAccountIds },
              journalEntry: {
                ...tenantFilter(ctx),
                status: 'POSTED',
                cancelled: false,
                // Exclude reversal (counter) entries from cancelled transactions.
                NOT: {
                  reference: { startsWith: 'REVERSAL-' },
                },
                date: {
                  gte: statementStart,
                  lte: statementEnd,
                },
              },
            },
            include: {
              account: true,
              journalEntry: true,
            },
          })
        : [];

      // Create the bank statement with lines
      const statement = await db.bankStatement.create({
        data: {
          bankAccount,
          startDate,
          endDate,
          openingBalance: Math.round(openingBalance * 100) / 100,
          closingBalance: Math.round(closingBalance * 100) / 100,
          fileName: fileName || null,
          importSource: importSource || 'csv',
          bankConnectionId: bankConnectionId || null,
          userId: ctx.id,
          companyId: ctx.activeCompanyId!,
          lines: {
            create: sortedLines.map((line: { date: string; description: string; reference?: string; amount: number; balance: number }) => ({
              companyId: ctx.activeCompanyId!,
              date: new Date(line.date),
              description: line.description,
              reference: line.reference || null,
              amount: Math.round(Number(line.amount) * 100) / 100,
              balance: Math.round(Number(line.balance) * 100) / 100,
              reconciliationStatus: 'UNMATCHED',
            })),
          },
        },
        include: {
          lines: true,
        },
      });

      // Auto-match: match by exact amount ±0.01, within date range ±3 days
      let matchedCount = 0;
      const usedJournalLineIds = new Set<string>();

      for (const bankLine of statement.lines) {
        const bankLineDate = new Date(bankLine.date);
        let bestMatchId: string | null = null;

        for (const jl of journalLines) {
          if (usedJournalLineIds.has(jl.id)) continue;

          const jlDate = new Date(jl.journalEntry.date);
          const daysDiff = Math.abs(bankLineDate.getTime() - jlDate.getTime()) / (1000 * 60 * 60 * 24);

          if (daysDiff > 3) continue;

          // Sign convention: debit (money in) = positive, credit (money out) = negative.
          // Matches normal bank statement convention (incoming = +, outgoing = -).
          const journalAmount = Number(jl.debit) > 0 ? Number(jl.debit) : -Number(jl.credit);
          const amountDiff = Math.abs(Number(bankLine.amount) - journalAmount);

          if (amountDiff <= 0.01) {
            bestMatchId = jl.id;
            break;
          }
        }

        if (bestMatchId) {
          usedJournalLineIds.add(bestMatchId);
          await db.bankStatementLine.update({
            where: { id: bankLine.id },
            data: {
              reconciliationStatus: 'MATCHED',
              matchedJournalLineId: bestMatchId,
              matchedAt: new Date(),
            },
          });
          matchedCount++;
        }
      }

      // Update statement reconciled status if all lines are matched
      const unmatchedCount = await db.bankStatementLine.count({
        where: {
          bankStatementId: statement.id,
          reconciliationStatus: 'UNMATCHED',
        },
      });

      if (unmatchedCount === 0 && statement.lines.length > 0) {
        await db.bankStatement.update({
          where: { id: statement.id },
          data: {
            reconciled: true,
            reconciledAt: new Date(),
          },
        });
      }

      // Re-fetch with relations for response
      const updatedStatement = await db.bankStatement.findUnique({
        where: { id: statement.id },
        include: {
          lines: {
            include: {
              matchedJournalLine: {
                include: {
                  account: true,
                  journalEntry: true,
                },
              },
            },
            orderBy: { date: 'asc' },
          },
        },
      });

      await auditCreate(
        ctx.id,
        'BankStatement',
        statement.id,
        {
          bankAccount,
          lineCount: lines.length,
          matchedCount,
          startDate: startDate.toISOString(),
          endDate: endDate.toISOString(),
        },
        requestMetadata(request),
        ctx.activeCompanyId
      );

      notifyDataChanges([
        { scope: 'bank-reconciliation', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
      ]).catch(() => {});

      return NextResponse.json(
        {
          bankStatement: updatedStatement,
          autoMatchResults: {
            totalLines: lines.length,
            matched: matchedCount,
            unmatched: lines.length - matchedCount,
          },
        },
        { status: 201 }
      );
    } catch (error) {
      logger.error('Import bank statement error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

// PUT - Manual match/unmatch
export const PUT = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.BANK_SYNC] },
  async (request, ctx) => {
    try {
      const body = await request.json();
      const { bankLineId, journalLineId, action } = body;

      if (!bankLineId || !action || !['match', 'unmatch', 'accept-ai'].includes(action)) {
        return NextResponse.json(
          { error: 'Missing required fields: bankLineId and action ("match", "unmatch", or "accept-ai")' },
          { status: 400 }
        );
      }

      if ((action === 'match' || action === 'accept-ai') && !journalLineId) {
        return NextResponse.json(
          { error: 'journalLineId is required for match/accept-ai actions' },
          { status: 400 }
        );
      }

      // Find the bank statement line and verify tenant ownership.
      // NOTE: the previous check used `bankStatement.userId !== ctx.id`, which
      // blocked any team member who wasn't the original importer (e.g. an
      // ACCOUNTANT reconciling a statement the OWNER imported). We now scope
      // by company, which is correct for multi-member tenants.
      const scope = companyScope(ctx);
      const bankLine = await db.bankStatementLine.findUnique({
        where: { id: bankLineId },
        include: {
          bankStatement: true,
        },
      });

      if (!bankLine || (scope.companyId && bankLine.bankStatement.companyId !== scope.companyId)) {
        return NextResponse.json(
          { error: 'Bank statement line not found' },
          { status: 404 }
        );
      }

      if (action === 'accept-ai') {
        // Accept an AI suggestion: promote AI_SUGGESTED → MATCHED while
        // preserving the AI match method + confidence for the audit trail
        // (unlike 'match' which overwrites to MANUAL/manual/1.0).
        if (bankLine.reconciliationStatus !== 'AI_SUGGESTED') {
          return NextResponse.json(
            { error: 'Kun AI-forslag kan accepteres med denne handling. / Only AI suggestions can be accepted with this action.' },
            { status: 400 }
          );
        }

        // Verify the journal line exists and belongs to the same tenant
        const journalLine = await db.journalEntryLine.findFirst({
          where: { id: journalLineId, journalEntry: { ...companyScope(ctx) } },
        });
        if (!journalLine) {
          return NextResponse.json(
            { error: 'Journal entry line not found' },
            { status: 404 }
          );
        }

        const oldData = {
          reconciliationStatus: bankLine.reconciliationStatus,
          matchedJournalLineId: bankLine.matchedJournalLineId,
        };

        const updatedLine = await db.bankStatementLine.update({
          where: { id: bankLineId },
          data: {
            reconciliationStatus: 'MATCHED',
            matchedJournalLineId: journalLineId,
            matchedAt: new Date(),
            // Preserve the AI provenance
            matchMethod: bankLine.matchMethod || 'ai',
            matchConfidence: bankLine.matchConfidence ?? 0.9,
          },
          include: {
            matchedJournalLine: {
              include: {
                account: true,
                journalEntry: true,
              },
            },
          },
        });

        await auditUpdate(
          ctx.id,
          'BankStatement',
          bankLine.bankStatementId,
          oldData,
          { reconciliationStatus: 'MATCHED', matchedJournalLineId: journalLineId, action: 'accept-ai' },
          { ...requestMetadata(request), bankLineId, journalLineId, action: 'accept-ai' },
          ctx.activeCompanyId
        );

        await checkStatementReconciled(bankLine.bankStatementId);
        // If the matched JE line is the PAYABLES line of a posted received
        // e-invoice, settle it (POSTED → SETTLED / afregnet).
        await maybeSettleReceivedInvoice(journalLineId, bankLineId, ctx);
        notifyDataChanges([
          { scope: 'bank-reconciliation', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'received-invoices', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
        ]).catch(() => {});

        return NextResponse.json({ bankStatementLine: updatedLine });
      }

      if (action === 'match') {
        // Verify the journal line exists and belongs to the same tenant
        const journalLine = await db.journalEntryLine.findFirst({
          where: { id: journalLineId, journalEntry: { ...companyScope(ctx) } },
        });

        if (!journalLine) {
          return NextResponse.json(
            { error: 'Journal entry line not found' },
            { status: 404 }
          );
        }

        const oldData = {
          reconciliationStatus: bankLine.reconciliationStatus,
          matchedJournalLineId: bankLine.matchedJournalLineId,
        };

        const updatedLine = await db.bankStatementLine.update({
          where: { id: bankLineId },
          data: {
            reconciliationStatus: 'MANUAL',
            matchedJournalLineId: journalLineId,
            matchedAt: new Date(),
            matchMethod: 'manual',
            matchConfidence: 1.0,
          },
          include: {
            matchedJournalLine: {
              include: {
                account: true,
                journalEntry: true,
              },
            },
          },
        });

        await auditUpdate(
          ctx.id,
          'BankStatement',
          bankLine.bankStatementId,
          oldData,
          {
            reconciliationStatus: 'MANUAL',
            matchedJournalLineId: journalLineId,
          },
          { ...requestMetadata(request), bankLineId, journalLineId, action },
          ctx.activeCompanyId
        );

        // Check if all lines of the statement are now matched
        const unmatchedCount = await db.bankStatementLine.count({
          where: {
            bankStatementId: bankLine.bankStatementId,
            reconciliationStatus: 'UNMATCHED',
          },
        });

        if (unmatchedCount === 0) {
          await db.bankStatement.update({
            where: { id: bankLine.bankStatementId },
            data: {
              reconciled: true,
              reconciledAt: new Date(),
            },
          });
        }

        // If the matched JE line is the PAYABLES line of a posted received
        // e-invoice, settle it (POSTED → SETTLED / afregnet).
        await maybeSettleReceivedInvoice(journalLineId, bankLineId, ctx);
        notifyDataChanges([
          { scope: 'bank-reconciliation', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'received-invoices', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
        ]).catch(() => {});

        return NextResponse.json({ bankStatementLine: updatedLine });
      } else {
        // Unmatch
        const oldData = {
          reconciliationStatus: bankLine.reconciliationStatus,
          matchedJournalLineId: bankLine.matchedJournalLineId,
        };

        const updatedLine = await db.bankStatementLine.update({
          where: { id: bankLineId },
          data: {
            reconciliationStatus: 'UNMATCHED',
            matchedJournalLineId: null,
            matchedAt: null,
            // Clear AI provenance so a stale suggestion never reappears.
            matchConfidence: null,
            matchMethod: null,
            aiReasons: null,
          },
          include: {
            matchedJournalLine: {
              include: {
                account: true,
                journalEntry: true,
              },
            },
          },
        });

        // If the statement was fully reconciled, mark it as unreconciled
        if (bankLine.bankStatement.reconciled) {
          await db.bankStatement.update({
            where: { id: bankLine.bankStatementId },
            data: {
              reconciled: false,
              reconciledAt: null,
            },
          });
        }

        await auditUpdate(
          ctx.id,
          'BankStatement',
          bankLine.bankStatementId,
          oldData,
          {
            reconciliationStatus: 'UNMATCHED',
            matchedJournalLineId: null,
          },
          { ...requestMetadata(request), bankLineId, action },
          ctx.activeCompanyId
        );

        // Reverse any settlement this bank line had triggered (SETTLED → POSTED).
        await maybeUnsettleReceivedInvoice(bankLineId, ctx);
        notifyDataChanges([
          { scope: 'bank-reconciliation', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'received-invoices', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
          { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
        ]).catch(() => {});

        return NextResponse.json({ bankStatementLine: updatedLine });
      }
    } catch (error) {
      logger.error('Bank reconciliation match error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

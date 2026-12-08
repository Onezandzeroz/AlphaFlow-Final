import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { auditCreate, requestMetadata } from '@/lib/audit';
import { JournalEntryStatus, VATCode } from '@prisma/client';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { ensureInitialBackup } from '@/lib/backup-scheduler';
import { assignVoucherNumberIfPosted } from '@/lib/voucher-number';
import { notifyDataChanges } from '@/lib/notify-data-change';
import { sealJournalEntry, findClosedFiscalPeriod } from '@/lib/journal-hash-chain';
import { checkCreditNoteSettlement } from '@/lib/credit-note-settlement';

// GET - List journal entries for the authenticated user
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx) => {
    try {
      const { searchParams } = new URL(request.url);
      const statusFilter = searchParams.get('status');
      const fromDate = searchParams.get('from');
      const toDate = searchParams.get('to');
      const accountFilter = searchParams.get('account');
      // Lightweight "exists" check: if take=1 is passed, return at most 1 entry
      // (used by dashboard to check if any posted entries exist without
      // fetching thousands of rows with full nested includes).
      const takeParam = searchParams.get('take');
      const takeLimit = takeParam ? parseInt(takeParam, 10) : undefined;

      const where: Record<string, unknown> = { ...tenantFilter(ctx) };

      if (statusFilter && Object.values(JournalEntryStatus).includes(statusFilter as JournalEntryStatus)) {
        where.status = statusFilter;
      }

      if (fromDate || toDate) {
        where.date = {};
        if (fromDate) {
          (where.date as Record<string, unknown>).gte = new Date(fromDate);
        }
        if (toDate) {
          // Include the entire end date by setting to end of day
          const end = new Date(toDate);
          end.setHours(23, 59, 59, 999);
          (where.date as Record<string, unknown>).lte = end;
        }
      }

      if (accountFilter) {
        where.lines = {
          some: { accountId: accountFilter },
        };
      }

      const entries = await db.journalEntry.findMany({
        where,
        orderBy: { date: 'desc' },
        ...(takeLimit && { take: takeLimit }),
        include: {
          lines: {
            include: {
              account: true,
              // Include bank-recon matches so the Finansjournal page can
              // show "Afstemt/Uafstemt" badges on each journal entry.
              bankMatches: { select: { id: true } },
            },
          },
          // Include user relation so the UI can show who booked each entry
          // (R5 fix — "initialer eller lignende for vedkommende der har bogført").
          user: {
            select: { id: true, email: true, initials: true, displayName: true, businessName: true },
          },
        },
      });

      // ── Credit note settlement check ──────────────────────────────
      // For each JE whose `reference` matches an invoice number, determine
      // whether that invoice is fully covered by credit notes. If so, both
      // the invoice JE and the credit note JE get isSettledByCreditNote=true
      // so the Finansjournal UI can show "Udlignet" (settled) instead of
      // "Ubetalt" (unpaid).
      //
      // This is a read-only annotation — no DB writes. The settlement
      // detection runs in a single batched query (not N+1).
      const companyId = ctx.activeCompanyId!;
      const settlementMap = await checkCreditNoteSettlement(
        entries.map((e) => ({ id: e.id, reference: e.reference })),
        companyId,
      );

      // Attach isSettledByCreditNote to each entry before returning
      const entriesWithSettlement = entries.map((entry) => {
        const settlement = settlementMap.get(entry.id);
        return {
          ...entry,
          isSettledByCreditNote: settlement?.isSettledByCreditNote ?? false,
        };
      });

      // ── Payment status detection (isPaid) ───────────────────────────
      // An invoice is "Betalt" (paid) when the user clicks "Mark as paid",
      // which creates a payment JE whose reference = `{invoiceNumber}-IND`
      // (e.g. "NE-2026-0045-IND") with lines on account 1100 (Bank) and
      // 1200 (Receivables). The payment JE's lines are NOT automatically
      // matched to a bank statement, so `bankMatches` alone cannot indicate
      // payment — that only reflects bank reconciliation.
      //
      // For each revenue JE (reference = invoiceNumber, i.e. NOT ending in
      // "-IND" and NOT a TX-/REVERSAL-/AFS-/system reference), check whether
      // a matching payment JE (`{ref}-IND`) exists in the result set. If so,
      // the invoice is paid.
      const allRefs = entries
        .map((e) => e.reference)
        .filter((r): r is string => Boolean(r));
      const allRefSet = new Set(allRefs);

      const revenueRefs = allRefs.filter(
        (r) =>
          !r.endsWith('-IND') &&
          !r.startsWith('TX-') &&
          !r.startsWith('REVERSAL') &&
          !r.startsWith('AFS-'),
      );

      const paidRefs = new Set<string>();
      for (const ref of revenueRefs) {
        const paymentRef = `${ref}-IND`;
        if (allRefSet.has(paymentRef)) {
          paidRefs.add(ref);
        }
      }

      // Attach isPaid to each entry before returning. Payment JEs themselves
      // (ending in "-IND") are not "paid" — they ARE the payment record, so
      // their isPaid stays false. Only revenue JEs whose matching -IND exists
      // are marked as paid.
      const entriesWithPaymentStatus = entriesWithSettlement.map((entry) => {
        const isPaid = entry.reference ? paidRefs.has(entry.reference) : false;
        return {
          ...entry,
          isPaid,
        };
      });

      return NextResponse.json({ journalEntries: entriesWithPaymentStatus });
    } catch (error) {
      logger.error('List journal entries error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

// POST - Create a new journal entry with multiple lines
export const POST = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.DATA_CREATE] },
  async (request, ctx) => {
    try {
      const body = await request.json();
      const { date, description, reference, status, lines, currency, exchangeRate } = body;

      if (!date || !description || !lines || !Array.isArray(lines) || lines.length === 0) {
        return NextResponse.json(
          { error: 'Missing required fields: date, description, and at least one line' },
          { status: 400 }
        );
      }

      if (lines.length < 2) {
        return NextResponse.json(
          { error: 'A journal entry must have at least 2 lines (double-entry)' },
          { status: 400 }
        );
      }

      // Validate lines have required fields
      for (const line of lines) {
        if (!line.accountId) {
          return NextResponse.json(
            { error: 'Each line must have an accountId' },
            { status: 400 }
          );
        }
        if (typeof line.debit !== 'number' || typeof line.credit !== 'number') {
          return NextResponse.json(
            { error: 'Each line must have numeric debit and credit values' },
            { status: 400 }
          );
        }
        if (line.debit < 0 || line.credit < 0) {
          return NextResponse.json(
            { error: 'Debit and credit values must be non-negative' },
            { status: 400 }
          );
        }
      }

      // Verify all referenced accounts exist and belong to the user
      const accountIds = [...new Set(lines.map((l: { accountId: string }) => l.accountId))];
      const accounts = await db.account.findMany({
        where: {
          id: { in: accountIds },
          ...tenantFilter(ctx),
          isActive: true,
        },
      });

      if (accounts.length !== accountIds.length) {
        const foundIds = new Set(accounts.map(a => a.id));
        const missingIds = accountIds.filter((id: string) => !foundIds.has(id));
        return NextResponse.json(
          { error: `Invalid or inactive account IDs: ${missingIds.join(', ')}` },
          { status: 400 }
        );
      }

      // Validate double-entry balance: total debit === total credit
      const totalDebit = lines.reduce((sum: number, l: { debit: number }) => sum + l.debit, 0);
      const totalCredit = lines.reduce((sum: number, l: { credit: number }) => sum + l.credit, 0);

      // Use a small epsilon for floating-point comparison
      if (Math.abs(totalDebit - totalCredit) > 0.005) {
        return NextResponse.json(
          { error: `Journal entry is not balanced. Total debit: ${totalDebit}, Total credit: ${totalCredit}` },
          { status: 400 }
        );
      }

      // Validate status
      const entryStatus = status || 'DRAFT';
      if (!Object.values(JournalEntryStatus).includes(entryStatus)) {
        return NextResponse.json(
          { error: `Invalid status. Must be one of: ${Object.values(JournalEntryStatus).join(', ')}` },
          { status: 400 }
        );
      }

      // ─── Backdating prevention (Bogføringsloven §10-12, BEK 97 Bilag 1, 2, e) ───
      // Reject posting into a CLOSED FiscalPeriod. DRAFT entries are allowed
      // in closed periods (the user may still be composing) — only POSTED is
      // blocked, because posting finalizes the entry into the books.
      if (entryStatus === 'POSTED') {
        const entryDate = new Date(date);
        const closedPeriod = await findClosedFiscalPeriod(ctx.activeCompanyId!, entryDate);
        if (closedPeriod) {
          return NextResponse.json(
            {
              error: `Kan ikke bogføre i en lukket periode (${closedPeriod.year}-${String(closedPeriod.month).padStart(2, '0')}). / Cannot post to a closed fiscal period (${closedPeriod.year}-${String(closedPeriod.month).padStart(2, '0')}).`,
            },
            { status: 400 }
          );
        }
      }

      // ─── Foreign currency normalisation ───────────────────────────────
      // DKK is the default and never carries an exchange rate. For any other
      // currency, the caller MUST supply a numeric exchangeRate (foreign→DKK).
      // We coerce to a Decimal-compatible number; the Prisma column is
      // Decimal(12,6) so we round to 6 decimals.
      const normalisedCurrency = typeof currency === 'string' && currency ? currency : 'DKK';
      const normalisedExchangeRate =
        normalisedCurrency !== 'DKK' && exchangeRate !== undefined && exchangeRate !== null && exchangeRate !== ''
          ? Number(exchangeRate)
          : null;

      // Create journal entry inside a transaction to support atomic voucher number assignment
      const entry = await db.$transaction(async (tx) => {
        const je = await tx.journalEntry.create({
          data: {
            date: new Date(date),
            description,
            reference: reference || null,
            status: entryStatus,
            userId: ctx.id,
            companyId: ctx.activeCompanyId!,
            currency: normalisedCurrency,
            exchangeRate: normalisedExchangeRate,
            lines: {
              create: lines.map((l: { accountId: string; debit: number; credit: number; description?: string; vatCode?: string; projectId?: string }) => ({
                companyId: ctx.activeCompanyId!,
                accountId: l.accountId,
                debit: l.debit,
                credit: l.credit,
                description: l.description || null,
                vatCode: (l.vatCode as VATCode | undefined) ?? null,
                // Scalar syntax (matching accountId above) — Prisma v6
                // requires consistent syntax within a nested create.
                projectId: l.projectId ?? null,
              })),
            },
          },
          include: {
            lines: {
              include: {
                account: true,
              },
            },
          },
        });

        // Assign voucher number if the entry is created directly as POSTED
        await assignVoucherNumberIfPosted(tx, je.id, ctx.activeCompanyId!, entryStatus);

        // Seal the entry into the hash chain (Bogføringsloven §10-12).
        // Sealing happens AFTER voucher number assignment so the voucherNumber
        // is included in the canonical hash input. The sealing UPDATE and
        // the status=POSTED commit land in the same transaction, so an
        // outside connection can never observe a "POSTED but unsealed" row.
        if (entryStatus === 'POSTED') {
          await sealJournalEntry(tx, je.id, ctx.activeCompanyId!);
        }

        return je;
      });

      // Re-fetch the entry to get the voucherNumber assigned by
      // assignVoucherNumberIfPosted (which runs a separate UPDATE inside
      // the transaction). The `je` returned by create() doesn't have it.
      const entryWithVoucher = await db.journalEntry.findUnique({
        where: { id: entry.id },
        select: { voucherNumber: true },
      });

      await auditCreate(
        ctx.id,
        'JournalEntry',
        entry.id,
        {
          date,
          description,
          reference,
          // Inkluder voucherNumber i audit (GAP V-5 audit visibility fix) —
          // hentes fra DB efter assignVoucherNumberIfPosted har kørt, så vi
          // får det endelige tildelte nummer med i audit-loggen.
          voucherNumber: entryWithVoucher?.voucherNumber ?? null,
          status: entryStatus,
          currency: normalisedCurrency,
          exchangeRate: normalisedExchangeRate,
          lineCount: lines.length,
          totalDebit,
          totalCredit,
        },
        requestMetadata(request),
        ctx.activeCompanyId
      );

      // Trigger initial backup on first tenant data input
      ensureInitialBackup(ctx.activeCompanyId!, ctx.id);

      notifyDataChanges([
        { scope: 'journal-entries', companyId: ctx.activeCompanyId!, action: 'create' },
        { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'reports', companyId: ctx.activeCompanyId!, action: 'update' },
      ]).catch(() => {});

      return NextResponse.json({ journalEntry: entry }, { status: 201 });
    } catch (error) {
      logger.error('Create journal entry error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { withGuard } from '@/lib/route-guard';
import { auditCreate, auditUpdate, auditCancel, requestMetadata } from '@/lib/audit';
import { logger } from '@/lib/logger';
import { TransactionType, Prisma, VATCode } from '@prisma/client';
import { tenantFilter, Permission, projectScope } from '@/lib/rbac';
import { ensureInitialBackup } from '@/lib/backup-scheduler';
import { enrichTransactionsWithVAT } from '@/lib/vat-utils';
import { assignVoucherNumberIfPosted } from '@/lib/voucher-number';
import { notifyDataChanges } from '@/lib/notify-data-change';
import { VAT_RATE_MAP, REVERSE_CHARGE_CODES } from '@/lib/vat-codes';
// H5 fix (Erhvervsstyrelsen kolonne H, Bilag 1, 3, a): custom momskoder
// (f.eks. "K23") skal kunne vælges ved køb og posteres korrekt. Resolvers
// til intern enum-kode + egen sats ved bogføring — ukendte koder afvises.
import { resolveVatCodesForLines, resolveVatCodeForPosting } from '@/lib/vat-resolve';
import { sealJournalEntry, sealTransaction, findClosedFiscalPeriod } from '@/lib/journal-hash-chain';

// GET - Fetch all non-cancelled transactions for the logged-in user
export const GET = withGuard({
  auth: true,
  requireCompany: true,
  permissions: [Permission.DATA_READ],
}, async (request, ctx) => {
  try {
    // ── Project Mode (FASE 4) ──
    // In project mode we deliberately return ALL tenant transactions (not
    // just the project's), so the UI can gray-out the non-project ones and
    // give the user a strong visual signal of what belongs to the active
    // project vs. the tenant. The `project` relation is included so the
    // client can determine membership.
    //
    // Cancelled transactions ARE included (cancelled: true) so the UI can
    // show them struck-through + grayed-out. Danish bookkeeping law requires
    // cancelled entries to be preserved (not deleted), and showing them
    // crossed-out gives the user a clear audit trail.
    const where = {
      ...tenantFilter(ctx),
    };

    const transactions = await db.transaction.findMany({
      where,
      orderBy: { date: 'desc' },
      include: {
        project: { select: { id: true, name: true, color: true, code: true } },
      },
    });

    // ── HOLE 1 fix: also include POSTED received e-invoices (purchases) ──
    // The received-invoice post action creates a JournalEntry but NOT a
    // Transaction row. Without this UNION, the transactions list + the
    // "X køb" badge on the VAT card miss every posted e-invoice. We map
    // each posted ReceivedInvoice to a transaction-like object so the UI
    // can render it alongside manual transactions.
    //
    // Authoritative VAT comes directly from the linked JournalEntry's
    // INPUT_VAT line (single source of truth). The e-invoice JE uses
    // reference = invoiceNumber (NOT `TX-{id}`), so the generic
    // enrichTransactionsWithVAT lookup (which matches `TX-` prefixes)
    // would MISS these — we populate journalVAT here instead.
    //
    // `amount` is set to the NET (tax-exclusive) value, mirroring how
    // manual PURCHASE transactions store net amounts — this keeps the
    // client's fallback VAT formula (net × rate / 100) correct when
    // journalVAT is somehow unavailable. Credit notes are negated so
    // they reduce the purchases total (reversal).
    const postedReceivedInvoices = await db.receivedInvoice.findMany({
      where: { ...tenantFilter(ctx), status: { in: ['POSTED', 'SETTLED'] } },
      orderBy: { issueDate: 'desc' },
      select: {
        id: true, invoiceNumber: true, supplierName: true, issueDate: true,
        payableAmount: true, taxAmount: true, taxExclusiveAmount: true,
        documentType: true, currencyCode: true, journalEntryId: true,
        status: true, settledAt: true,
        createdAt: true,
      },
    });

    // Fetch the linked JournalEntries once + extract INPUT_VAT per JE.
    const linkedJeIds = postedReceivedInvoices
      .map(ri => ri.journalEntryId)
      .filter((v): v is string => !!v);
    const jeVatMap = new Map<string, { vatAmount: number; vatCode: string | null; vatRate: number }>();
    if (linkedJeIds.length > 0 && ctx.activeCompanyId) {
      const linkedJEs = await db.journalEntry.findMany({
        where: { id: { in: linkedJeIds }, companyId: ctx.activeCompanyId },
        include: {
          lines: {
            include: { account: { select: { id: true, number: true, group: true } } },
          },
        },
      });
      for (const je of linkedJEs) {
        let vatAmount = 0;
        let vatCode: string | null = null;
        let vatRate = 0;
        for (const line of je.lines) {
          const group = line.account?.group;
          const code = line.vatCode;
          if (group === 'INPUT_VAT' && code) {
            // Input VAT: debit increases, credit decreases (credit-note reversal)
            const net = (Number(line.debit) || 0) - (Number(line.credit) || 0);
            if (Math.abs(net) > 0.005) {
              vatAmount = Math.round(net * 100) / 100;
              vatCode = code;
              vatRate = VAT_RATE_MAP[code] ?? 0;
            }
          }
        }
        jeVatMap.set(je.id, { vatAmount, vatCode, vatRate });
      }
    }

    const receivedAsTransactions: any[] = postedReceivedInvoices.map(ri => {
      const net = Number(ri.taxExclusiveAmount) || 0;
      const vat = Number(ri.taxAmount) || 0;
      const isCreditNote = ri.documentType === 'CREDIT_NOTE' || ri.documentType === 'SELF_BILLED';
      const docNoun = isCreditNote ? 'E-kreditnota' : 'E-faktura';
      // Net amount, negated for credit notes (reversal reduces purchases total)
      const amount = isCreditNote ? -net : net;
      const vatPercent = net > 0 ? Math.round((vat / net) * 10000) / 100 : 0;
      const jeVAT = ri.journalEntryId ? jeVatMap.get(ri.journalEntryId) : null;
      return {
        id: ri.id,
        type: 'PURCHASE',
        date: ri.issueDate,
        amount,
        vatPercent,
        description: `${docNoun}: ${ri.invoiceNumber} fra ${ri.supplierName}`,
        accountId: null,
        projectId: null,
        documentType: isCreditNote ? 'PURCHASE_CREDIT_NOTE' : null,
        cancelled: false,
        currency: ri.currencyCode || 'DKK',
        exchangeRate: null,
        receiptImage: null,
        isReceivedInvoice: true,
        supplierName: ri.supplierName,
        invoiceNumber: ri.invoiceNumber,
        journalEntryId: ri.journalEntryId,
        // Bank reconciliation status: SETTLED = afstemt (matched), POSTED = uafstemt
        bankReconciled: ri.status === 'SETTLED',
        settledAt: ri.settledAt,
        // Authoritative VAT from the linked JournalEntry (single source of truth)
        journalVAT: jeVAT
          ? { amount: jeVAT.vatAmount, code: jeVAT.vatCode, rate: jeVAT.vatRate }
          : null,
        createdAt: ri.createdAt,
        project: null,
      };
    });
    const allTransactions = [...receivedAsTransactions, ...transactions];

    // ── JE-cancelled detection (journal modpostering) ──────────────────
    // When a purchase's journal entry is reversed (modpostering) from the
    // financial journal, the JOURNAL ENTRY is marked cancelled=true while
    // the Transaction row itself stays cancelled=false. The unified
    // purchase list needs to know about the cancellation to grey the row
    // out (matching the journal) — this lookup finds the cancelled ORIGINAL
    // JEs (reference `TX-<id8>`) and flags the matching transactions.
    // The reversal JEs have references `REVERSAL-…` so they never match.
    //
    // The gross (brutto) amount is recovered from the cancelled JE's
    // bank/creditor line so mixed-VAT purchases still display the correct
    // gross even though the generic enrichment below skips cancelled JEs.
    if (ctx.activeCompanyId && transactions.length > 0) {
      const partialRefs = transactions.map(t => `TX-${t.id.slice(0, 8)}`);
      const cancelledJEs = await db.journalEntry.findMany({
        where: {
          companyId: ctx.activeCompanyId,
          status: 'POSTED',
          cancelled: true,
          OR: partialRefs.map(ref => ({ reference: { startsWith: ref } })),
        },
        include: {
          lines: { include: { account: { select: { group: true } } } },
        },
      });
      for (const je of cancelledJEs) {
        const ref = je.reference ?? '';
        if (!ref.startsWith('TX-')) continue;
        // Match back to the transaction — prefer the exact reference match
        // (`TX-<id8>`), fall back to `TX-<full id>` (legacy rows).
        const tx = transactions.find(
          t => `TX-${t.id.slice(0, 8)}` === ref || `TX-${t.id}` === ref
        );
        if (!tx) continue;

        let grossAmount: number | null = null;
        for (const line of je.lines) {
          const group = line.account?.group;
          if (group === 'CASH' || group === 'BANK') {
            const amt = Math.abs((Number(line.debit) || 0) - (Number(line.credit) || 0));
            if (amt > 0.005) grossAmount = Math.round(amt * 100) / 100;
          }
        }

        const t = allTransactions.find(x => x.id === tx.id) as
          | { jeCancelled?: boolean; grossAmount?: number | null; cancelReason?: string | null }
          | undefined;
        if (t) {
          t.jeCancelled = true;
          if (grossAmount != null) t.grossAmount = grossAmount;
          // Surface the JE's cancel reason (e.g. the modpostering reason) so
          // the purchase list row tooltip + mapping can show it. Only set
          // when the Transaction itself doesn't already carry a reason.
          if (!t.cancelReason) t.cancelReason = je.cancelReason ?? null;
        }
      }
    }

    // Enrich manual transactions with journal-entry-derived VAT data.
    // E-invoice entries already carry their authoritative journalVAT above
    // (their JE reference is the invoice number, not `TX-`, so the generic
    // lookup would miss them). enrichTransactionsWithVAT still handles the
    // manual Transaction rows (reference = `TX-{id}`).
    const companyId = ctx.activeCompanyId;
    if (companyId) {
      try {
        const vatMap = await enrichTransactionsWithVAT(allTransactions.map(t => ({
          ...t,
          amount: Number(t.amount),
          vatPercent: Number(t.vatPercent),
        })), companyId);
        const enriched = allTransactions.map(t => {
          // Preserve the e-invoice's authoritative journalVAT + bankReconciled;
          // only fill in for entries that don't already have it (manual transactions).
          if (t.journalVAT) return t;
          const jeVAT = vatMap.get(t.id);
          return {
            ...t,
            journalVAT: jeVAT
              ? { amount: jeVAT.vatAmount, code: jeVAT.vatCode, rate: jeVAT.vatRate }
              : null,
            // Bank reconciliation status from the enrichment map
            bankReconciled: jeVAT?.bankReconciled ?? false,
            // Gross amount (brutto) from the JE's bank/creditor line —
            // correct for mixed-rate purchases where vatPercent alone can't
            // compute the right gross. Used by the purchase list stat cards.
            // For JE-cancelled purchases the gross was already recovered
            // from the CANCELLED JE's bank line above (the enrichment skips
            // cancelled JEs) — prefer that value when present.
            grossAmount: t.grossAmount ?? jeVAT?.grossAmount ?? null,
            // JE-cancelled flag (journal modpostering) — set above; false
            // for everything the lookup didn't flag.
            jeCancelled: t.jeCancelled ?? false,
          };
        });
        return NextResponse.json({ transactions: enriched });
      } catch (e) {
        logger.warn('Failed to enrich transactions with journal VAT data:', e);
      }
    }

    return NextResponse.json({ transactions: allTransactions });
  } catch (error) {
    logger.error('Get transactions error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
});

// POST - Create a new transaction
export const POST = withGuard({
  auth: true,
  requireCompany: true,
  blockOversight: true,
  blockDemo: true,
  requireTokenPay: true,
  permissions: [Permission.DATA_CREATE],
}, async (request, ctx) => {
  try {
    const body = await request.json();
    const { type, date, amount, description, supplierInvoiceNumber, vatPercent, receiptImage, accountId, projectId, lineItems, documentType, originalTransactionId, currency, exchangeRate, vatCode: bodyVatCode, offsetAccountId } = body;

    // Purchase credit notes: a supplier credit note received by the tenant.
    // Marked via documentType='PURCHASE_CREDIT_NOTE' on a PURCHASE row. The
    // bookkeeping is identical to a regular purchase with NEGATIVE amounts —
    // the existing line-item logic already mirrors debit↔credit when netAmount
    // < 0 (see the isNegative branches below). The client is expected to send
    // negative amounts; we just persist the documentType + link here.
    const isPurchaseCreditNote = documentType === 'PURCHASE_CREDIT_NOTE';
    let resolvedOriginalTransactionId: string | null = null;
    if (isPurchaseCreditNote && originalTransactionId) {
      const original = await db.transaction.findFirst({
        where: {
          id: originalTransactionId,
          companyId: ctx.activeCompanyId!,
          type: 'PURCHASE',
          // can't credit another credit note — only regular purchases (documentType
          // null/empty) are eligible. Using `notIn` keeps null rows (regular
          // purchases) whereas `NOT: { equals }` would also drop them in Prisma.
          documentType: { notIn: ['PURCHASE_CREDIT_NOTE'] },
          cancelled: false,
        },
        select: { id: true },
      });
      if (!original) {
        return NextResponse.json(
          { error: 'Det originale køb blev ikke fundet eller kan ikke krediteres. / Original purchase not found or cannot be credited.' },
          { status: 400 }
        );
      }
      resolvedOriginalTransactionId = original.id;
    }

    // ── Project Mode (FASE 4) ──
    // Defence-in-depth: when the session is in project mode, force projectId
    // to the active project regardless of what the client sent. This pairs
    // with the form-level useEffect + locked ProjectSelector so a saved
    // draft or tampered request cannot escape the project context.
    const effectiveProjectId = ctx.isProjectMode
      ? ctx.activeProjectId
      : (projectId || null);

    // Validate projectId (when not in project mode) — must belong to the
    // active company and be ACTIVE.
    if (!ctx.isProjectMode && effectiveProjectId) {
      const project = await db.project.findFirst({
        where: { id: effectiveProjectId, companyId: ctx.activeCompanyId! },
        select: { id: true },
      });
      if (!project) {
        return NextResponse.json(
          { error: 'Ugyldigt projekt. / Invalid project.' },
          { status: 400 }
        );
      }
    }

    if (!date || !amount || !description) {
      return NextResponse.json(
        { error: 'Date, amount, and description are required' },
        { status: 400 }
      );
    }

    // Validate transaction type
    const validTypes = Object.values(TransactionType);
    const txType = type && validTypes.includes(type) ? type : 'SALE';

    // ─── H5 fix: resolve custom momskoder på linjeposter ───
    // Custom momskoder (CustomVatCode, f.eks. "K23" eller "K040-mapped") kan
    // ikke gemmes direkte i JournalEntryLine.vatCode (Prisma enum). Vi resolver
    // hver kode til dens interne repræsentation (via officiel standardkode-
    // mapping eller fallback efter retning+sats) OG bevarer den custom sats
    // så momsbeløbet beregnes med den rate brugeren valgte. Ukendte koder → 400.
    const hasLineItems = !!(lineItems && Array.isArray(lineItems) && lineItems.length > 0);
    type EffectiveLineItem = {
      accountId: string;
      description?: string;
      netAmount: number;
      vatCode: VATCode | null;
      customRate?: number;
    };
    let effectiveLineItems: EffectiveLineItem[] = [];
    const customVatAudit: Array<{ originalCode: string; storedCode: string; rate: number; name?: string }> = [];
    if (txType === 'PURCHASE' && hasLineItems) {
      const rawLineItems = lineItems as Array<{ accountId: string; description?: string; netAmount: number; vatCode?: string }>;
      const resolutions = await resolveVatCodesForLines(
        ctx.activeCompanyId!,
        rawLineItems.map((li) => li.vatCode),
      );
      for (const li of rawLineItems) {
        const res = resolutions.get(li.vatCode ?? '');
        if (!res) {
          return NextResponse.json(
            { error: `Ukendt momskode "${li.vatCode}". Vælg en gyldig kode eller opret den under Kontoplan → Momskoder. / Unknown VAT code "${li.vatCode}".` },
            { status: 400 }
          );
        }
        effectiveLineItems.push({
          accountId: li.accountId,
          description: li.description,
          netAmount: Number(li.netAmount),
          vatCode: res.stored,
          ...(res.isCustom ? { customRate: res.rate } : {}),
        });
        if (res.isCustom && res.originalCode) {
          customVatAudit.push({ originalCode: res.originalCode, storedCode: res.stored ?? 'NONE', rate: res.rate, name: res.customName });
        }
      }
    } else {
      // Non-purchase types (SALE/BANK/etc.) don't create JE lines from lineItems —
      // keep the raw payload shape for downstream code.
      effectiveLineItems = hasLineItems ? (lineItems as EffectiveLineItem[]) : [];
    }

    // Solution A (uden lineItems): resolve den aggregate momskode tilsvarende.
    let effectiveBodyVatCode: VATCode | null = null;
    let effectiveBodyVatRate: number | undefined;
    if (txType === 'PURCHASE' && !hasLineItems && bodyVatCode) {
      const res = await resolveVatCodeForPosting(ctx.activeCompanyId!, bodyVatCode);
      if (!res) {
        return NextResponse.json(
          { error: `Ukendt momskode "${bodyVatCode}". / Unknown VAT code "${bodyVatCode}".` },
          { status: 400 }
        );
      }
      effectiveBodyVatCode = res.stored;
      if (res.isCustom) {
        effectiveBodyVatRate = res.rate;
        customVatAudit.push({ originalCode: res.originalCode!, storedCode: res.stored ?? 'NONE', rate: res.rate, name: res.customName });
      }
    }

    // Validate amount
    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount)) {
      return NextResponse.json(
        { error: 'Amount must be a valid number' },
        { status: 400 }
      );
    }

    // PURCHASE transactions require an accountId for double-entry bookkeeping.
    // This ensures every purchase is properly recorded with debit/credit lines
    // in the journal (single source of truth).
    if (txType === 'PURCHASE' && !accountId) {
      return NextResponse.json(
        { error: 'En omkostningskonto er påkrævet for at bogføre et indkøb. Vælg en konto fra kontoplanen (6xxx–9xxx). / An expense account is required to record a purchase. Select an account from the chart of accounts (6xxx–9xxx).' },
        { status: 400 }
      );
    }

    // Validate accountId — must belong to the same company
    if (accountId) {
      const account = await db.account.findFirst({
        where: { id: accountId, companyId: ctx.activeCompanyId! },
      });
      if (!account) {
        return NextResponse.json(
          { error: 'Invalid account' },
          { status: 400 }
        );
      }
    }

    // ─── Pre-flight check for PURCHASE journal-entry prerequisites ──────
    // A purchase MUST produce a balanced journal entry. We need:
    //   • A payment account ("Betalt fra"): either the user-selected bank/cash
    //     or accounts-payable account (offsetAccountId) — fixes Erhvervsstyrelsen
    //     R8 where 1100 was hardcoded — or, for backward-compat, the default
    //     Bank account (1100).
    //   • Input VAT accounts (5410 for 25%, 5420 for 12%) when any line carries
    //     a VAT code with that rate.
    // We fail LOUDLY before creating anything so the user gets a clear error.
    if (txType === 'PURCHASE') {
      const missing: string[] = [];

      // ── Offset account (Modkonto) ──
      // If the client provided offsetAccountId, validate that it exists, is
      // active, and belongs to this company. Otherwise, fall back to the
      // default bank account 1100 (backward compat with old clients).
      if (offsetAccountId) {
        const offsetAcc = await db.account.findFirst({
          where: { id: offsetAccountId, companyId: ctx.activeCompanyId!, isActive: true },
        });
        if (!offsetAcc) {
          return NextResponse.json(
            { error: 'Den valgte modkonto blev ikke fundet eller er inaktiv. Vælg en bank- eller kreditorkonto. / The selected offset account was not found or is inactive. Select a bank or creditor account.' },
            { status: 400 }
          );
        }
        // Sanity check: the payment account must be either a bank/cash asset
        // (account group BANK or CASH) or supplier debt (LIABILITY in group
        // PAYABLES). Group-based so custom charts and SAF-T-imported charts
        // work too — the seeded Danish chart has Leverandørgæld on 2000,
        // which the old number-range check (LIABILITY 5000-5999) wrongly
        // rejected. Fixes Erhvervsstyrelsen R8 follow-up.
        const isBankCash = offsetAcc.type === 'ASSET' && (offsetAcc.group === 'BANK' || offsetAcc.group === 'CASH');
        const isCreditor = offsetAcc.type === 'LIABILITY' && offsetAcc.group === 'PAYABLES';
        if (!isBankCash && !isCreditor) {
          return NextResponse.json(
            { error: 'Betalingskontoen skal være en bank-/kassekonto eller leverandørgæld (kreditor). / The payment account must be a bank/cash account or accounts payable (creditor).' },
            { status: 400 }
          );
        }
      } else {
        const bankAccount = await db.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: '1100', isActive: true } });
        if (!bankAccount) missing.push('1100 Bankkonto');
      }

      // Check which VAT rates are needed (Solution B: per-line VAT codes)
      // H5 fix: brug resolved koder + custom satser.
      const neededRates = new Set<number>();
      if (txType === 'PURCHASE' && hasLineItems) {
        for (const li of effectiveLineItems) {
          const rate = li.customRate ?? VAT_RATE_MAP[li.vatCode as string] ?? 0;
          if (rate > 0) neededRates.add(rate);
        }
      } else if (txType === 'PURCHASE' && effectiveBodyVatRate !== undefined) {
        if (effectiveBodyVatRate > 0) neededRates.add(effectiveBodyVatRate);
      } else {
        // Backward compat (Solution A): single vatPercent
        const vatPct = vatPercent ?? 25;
        if (vatPct > 0) neededRates.add(vatPct);
      }

      if (neededRates.has(25)) {
        const vat25 = await db.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: '5410', isActive: true } });
        if (!vat25) missing.push('5410 Indgående moms 25%');
      }
      if (neededRates.has(12)) {
        const vat12 = await db.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: '5420', isActive: true } });
        if (!vat12) missing.push('5420 Indgående moms 12%');
      }

      if (missing.length > 0) {
        const isDa = true;
        const msg = isDa
          ? `Kan ikke bogføre indkøb — følgende konti mangler i kontoplanen: ${missing.join(', ')}. Gå til Kontoplan og klik "Standardkonti" for at oprette den danske standardkontoplan.`
          : `Cannot record purchase — the following accounts are missing from the chart of accounts: ${missing.join(', ')}. Go to Chart of Accounts and click "Seed" to create the standard Danish chart.`;
        logger.error(`[PURCHASE] Prerequisite check failed for company ${ctx.activeCompanyId}: missing ${missing.join(', ')}`);
        return NextResponse.json({ error: msg }, { status: 400 });
      }
    }

    // ─── Backdating prevention (Bogføringsloven §10-12, BEK 97 Bilag 1, 2, e) ───
    // Transactions are created directly in their final state — there is no
    // DRAFT→POSTED lifecycle for the Transaction itself, and PURCHASE
    // transactions also create a POSTED JournalEntry. So we must verify the
    // date is not inside a CLOSED FiscalPeriod before any record is written.
    {
      const closedPeriod = await findClosedFiscalPeriod(ctx.activeCompanyId!, new Date(date));
      if (closedPeriod) {
        return NextResponse.json(
          {
            error: `Kan ikke bogføre i en lukket periode (${closedPeriod.year}-${String(closedPeriod.month).padStart(2, '0')}). / Cannot post to a closed fiscal period (${closedPeriod.year}-${String(closedPeriod.month).padStart(2, '0')}).`,
          },
          { status: 400 }
        );
      }
    }

    // ─── Create transaction + journal entry ATOMICALLY ───────────────────
    // Both must succeed or neither does — no half-created state.
    let transaction;
    try {
      transaction = await db.$transaction(async (tx) => {
        // 1. Create the transaction record
        const newTx = await tx.transaction.create({
          data: {
            type: txType,
            date: new Date(date),
            amount: parsedAmount,
            currency: (currency && currency !== 'DKK') ? currency : 'DKK',
            exchangeRate: (currency && currency !== 'DKK' && exchangeRate) ? exchangeRate : null,
            amountDKK: (currency && currency !== 'DKK' && exchangeRate)
              ? Math.round(parsedAmount * Number(exchangeRate) * 100) / 100
              : parsedAmount,
            description,
            supplierInvoiceNumber: supplierInvoiceNumber || null,
            vatPercent: vatPercent ?? 25.0,
            receiptImage,
            accountId: accountId || null,
            projectId: effectiveProjectId,
            userId: ctx.id,
            companyId: ctx.activeCompanyId!,
            // Purchase credit note metadata (null for regular purchases/sales)
            documentType: isPurchaseCreditNote ? 'PURCHASE_CREDIT_NOTE' : null,
            originalTransactionId: resolvedOriginalTransactionId,
          },
        });

        // 2. For PURCHASE, create the paired journal entry.
        //
        // ── POSTING MODEL ("Solution B" — per-line fidelity) ───────────────
        // The client sends a `lineItems` array where each line has its own
        // accountId, netAmount, and VAT code. We create ONE journal entry
        // with multiple lines:
        //   • One expense line per purchase line (debit if positive, credit
        //     if negative — e.g. a discount).
        //   • One input-VAT line per line with VAT > 0 (on 5410 for 25% or
        //     5420 for 12%), tagged with the line's VAT code.
        //   • One bank line for the total gross (credit if money out, debit
        //     if money back in — when the total is negative).
        //
        // This correctly handles:
        //   • Mixed accounts in one transaction (8200, 8300, 8400 …)
        //   • Mixed VAT codes per line (K0, K25, K12 …)
        //   • Negative lines (discounts/credits) with reversed direction
        //   • The VAT register reads the VAT lines → correct totals per code
        //
        // Backward compatibility: if `lineItems` is absent (old clients), we
        // fall back to the Solution A path — a single 3-line entry using the
        // aggregate `amount`, `vatPercent`, and `accountId`.
        //
        // Compliance: bogføringsloven §7-8 (immutability — entries are only
        // reversed, never deleted), §10 (traceability — the voucher is
        // attached via receiptImage), and momsloven (VAT computed on the
        // actually-paid net per line).
        if (txType === 'PURCHASE') {
          const jeLines: Array<{ accountId: string; debit: number; credit: number; description: string; vatCode: VATCode | null; companyId: string; projectId: string | null }> = [];
          let totalGross = 0;
          let totalDebit = 0;
          let totalCredit = 0;
          const r2 = (n: number) => Math.round(n * 100) / 100;

          // ── Foreign currency conversion ──
          // Journal entry lines must ALWAYS be in DKK (Danish accounting standard).
          // When the transaction is in a foreign currency, we multiply all amounts
          // by the exchange rate to get DKK before creating journal lines.
          const isForeign = !!(currency && currency !== 'DKK' && exchangeRate);
          const dkkMultiplier = isForeign ? Number(exchangeRate) : 1;
          const jeCurrency = isForeign ? currency : 'DKK';
          const jeExchangeRate = isForeign ? exchangeRate : null;

          if (lineItems && Array.isArray(lineItems) && lineItems.length > 0) {
            // ── Solution B: multi-line path ──
            // Pre-fetch the offset (Modkonto) account inside the transaction
            // (consistent read). The offset account is what the purchase is
            // PAID FROM — bank, cash, or creditor. Use the user-selected
            // offsetAccountId when provided; otherwise fall back to the
            // default Bank account (1100) for backward compat with old
            // clients. Fixes Erhvervsstyrelsen R8: previously 1100 was
            // hardcoded and the user had no way to choose.
            const offsetAccount = offsetAccountId
              ? await tx.account.findFirst({ where: { id: offsetAccountId, companyId: ctx.activeCompanyId!, isActive: true } })
              : await tx.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: '1100', isActive: true } });
            if (!offsetAccount) throw new Error('Kunne ikke finde modkonto. Vælg en bank- eller kreditorkonto. / Could not find offset account. Select a bank or creditor account.');

            // Cache VAT accounts to avoid repeated queries
            // H5 fix: custom satser (li.customRate) bruges til kontovalg.
            const vatAccountCache: Record<number, string | null> = {};
            for (const li of effectiveLineItems) {
              const rate = li.customRate ?? VAT_RATE_MAP[li.vatCode as string] ?? 0;
              if (rate > 0 && !(rate in vatAccountCache)) {
                const vatAcc = await tx.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: rate === 12 ? '5420' : '5410', isActive: true } });
                vatAccountCache[rate] = vatAcc?.id ?? null;
              }
            }

            // ── Reverse-charge (omvendt betalingspligt) output VAT account ──
            // For KEU/KUF, we need an output VAT account to record the self-assessed
            // output VAT. Try well-known numbers first, then fall back to group.
            // H5 fix: reverse-charge detekteres på RESOLVEREDE koder (custom koder
            // der mapper til KEU/KUF/K26/K46 via deres standardkode fanges nu op).
            let outputVatAccountId: string | null = null;
            let outputVatAccount12Id: string | null = null;
            const hasReverseCharge = effectiveLineItems.some((li) => REVERSE_CHARGE_CODES.has(li.vatCode as string));
            if (hasReverseCharge) {
              // Try FSR numbers first, then standard chart numbers, then any OUTPUT_VAT group
              const outputVat25 = await tx.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: { in: ['4510', '7100'] }, isActive: true } })
                ?? await tx.account.findFirst({ where: { companyId: ctx.activeCompanyId!, group: 'OUTPUT_VAT', isActive: true } });
              outputVatAccountId = outputVat25?.id ?? null;
              if (!outputVatAccountId) throw new Error('Output VAT account (udgående moms) not found for reverse charge');

              // Also look up 12% output VAT in case mixed
              const outputVat12 = await tx.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: { in: ['4520', '7110'] }, isActive: true } });
              outputVatAccount12Id = outputVat12?.id ?? null;
            }

            for (const li of effectiveLineItems) {
              const foreignNetAmount = Number(li.netAmount);
              if (!isFinite(foreignNetAmount)) {
                throw new Error(`Invalid line amount: ${li.netAmount}`);
              }

              // H5 fix: vatCode er allerede resolved til intern enum-kode;
              // custom satser (li.customRate) styrer momsbeløbet.
              const vatCode = li.vatCode as VATCode;
              const rate = li.customRate ?? VAT_RATE_MAP[vatCode as string] ?? 0;
              const isReverseCharge = REVERSE_CHARGE_CODES.has(vatCode as string);
              // Convert to DKK before computing VAT (VAT is always calculated on DKK)
              const netAmount = r2(foreignNetAmount * dkkMultiplier);
              const vatAmount = r2((netAmount * rate) / 100);
              // For reverse charge: bank pays NET only (supplier adds no VAT)
              // For normal: bank pays GROSS (net + VAT)
              const lineGross = isReverseCharge ? netAmount : r2(netAmount + vatAmount);
              totalGross += lineGross;

              // Validate the expense account belongs to this company
              const expenseAccount = await tx.account.findFirst({ where: { id: li.accountId, companyId: ctx.activeCompanyId! } });
              if (!expenseAccount) {
                throw new Error(`Invalid expense account: ${li.accountId}`);
              }

              const lineDesc = li.description?.trim() || description;
              const isNegative = netAmount < 0;
              const absNet = Math.abs(netAmount);

              // Expense line — debit (normal) or credit (discount/credit)
              // For 0% VAT codes (K0/S0), append VAT info to the description
              // so the VAT context is visible on the line (consistency with
              // non-zero VAT lines which get a separate VAT line with text).
              const zeroVatSuffix = vatAmount === 0 && vatCode && vatCode !== 'NONE' ? ' – Moms 0%' : '';
              jeLines.push({
                accountId: li.accountId,
                debit: isNegative ? 0 : r2(absNet),
                credit: isNegative ? r2(absNet) : 0,
                description: `${lineDesc}${zeroVatSuffix}`,
                vatCode,
                companyId: ctx.activeCompanyId!,
                projectId: effectiveProjectId || null,
              });
              if (isNegative) totalCredit += r2(absNet); else totalDebit += r2(absNet);

              // Input VAT line — only when non-zero VAT
              if (Math.abs(vatAmount) > 0.005) {
                const vatAccId = vatAccountCache[rate];
                if (!vatAccId) {
                  throw new Error(`Input VAT account for rate ${rate}% not found`);
                }
                const absVat = Math.abs(vatAmount);
                jeLines.push({
                  accountId: vatAccId,
                  debit: isNegative ? 0 : r2(absVat),
                  credit: isNegative ? r2(absVat) : 0,
                  description: `${lineDesc} – Indgående moms ${rate}%`,
                  vatCode,
                  companyId: ctx.activeCompanyId!,
                  projectId: null,
                });
                if (isNegative) totalCredit += r2(absVat); else totalDebit += r2(absVat);

                // ── Reverse charge: output VAT line (CR) ──
                // The buyer self-assesses output VAT (omvendt betalingspligt).
                // This creates a CR on the output VAT account, balancing the DR
                // on the input VAT account. Net effect on VAT return: 0.
                if (isReverseCharge) {
                  const outVatId = rate === 12 ? (outputVatAccount12Id ?? outputVatAccountId) : outputVatAccountId;
                  if (!outVatId) throw new Error(`Output VAT account for rate ${rate}% not found for reverse charge`);
                  // Output VAT: credit when normal, debit when negative (reversal)
                  jeLines.push({
                    accountId: outVatId,
                    debit: isNegative ? r2(absVat) : 0,
                    credit: isNegative ? 0 : r2(absVat),
                    description: `${lineDesc} – Udgående moms ${rate}% (omvendt betalingspligt)`,
                    vatCode,
                    companyId: ctx.activeCompanyId!,
                    projectId: null,
                  });
                  if (isNegative) totalDebit += r2(absVat); else totalCredit += r2(absVat);
                }
              }
            }

            // Offset (payment) line — total gross (or net for reverse charge lines).
            // The line is on the user-selected offset account (bank/cash/creditor)
            // instead of the previously hardcoded 1100. Fixes Erhvervsstyrelsen R8.
            const absGross = Math.abs(totalGross);
            const grossNegative = totalGross < 0;
            const offsetAccName = offsetAccount.name || 'Modkonto';
            jeLines.push({
              accountId: offsetAccount.id,
              debit: grossNegative ? r2(absGross) : 0,
              credit: grossNegative ? 0 : r2(absGross),
              description: `${description} – Betaling via ${offsetAccName}`,
              vatCode: null,
              companyId: ctx.activeCompanyId!,
              projectId: null,
            });
            if (grossNegative) totalDebit += r2(absGross); else totalCredit += r2(absGross);

          } else {
            // ── Backward compatibility: Solution A (single-line) path ──
            // Used by old clients / recurring entries that don't send lineItems.
            // Convert to DKK if foreign currency.
            const netAmount = r2(parsedAmount * dkkMultiplier);
            // H5 fix: custom momskodes EGEN sats bruges til momsbeløbsberegning.
            const vatPct = effectiveBodyVatRate ?? vatPercent ?? 25;
            const vatAmount = r2((netAmount * vatPct) / 100);
            const isReverseCharge = !!(effectiveBodyVatCode && REVERSE_CHARGE_CODES.has(effectiveBodyVatCode));
            // For reverse charge: bank pays NET only (supplier adds no VAT)
            // For normal: bank pays GROSS (net + VAT)
            const grossAmount = isReverseCharge ? netAmount : r2(netAmount + vatAmount);

            if (!isFinite(netAmount) || !isFinite(grossAmount)) {
              throw new Error(`Invalid amount: net=${netAmount}, gross=${grossAmount}`);
            }

            const [offsetAccount, inputVatAccount, expenseAccount] = await Promise.all([
              // Use the user-selected offset (Modkonto) account when provided;
              // fall back to Bank 1100 for backward compat with old clients /
              // recurring entries that don't send offsetAccountId.
              // Fixes Erhvervsstyrelsen R8: previously 1100 was hardcoded.
              offsetAccountId
                ? tx.account.findFirst({ where: { id: offsetAccountId, companyId: ctx.activeCompanyId!, isActive: true } })
                : tx.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: '1100', isActive: true } }),
              tx.account.findFirst({ where: { companyId: ctx.activeCompanyId!, number: vatPct === 12 ? '5420' : '5410', isActive: true } }),
              accountId ? tx.account.findFirst({ where: { id: accountId, companyId: ctx.activeCompanyId! } }) : Promise.resolve(null),
            ]);

            if (!offsetAccount || !expenseAccount) {
              throw new Error('Kunne ikke finde modkonto eller omkostningskonto. Vælg en bank- eller kreditorkonto. / Could not find offset or expense account. Select a bank or creditor account.');
            }

            const isNegative = netAmount < 0;
            const absNet = Math.abs(netAmount);
            const absVat = Math.abs(vatAmount);
            const absGross = Math.abs(grossAmount);

            const solAVatCode: VATCode = (effectiveBodyVatCode as VATCode | null) || (vatPct === 25 ? 'K25' : vatPct === 12 ? 'K12' : 'K0');

            // For 0% VAT, append VAT info to the expense line description
            const solAZeroVatSuffix = absVat === 0 && solAVatCode && solAVatCode !== 'NONE' ? ' – Moms 0%' : '';
            jeLines.push({
              accountId: expenseAccount.id,
              debit: isNegative ? 0 : r2(absNet),
              credit: isNegative ? r2(absNet) : 0,
              description: `${description}${solAZeroVatSuffix}`,
              vatCode: solAVatCode,
              companyId: ctx.activeCompanyId!,
              projectId: effectiveProjectId || null,
            });

            if (inputVatAccount && absVat > 0) {
              jeLines.push({
                accountId: inputVatAccount.id,
                debit: isNegative ? 0 : r2(absVat),
                credit: isNegative ? r2(absVat) : 0,
                description: `${description} – Indgående moms ${vatPct}%`,
                vatCode: solAVatCode,
                companyId: ctx.activeCompanyId!,
                projectId: null,
              });

              // ── Reverse charge: output VAT line (CR) ──
              if (isReverseCharge) {
                const outputVatAcc = await tx.account.findFirst({
                  where: { companyId: ctx.activeCompanyId!, number: { in: ['4510', '7100'] }, isActive: true },
                }) ?? await tx.account.findFirst({
                  where: { companyId: ctx.activeCompanyId!, group: 'OUTPUT_VAT', isActive: true },
                });
                if (!outputVatAcc) throw new Error('Output VAT account (udgående moms) not found for reverse charge');
                jeLines.push({
                  accountId: outputVatAcc.id,
                  debit: isNegative ? r2(absVat) : 0,
                  credit: isNegative ? 0 : r2(absVat),
                  description: `${description} – Udgående moms ${vatPct}% (omvendt betalingspligt)`,
                  vatCode: solAVatCode,
                  companyId: ctx.activeCompanyId!,
                  projectId: null,
                });
              }
            }

            // Offset (payment) line — on the user-selected offset account
            // (bank/cash/creditor) instead of the previously hardcoded 1100.
            // Fixes Erhvervsstyrelsen R8.
            const offsetAccName = offsetAccount.name || 'Modkonto';
            jeLines.push({
              accountId: offsetAccount.id,
              debit: isNegative ? r2(absGross) : 0,
              credit: isNegative ? 0 : r2(absGross),
              description: `${description} – Betaling via ${offsetAccName}`,
              vatCode: null,
              companyId: ctx.activeCompanyId!,
              projectId: null,
            });
          }

          // Validate balance BEFORE creating
          totalDebit = jeLines.reduce((s, l) => s + l.debit, 0);
          totalCredit = jeLines.reduce((s, l) => s + l.credit, 0);
          if (jeLines.length < 2 || Math.abs(totalDebit - totalCredit) >= 0.01) {
            throw new Error(`Unbalanced journal entry: DR=${totalDebit}, CR=${totalCredit}, lines=${jeLines.length}`);
          }

          const je = await tx.journalEntry.create({
            data: {
              date: new Date(date),
              description: isPurchaseCreditNote ? `Købskreditnota – ${description}` : `Køb – ${description}`,
              reference: `TX-${newTx.id.slice(0, 8)}`,
              status: 'POSTED',
              userId: ctx.id,
              companyId: ctx.activeCompanyId!,
              currency: jeCurrency,
              exchangeRate: jeExchangeRate ? Number(jeExchangeRate) : null,
              lines: {
                create: jeLines.map(l => ({
                  companyId: l.companyId,
                  account: { connect: { id: l.accountId } },
                  debit: l.debit,
                  credit: l.credit,
                  description: l.description,
                  vatCode: l.vatCode,
                  ...(l.projectId ? { project: { connect: { id: l.projectId } } } : {}),
                })),
              },
            },
          });

          await assignVoucherNumberIfPosted(tx, je.id, ctx.activeCompanyId!, 'POSTED');
          logger.info(`[PURCHASE] Created journal entry ${je.id} for transaction ${newTx.id}: DR=${totalDebit}, CR=${totalCredit}, lines=${jeLines.length}, projectId=${effectiveProjectId || 'none'}`);

          // Seal the paired JournalEntry into the hash chain (Bogføringsloven §10-12).
          // The JournalEntry is the legally authoritative double-entry record.
          await sealJournalEntry(tx, je.id, ctx.activeCompanyId!);
        }

        // Seal the Transaction itself into its own hash chain. Transactions
        // carry their own recordHash so an auditor can verify their integrity
        // independently of the JournalEntry (e.g. SALE/BANK/SALARY transactions
        // don't have a paired JournalEntry but are still bookkeeping records).
        await sealTransaction(tx, newTx.id, ctx.activeCompanyId!);

        return newTx;
      });
    } catch (txError) {
      logger.error('[PURCHASE] Atomic transaction+journal creation failed:', txError);
      const errMsg = txError instanceof Error ? txError.message : 'Unknown error';
      return NextResponse.json(
        { error: `Kunne ikke bogføre indkøb: ${errMsg}. / Failed to record purchase: ${errMsg}.` },
        { status: 500 }
      );
    }

    // Audit log
    await auditCreate(
      ctx.id,
      'Transaction',
      transaction.id,
      {
        type: txType,
        date,
        amount: parsedAmount,
        description,
        vatPercent,
        receiptImage,
        accountId,
        projectId: effectiveProjectId,
        documentType: isPurchaseCreditNote ? 'PURCHASE_CREDIT_NOTE' : null,
        originalTransactionId: resolvedOriginalTransactionId,
        // H5 fix: custom momskoder der blev resolved ved bogføring — gør
        // udbytterens valg (f.eks. "K23" → intern K25, sats 5%) sporbar.
        ...(customVatAudit.length > 0 ? { customVatCodesUsed: customVatAudit } : {}),
      },
      requestMetadata(request),
      ctx.activeCompanyId
    );

    // Trigger initial backup on first tenant data input
    ensureInitialBackup(ctx.activeCompanyId!, ctx.id);

    notifyDataChanges([
      { scope: 'transactions', companyId: ctx.activeCompanyId!, action: 'create' },
      { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
      { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
      { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
      { scope: 'reports', companyId: ctx.activeCompanyId!, action: 'update' },
    ]).catch(() => {});

    return NextResponse.json({ transaction });
  } catch (error) {
    logger.error('Create transaction error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
});

// PUT - Update a transaction (e.g., attach receipt) — with audit trail
export const PUT = withGuard({
  auth: true,
  requireCompany: true,
  blockOversight: true,
  blockDemo: true,
  requireTokenPay: true,
  permissions: [Permission.DATA_EDIT],
}, async (request, ctx) => {
  try {
    const body = await request.json();
    const { id, receiptImage } = body;

    if (!id) {
      return NextResponse.json(
        { error: 'Transaction ID is required' },
        { status: 400 }
      );
    }

    // Verify ownership
    
    const existing = await db.transaction.findFirst({
      where: { id, ...tenantFilter(ctx) },
    });

    if (!existing) {
      return NextResponse.json(
        { error: 'Transaction not found' },
        { status: 404 }
      );
    }

    // Update only allowed fields
    const updateData: Record<string, unknown> = {};
    if (receiptImage !== undefined) {
      updateData.receiptImage = receiptImage;
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(
        { error: 'No fields to update' },
        { status: 400 }
      );
    }

    const transaction = await db.transaction.update({
      where: { id },
      data: updateData as Prisma.TransactionUpdateInput,
    });

    // Audit log with old/new values
    await auditUpdate(
      ctx.id,
      'Transaction',
      id,
      { receiptImage: existing.receiptImage },
      { receiptImage },
      requestMetadata(request),
      ctx.activeCompanyId
    );

    return NextResponse.json({ transaction });
  } catch (error) {
    logger.error('Update transaction error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
});

// DELETE - Soft-delete (cancel) a transaction — NOT a hard delete
// Per bogføringsloven, transactions must be preserved (cancelled, not deleted)
export const DELETE = withGuard({
  auth: true,
  requireCompany: true,
  blockOversight: true,
  blockDemo: true,
  requireTokenPay: true,
  permissions: [Permission.DATA_DELETE],
}, async (request, ctx) => {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const reason = searchParams.get('reason') || 'SYSTEM:USER_REQUESTED';

    if (!id) {
      return NextResponse.json(
        { error: 'Transaction ID is required' },
        { status: 400 }
      );
    }

    // Verify ownership
    
    const transaction = await db.transaction.findFirst({
      where: { id, ...tenantFilter(ctx), cancelled: false },
    });

    if (!transaction) {
      return NextResponse.json(
        { error: 'Transaction not found or already cancelled' },
        { status: 404 }
      );
    }

    // Soft-delete: mark as cancelled instead of deleting.
    //
    // SEALED ROWS: Once a transaction is sealed (recordHash IS NOT NULL), the
    // DB trigger (prisma/journal-immutability.sql) blocks UPDATE on the row.
    // Setting cancelled/cancelReason is an administrative marking — it does
    // NOT change any booked amount (the reversal JE does that). We therefore
    // wrap the flag update in a transaction with immutability_bypass = 'true',
    // matching the pattern used by demo-mode reset and tenant import.
    //
    // Per Bogføringsloven §10-12: the original booked data stays intact; only
    // the cancellation flag is set and a reversal JE is created that nets
    // the original to zero. Both entries remain POSTED + visible.
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL app.immutability_bypass = 'true'`);
      await tx.transaction.update({
        where: { id },
        data: {
          cancelled: true,
          cancelReason: reason,
        },
      });
    });

    // ── Create a reversal journal entry (modpostering) ──
    // Per bogføringsloven §10-12, cancelling a transaction must be done by
    // creating a counter-entry (modpostering) that neutralises the original —
    // NOT by hiding/deleting the original. Both entries stay POSTED + visible
    // in the journal; together they net to zero in all accounting figures
    // (ledger, reports, budgets, cash-flow, aging, etc.).
    //
    // The original journal entry (reference `TX-<id>`) stays POSTED + not
    // cancelled. We create a NEW journal entry with the same lines but
    // debit/credit swapped, reference `REVERSAL-TX-<id>`, so the two entries
    // cancel each other out in every calculation.
    const txRefPrefix = `TX-${id.slice(0, 8)}`;
    const originalJournalEntries = await db.journalEntry.findMany({
      where: {
        reference: txRefPrefix,
        ...tenantFilter(ctx),
        cancelled: false,
      },
      include: {
        lines: true,
      },
    });

    for (const originalJE of originalJournalEntries) {
      // Create the reversal entry with swapped debit/credit on each line.
      //
      // DATE: the reversal is dated at the ORIGINAL journal entry's date — NOT
      // `new Date()` (today). This is critical for period-based reports (VAT,
      // profit & loss): if the reversal were dated at the cancellation date and
      // that falls in a different reporting period, the original and reversal
      // would not net to zero within any single period's report, leaving stale
      // VAT/amounts in the original period. Dating the reversal at the original
      // date keeps both entries in the same period so they always net out.
      // (computeVATRegister additionally excludes cancelled-transaction JEs as
      // a belt-and-suspenders safeguard, but dating them in the same period is
      // the correct accounting treatment and keeps the ledger consistent too.)
      const reversalJE = await db.journalEntry.create({
        data: {
          date: originalJE.date,
          description: `Annullering – ${originalJE.description}`,
          reference: `REVERSAL-${originalJE.reference || txRefPrefix}`,
          status: 'POSTED',
          userId: ctx.id,
          companyId: ctx.activeCompanyId!,
          currency: originalJE.currency || 'DKK',
          exchangeRate: originalJE.exchangeRate ? Number(originalJE.exchangeRate) : null,
          lines: {
            create: originalJE.lines.map((line) => ({
              companyId: line.companyId,
              account: { connect: { id: line.accountId } },
              // Swap debit ↔ credit to reverse the entry
              debit: Number(line.credit) || 0,
              credit: Number(line.debit) || 0,
              description: `Annullering – ${line.description || ''}`,
              vatCode: line.vatCode,
              ...(line.projectId ? { project: { connect: { id: line.projectId } } } : {}),
            })),
          },
        },
      });

      logger.info(
        `[TRANSACTION CANCEL] Created reversal journal entry ${reversalJE.id} (reference: ${reversalJE.reference}, date: ${originalJE.date.toISOString()}) for transaction ${id}`
      );
    }

    // ── Mark the ORIGINAL journal entries as cancelled ─────────────
    //
    // The original JEs (reference `TX-<id8>`) are POSTED + sealed, so the
    // immutability trigger blocks UPDATE. We set cancelled=true + cancelReason
    // via immutability_bypass (same as the Transaction flag update above).
    //
    // Why: the `cancelled` flag is the PRIMARY signal that bank reconciliation,
    // VAT reports, and dashboards use to exclude an entry. Without it, the
    // original JE would still appear as a match candidate in bank
    // reconciliation (only excluded by the REVERSAL-* pattern on the
    // counter-entry, not on the original itself). Marking the original
    // cancelled makes the exclusion robust + consistent across all features.
    if (originalJournalEntries.length > 0) {
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL app.immutability_bypass = 'true'`);
        await tx.journalEntry.updateMany({
          where: {
            id: { in: originalJournalEntries.map((je) => je.id) },
          },
          data: {
            cancelled: true,
            cancelReason: `Transaction cancelled: ${reason}`,
          },
        });
      });
      logger.info(
        `[TRANSACTION CANCEL] Marked ${originalJournalEntries.length} original journal entry(s) as cancelled for transaction ${id}`
      );

      // ── Unmatch any bank statement lines pointing at the cancelled JEs ──
      //
      // Bank statement lines that were matched to the original (now cancelled)
      // journal entry lines must be released back to UNMATCHED — otherwise the
      // bank reconciliation UI still shows them as "MATCHED" to a cancelled
      // entry, which is misleading. The user can then re-match them to a
      // different (valid) journal entry.
      //
      // We collect all JournalEntryLine IDs from the cancelled JEs, then
      // update all BankStatementLines whose matchedJournalLineId is in that
      // set: clear the match + reset status to UNMATCHED.
      const cancelledJournalLineIds = originalJournalEntries.flatMap(
        (je) => je.lines.map((l) => l.id),
      );

      if (cancelledJournalLineIds.length > 0) {
        const unmatchResult = await db.bankStatementLine.updateMany({
          where: {
            matchedJournalLineId: { in: cancelledJournalLineIds },
          },
          data: {
            reconciliationStatus: 'UNMATCHED',
            matchedJournalLineId: null,
            matchedAt: null,
            matchConfidence: null,
            matchMethod: null,
            aiReasons: null,
          },
        });
        if (unmatchResult.count > 0) {
          logger.info(
            `[TRANSACTION CANCEL] Unmatched ${unmatchResult.count} bank statement line(s) that pointed at cancelled journal entries for transaction ${id}`
          );
        }
      }
    }

    // Audit log
    await auditCancel(
      ctx.id,
      'Transaction',
      id,
      reason,
      requestMetadata(request),
      ctx.activeCompanyId
    );

    notifyDataChanges([
      { scope: 'transactions', companyId: ctx.activeCompanyId!, action: 'delete' },
      { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
      { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
      { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
      { scope: 'reports', companyId: ctx.activeCompanyId!, action: 'update' },
      // Bank reconciliation must refresh — matched bank lines may have been
      // released back to UNMATCHED when the transaction was cancelled.
      { scope: 'bank-reconciliation', companyId: ctx.activeCompanyId!, action: 'update' },
    ]).catch(() => {});

    return NextResponse.json({ success: true, message: 'Transaction cancelled (soft-delete)' });
  } catch (error) {
    logger.error('Cancel transaction error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
});

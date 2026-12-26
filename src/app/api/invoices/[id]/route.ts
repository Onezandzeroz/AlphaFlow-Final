import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { auditUpdate, auditCreate, auditLog, requestMetadata } from '@/lib/audit';
import { VATCode } from '@prisma/client';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { assignVoucherNumberIfPosted } from '@/lib/voucher-number';
import { notifyDataChanges } from '@/lib/notify-data-change';
// H6 fix (Erhvervsstyrelsen kolonne H, Bilag 1, 3, b): custom salgs-momskoder
// (f.eks. "S07") skal kunne vælges ved salg og posteres korrekt. Resolvers
// til intern enum-kode ved JE-oprettelse så Prisma-enum-validering ikke fejler.
import { resolveVatCodesForLines } from '@/lib/vat-resolve';

// GET /api/invoices/[id] - Get a specific invoice
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };

      const invoice = await db.invoice.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!invoice) {
        return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
      }

      // ── Self-healing: ensure the cash receipt JE exists for a PAID invoice ──
      // If the invoice is PAID but the cash receipt journal entry (Debit Bank /
      // Credit Receivables, reference = invoiceNumber-IND) is missing — e.g.
      // because the Mark-Paid PAID transition failed to create it (transient
      // DB error) — create it now (idempotent). This guarantees the financial
      // journal reflects the payment. Non-fatal: a failure is logged, not
      // thrown, so the GET still returns the invoice.
      if (invoice.status === 'PAID') {
        try {
          const accrualRef = invoice.invoiceNumber;
          const cashRef = `${invoice.invoiceNumber}-IND`;
          const existingJEs = await db.journalEntry.findMany({
            where: { ...tenantFilter(ctx), reference: { in: [accrualRef, cashRef] }, cancelled: false },
            select: { reference: true },
          });
          const existingRefs = new Set(existingJEs.map((je) => je.reference));
          // Only create the cash receipt if the accrual entry exists — otherwise
          // crediting Receivables without the accrual's debit would make the
          // Receivables balance negative (inconsistent). A missing accrual is a
          // separate failure that needs its own backfill.
          if (!existingRefs.has(accrualRef)) {
            logger.warn(
              `[Invoice GET] Self-healing skipped for ${invoice.invoiceNumber}: accrual entry missing (reference=${accrualRef}) — create the accrual first.`,
            );
          } else if (!existingRefs.has(cashRef)) {
            await createCashReceiptJournalEntry(ctx, invoice, invoice.paidDate ?? undefined);
          }
        } catch (err) {
          logger.warn(
            `[Invoice GET] Self-healing cash receipt failed for ${invoice.invoiceNumber} (companyId=${ctx.activeCompanyId}):`,
            err,
          );
        }
      }

      return NextResponse.json({ invoice });
    } catch (error) {
      logger.error('Failed to fetch invoice:', error);
      return NextResponse.json({ error: 'Failed to fetch invoice' }, { status: 500 });
    }
  }
);

// ─── Helper: Get effective companyId for data creation ───────────────
function effectiveCompanyId(ctx: { activeCompanyId: string | null; isOversightMode: boolean }): string {
  return ctx.activeCompanyId!;
}

// ─── Helper: Create accrual journal entry (on SENT) ──────────────────
//
// Accrual entry recognizes revenue when the invoice is sent (periodiseringsprincippet):
//   DEBIT  1200 Tilgodehavender   (gross amount incl. VAT)
//   CREDIT 4xxx Revenue accounts   (net per line item)
//   CREDIT 4510/4520 VAT accounts  (VAT amounts)
//
async function createAccrualJournalEntry(
  ctx: { id: string; activeCompanyId: string | null; isOversightMode: boolean; demoModeEnabled: boolean; isDemoCompany: boolean },
  existing: { id: string; invoiceNumber: string; customerName: string; issueDate: Date; lineItems: any; projectId?: string | null; documentType?: string },
): Promise<{ success: boolean; reason?: string; journalEntryId?: string; debit?: number; credit?: number }> {
  // Credit notes are the mirror of an invoice: instead of Debit Receivables /
  // Credit Revenue+VAT, they Credit Receivables / Debit Revenue+VAT. We build
  // the lines exactly as for an invoice, then swap debit↔credit for every
  // line when this is a credit note. Amounts are stored as positive numbers
  // on the Invoice row; the documentType carries the sign.
  //
  // ROBUST DETECTION: Check documentType FIRST (the canonical source). If
  // it's not CREDIT_NOTE (e.g., old data created before the documentType
  // field was added, or imported from a backup that didn't have the field),
  // fall back to checking the invoice number prefix against the company's
  // creditNotePrefix. This catches credit notes that have documentType=
  // 'INVOICE' (the default) but were clearly created as credit notes
  // (numbered with the KRE- prefix).
  const companyForPrefix = await db.company.findFirst({
    where: { id: effectiveCompanyId(ctx) },
    select: { creditNotePrefix: true, invoicePrefix: true },
  });
  const creditNotePrefix = companyForPrefix?.creditNotePrefix;
  const isCreditNote =
    existing.documentType === 'CREDIT_NOTE' ||
    // Fallback: invoice number starts with the credit note prefix (e.g. "KRE-")
    // This catches old credit notes where documentType defaulted to INVOICE.
    (!!creditNotePrefix && existing.invoiceNumber.startsWith(creditNotePrefix + '-'));

  // Log the detection result for debugging — if a credit note is being
  // booked as an invoice, this log will show why.
  if (isCreditNote && existing.documentType !== 'CREDIT_NOTE') {
    logger.warn(
      `[createAccrualJournalEntry] Credit note ${existing.invoiceNumber} has documentType="${existing.documentType}" but detected as credit note via prefix "${creditNotePrefix}". Consider updating the documentType field in the DB.`,
      { invoiceId: existing.id, invoiceNumber: existing.invoiceNumber, documentType: existing.documentType, creditNotePrefix }
    );
  }

  const docLabel = isCreditNote ? 'Kreditnota' : 'Faktura';
  const lineItems = existing.lineItems as Array<{
    description: string;
    quantity: number;
    unitPrice: number;
    vatPercent: number;
    vatCode?: string;
    accountId?: string;
  }>;

  // Look up required system accounts
  const receivablesAccount = await db.account.findFirst({
    where: { ...tenantFilter(ctx as any), number: '1200', isActive: true },
  });
  const outputVat25Account = await db.account.findFirst({
    where: { ...tenantFilter(ctx as any), number: '4510', isActive: true },
  });
  const outputVat12Account = await db.account.findFirst({
    where: { ...tenantFilter(ctx as any), number: '4520', isActive: true },
  });

  if (!receivablesAccount) {
    logger.warn(`[Invoice SENT] Account 1200 (Tilgodehavender) not found. Skipping accrual journal entry for ${existing.invoiceNumber}.`);
    return { success: false, reason: 'ACCOUNT_1200_NOT_FOUND' };
  }

  // Look up default revenue account for line items missing accountId
  const defaultRevenueAccount = await db.account.findFirst({
    where: { ...tenantFilter(ctx as any), number: '4100', isActive: true },
  });

  // Build journal entry lines
  const jeLines: Array<{
    accountId: string;
    debit: number;
    credit: number;
    description: string;
    vatCode?: string | null;
  }> = [];
  let totalGross = 0;
  const vatByRate: Record<number, number> = {};

  // H6 fix: resolve custom momskoder på linjeposterne (f.eks. "S07") til
  // interne enum-koder FØR JE-linjerne bygges. Momsmængden kommer fra
  // linjens vatPercent (sæt af UI med den custom sats), så beløbene er
  // korrekte; kun den gemte KODE normaliseres til intern repræsentation.
  const vatResolutions = await resolveVatCodesForLines(
    effectiveCompanyId(ctx),
    lineItems.map((item) => item.vatCode),
  );

  for (const item of lineItems) {
    if (!item.description.trim() || item.unitPrice <= 0) continue;
    const netAmount = Number(item.quantity) * Number(item.unitPrice);
    const vatAmount = (netAmount * Number(item.vatPercent)) / 100;
    const grossAmount = netAmount + vatAmount;

    // Credit the revenue account specified on the line item (default to 4100 if missing).
    //
    // VAT CODE ON THE REVENUE LINE: the line item's canonical vatCode
    // (S25/S12/S23/…) is stamped on the revenue line so the journal shows
    // WHICH code was used to determine the VAT treatment — including 0%
    // codes (EU sale / reverse charge), where no VAT-account line exists at
    // all and the code would otherwise be invisible on the entry. This
    // mirrors the purchase flow, which stamps codes on expense lines.
    //
    // SAFETY: every VAT aggregator (computeVATRegister, the SAF-T export
    // summary, enrich*) filters by account.group (OUTPUT_VAT/INPUT_VAT), so
    // coded revenue lines can never inflate VAT totals. Old invoices whose
    // lineItems predate the vatCode field fall back to null (no badge).
    const revenueAccountId = item.accountId || defaultRevenueAccount?.id;
    if (revenueAccountId) {
      // H6 fix: custom koder resolves til intern enum-kode; ukendte koder
      // logges og gemmes som null i stedet for at crashe Prisma-valideringen.
      const resolvedVat = vatResolutions.get(item.vatCode ?? '');
      if (item.vatCode && item.vatCode !== 'NONE' && !resolvedVat) {
        logger.warn(
          `[createAccrualJournalEntry] Unknown VAT code "${item.vatCode}" on line "${item.description}" for ${existing.invoiceNumber} — line booked without VAT code.`
        );
      }
      const lineVatCode =
        resolvedVat?.stored ?? null;
      jeLines.push({
        accountId: revenueAccountId,
        debit: 0,
        credit: netAmount,
        description: item.description,
        vatCode: lineVatCode,
      });
    } else {
      logger.warn(`[Invoice SENT] Line item "${item.description}" has no accountId and no default revenue account (4100). Revenue credit will be missing for ${existing.invoiceNumber}.`);
    }

    // Accumulate VAT by rate
    if (vatAmount > 0) {
      vatByRate[item.vatPercent] = (vatByRate[item.vatPercent] || 0) + vatAmount;
    }

    totalGross += grossAmount;
  }

  // Debit line: Receivables (total gross amount)
  if (totalGross > 0) {
    jeLines.unshift({
      accountId: receivablesAccount.id,
      debit: totalGross,
      credit: 0,
      description: `${existing.invoiceNumber} – ${existing.customerName}`,
    });
  }

  // Credit lines: Output VAT by rate
  if (vatByRate[25] && outputVat25Account) {
    jeLines.push({
      accountId: outputVat25Account.id,
      debit: 0,
      credit: vatByRate[25],
      description: `${existing.invoiceNumber} – Udgående moms 25%`,
      vatCode: 'S25',
    });
  }
  if (vatByRate[12] && outputVat12Account) {
    jeLines.push({
      accountId: outputVat12Account.id,
      debit: 0,
      credit: vatByRate[12],
      description: `${existing.invoiceNumber} – Udgående moms 12%`,
      vatCode: 'S12',
    });
  }

  // Credit note: mirror every line (swap debit ↔ credit) so the entry
  // reduces receivables + reverses revenue/VAT instead of booking them.
  if (isCreditNote) {
    for (const l of jeLines) {
      const d = l.debit;
      l.debit = l.credit;
      l.credit = d;
    }
  }

  // Validate balance
  const totalDebit = jeLines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = jeLines.reduce((s, l) => s + l.credit, 0);

  if (jeLines.length < 2 || Math.abs(totalDebit - totalCredit) >= 0.01) {
    logger.warn(
      `[${docLabel} SENT] Accrual journal entry for ${existing.invoiceNumber} is not balanced: debit=${totalDebit}, credit=${totalCredit}. Skipping.`
    );
    return { success: false, reason: 'UNBALANCED', debit: totalDebit, credit: totalCredit };
  }

  // Create the journal entry (reference = invoiceNumber, no suffix)
  const je = await db.$transaction(async (tx) => {
    const journalEntry = await tx.journalEntry.create({
      data: {
        date: existing.issueDate,
        // For invoices: "Tilgodehavende – Faktura INV-... – Customer"
        // For credit notes: "Kreditnota – KRE-... – Customer" (no "Tilgodehavende"
        // prefix since a credit note REDUCES the receivable, not increases it)
        description: isCreditNote
          ? `Kreditnota – ${existing.invoiceNumber} – ${existing.customerName}`
          : `Tilgodehavende – ${docLabel} ${existing.invoiceNumber} – ${existing.customerName}`,
        reference: existing.invoiceNumber,
        status: 'POSTED',
        userId: ctx.id,
        companyId: effectiveCompanyId(ctx),
        lines: {
          create: jeLines.map(l => ({
            companyId: effectiveCompanyId(ctx),
            accountId: l.accountId,
            debit: l.debit,
            credit: l.credit,
            description: l.description,
            vatCode: (l.vatCode as VATCode | undefined) ?? null,
            // Propagate the invoice's project onto every journal line so
            // the project detail's Transactions tab + KPIs reflect it.
            // Scalar syntax (matching accountId above) — Prisma v6 requires
            // consistent syntax within a nested create.
            projectId: existing.projectId ?? null,
          })),
        },
      },
    });

    // Assign voucher number for POSTED journal entry
    await assignVoucherNumberIfPosted(tx, journalEntry.id, effectiveCompanyId(ctx), 'POSTED');

    return journalEntry;
  });

  await auditCreate(
    ctx.id,
    'JournalEntry',
    je.id,
    { autoCreated: true, invoiceId: existing.id, reference: existing.invoiceNumber, type: 'accrual', totalDebit, totalCredit },
    { source: 'invoice_sent' },
    ctx.activeCompanyId
  );

  return { success: true, journalEntryId: je.id };
}

// ─── Helper: Create cash receipt journal entry (on PAID) ─────────────
//
// Cash receipt entry records the payment into the bank:
//   DEBIT  1100 Bankkonto           (gross amount incl. VAT)
//   CREDIT 1200 Tilgodehavender     (gross amount – clears the receivable)
//
export async function createCashReceiptJournalEntry(
  ctx: { id: string; activeCompanyId: string | null; isOversightMode: boolean; demoModeEnabled: boolean; isDemoCompany: boolean },
  existing: { id: string; invoiceNumber: string; customerName: string; issueDate: Date; total: number | { toNumber(): number }; projectId?: string | null; documentType?: string },
  paymentDate?: Date,
): Promise<boolean> {
  // For a credit note, "PAID" means the refund is paid out to the customer,
  // so the cash entry is mirrored: Credit Bank / Debit Receivables (instead
  // of Debit Bank / Credit Receivables). We build the invoice-style lines
  // then swap when this is a credit note.
  //
  // ROBUST DETECTION: Same fallback as createAccrualJournalEntry — check
  // documentType first, then fall back to the creditNotePrefix.
  const companyForPrefix = await db.company.findFirst({
    where: { id: effectiveCompanyId(ctx) },
    select: { creditNotePrefix: true },
  });
  const creditNotePrefix = companyForPrefix?.creditNotePrefix;
  const isCreditNote =
    existing.documentType === 'CREDIT_NOTE' ||
    (!!creditNotePrefix && existing.invoiceNumber.startsWith(creditNotePrefix + '-'));
  const docLabel = isCreditNote ? 'Kreditnota' : 'Faktura';
  // Look up Bank account (1100) and Receivables account (1200)
  const bankAccount = await db.account.findFirst({
    where: { ...tenantFilter(ctx as any), number: '1100', isActive: true },
  });
  const receivablesAccount = await db.account.findFirst({
    where: { ...tenantFilter(ctx as any), number: '1200', isActive: true },
  });

  if (!bankAccount) {
    logger.warn(`[Invoice PAID] Account 1100 (Bankkonto) not found. Skipping cash receipt journal entry for ${existing.invoiceNumber}.`);
    return false;
  }
  if (!receivablesAccount) {
    logger.warn(`[Invoice PAID] Account 1200 (Tilgodehavender) not found. Skipping cash receipt journal entry for ${existing.invoiceNumber}.`);
    return false;
  }

  const grossAmount = typeof existing.total === 'number' ? existing.total : existing.total.toNumber();
  if (grossAmount <= 0) return false;

  const jeLines = [
    {
      accountId: bankAccount.id,
      debit: grossAmount,
      credit: 0,
      description: `${existing.invoiceNumber} – ${isCreditNote ? 'Udbetaling til' : 'Indbetaling fra'} ${existing.customerName}`,
    },
    {
      accountId: receivablesAccount.id,
      debit: 0,
      credit: grossAmount,
      description: `${existing.invoiceNumber} – Udregning af tilgodehavende`,
    },
  ];

  // Credit note: mirror (refund flows OUT of the bank, receivable increases
  // back toward the customer). Swap debit ↔ credit on every line.
  if (isCreditNote) {
    for (const l of jeLines) {
      const d = l.debit;
      l.debit = l.credit;
      l.credit = d;
    }
  }

  // Reference uses "-IND" suffix to distinguish from the accrual entry
  const cashRef = `${existing.invoiceNumber}-IND`;

  const je = await db.$transaction(async (tx) => {
    const journalEntry = await tx.journalEntry.create({
      data: {
        date: paymentDate || existing.issueDate,
        description: `${isCreditNote ? 'Udbetaling' : 'Indbetaling'} – ${docLabel} ${existing.invoiceNumber} – ${existing.customerName}`,
        reference: cashRef,
        status: 'POSTED',
        userId: ctx.id,
        companyId: effectiveCompanyId(ctx),
        lines: {
          create: jeLines.map(l => ({
            companyId: effectiveCompanyId(ctx),
            accountId: l.accountId,
            debit: l.debit,
            credit: l.credit,
            description: l.description,
            vatCode: null,
            // Propagate the invoice's project onto every journal line.
            // Scalar syntax (matching accountId above).
            projectId: existing.projectId ?? null,
          })),
        },
      },
    });

    // Assign voucher number for POSTED journal entry
    await assignVoucherNumberIfPosted(tx, journalEntry.id, effectiveCompanyId(ctx), 'POSTED');

    return journalEntry;
  });

  await auditCreate(
    ctx.id,
    'JournalEntry',
    je.id,
    { autoCreated: true, invoiceId: existing.id, reference: cashRef, type: 'cash_receipt', totalDebit: grossAmount, totalCredit: grossAmount },
    { source: 'invoice_paid' },
    ctx.activeCompanyId
  );

  return true;
}

// ─── Helper: Cancel journal entries by reference ─────────────────────
async function cancelJournalEntries(
  ctx: any,
  references: string[],
  reason: string,
): Promise<number> {
  let cancelledCount = 0;

  for (const ref of references) {
    const jes = await db.journalEntry.findMany({
      where: {
        ...tenantFilter(ctx),
        reference: ref,
        cancelled: false,
      },
    });

    for (const je of jes) {
      await db.journalEntry.update({
        where: { id: je.id },
        data: {
          cancelled: true,
          status: 'CANCELLED',
          cancelReason: reason,
        },
      });
      cancelledCount++;

      // Audit each individual JE cancellation
      await auditLog({
        action: 'CANCEL',
        entityType: 'JournalEntry',
        entityId: je.id,
        userId: (ctx as any)?.id ?? '',
        companyId: (ctx as any)?.activeCompanyId ?? null,
        metadata: { reason, invoiceId: references.find(r => je.reference?.startsWith(r.replace('-IND', ''))), cancelReason: reason },
      });
    }
  }

  return cancelledCount;
}

// PUT /api/invoices/[id] - Update invoice (e.g., change status) — with audit trail
export const PUT = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.DATA_EDIT] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };
      const body = await request.json();

      const existing = await db.invoice.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!existing) {
        return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
      }

      const previousStatus = existing.status;
      const newStatus = body.status;

      // ─── Guard: a sent/paid/cancelled invoice cannot be reverted to DRAFT ──
      // Once an invoice has been sent (status SENT/PAID/CANCELLED), its accrual
      // journal entry exists (+ for PAID, a cash receipt). Reverting to DRAFT
      // would silently cancel those entries + let the user re-edit a document
      // already transmitted to a customer / recorded in the ledger — a
      // bookkeeping-integrity risk. Blocked server-side so the UI restriction
      // (disabled "Skift status → Kladde" menu item) can't be bypassed via API.
      if (newStatus === 'DRAFT' && previousStatus !== 'DRAFT') {
        return NextResponse.json(
          {
            error:
              'En sendt, betalt eller annulleret faktura kan ikke ændres tilbage til kladde. Dokumentet har allerede bogførte poster. Annuller fakturaen eller opret en ny i stedet.',
            code: 'CANNOT_REVERT_TO_DRAFT',
          },
          { status: 400 }
        );
      }

      // ─── Paid date (user-selectable when marking an invoice as PAID) ─────
      // Allows the user to record the actual date the invoice was paid when
      // it differs from today (e.g. bank payment posted a few days ago).
      // Validated and used for the cash receipt journal entry date + stored
      // on the Invoice row for display in the invoice list.
      //
      // `paidDateForUpdate` is the value persisted to the Invoice row:
      //  - → PAID: the user-selected date (or today by default)
      //  - PAID → other: null (clear the paid date, the invoice is no longer paid)
      //  - otherwise: undefined (leave the existing value untouched)
      let paidDate: Date | undefined;
      let paidDateForUpdate: Date | null | undefined;
      if (newStatus === 'PAID' && previousStatus !== 'PAID') {
        if (body.paidDate !== undefined && body.paidDate !== null && body.paidDate !== '') {
          const parsed = new Date(body.paidDate);
          if (isNaN(parsed.getTime())) {
            return NextResponse.json(
              { error: 'Ugyldig betalingsdato (paidDate)' },
              { status: 400 }
            );
          }
          paidDate = parsed;
        } else {
          paidDate = new Date(); // default to today if not provided
        }
        paidDateForUpdate = paidDate;
      } else if (previousStatus === 'PAID' && newStatus && newStatus !== 'PAID') {
        // Moving away from PAID — clear the stored paid date so a stale value
        // is never shown in the invoice list after the invoice is un-paid.
        paidDateForUpdate = null;
      }

      // ─── Recalculate totals from lineItems (same logic as POST) ────
      let subtotal: number | undefined;
      let vatTotal: number | undefined;
      let total: number | undefined;

      if (Array.isArray(body.lineItems) && body.lineItems.length > 0) {
        subtotal = body.lineItems.reduce((sum: number, item: { quantity: number; unitPrice: number }) => {
          return sum + (Number(item.quantity) * Number(item.unitPrice));
        }, 0);

        vatTotal = body.lineItems.reduce((sum: number, item: { quantity: number; unitPrice: number; vatPercent: number }) => {
          return sum + ((Number(item.quantity) * Number(item.unitPrice) * Number(item.vatPercent)) / 100);
        }, 0);

        total = subtotal! + vatTotal!;
      }

      // Build old/new data for audit
      const oldData: Record<string, unknown> = {
        status: previousStatus,
        notes: existing.notes,
        lineItems: existing.lineItems,
        subtotal: existing.subtotal,
        vatTotal: existing.vatTotal,
        total: existing.total,
        issueDate: existing.issueDate,
        dueDate: existing.dueDate,
        paidDate: existing.paidDate,
      };
      const newData: Record<string, unknown> = {};
      if (newStatus) newData.status = newStatus;
      if (paidDateForUpdate !== undefined) newData.paidDate = paidDateForUpdate;
      if (body.notes !== undefined) newData.notes = body.notes;
      if (body.customerName !== undefined) newData.customerName = body.customerName;
      if (body.customerAddress !== undefined) newData.customerAddress = body.customerAddress;
      if (body.customerEmail !== undefined) newData.customerEmail = body.customerEmail;
      if (body.customerPhone !== undefined) newData.customerPhone = body.customerPhone;
      if (body.customerCvr !== undefined) newData.customerCvr = body.customerCvr;
      if (body.lineItems !== undefined) newData.lineItems = body.lineItems;
      if (subtotal !== undefined) newData.subtotal = subtotal;
      if (vatTotal !== undefined) newData.vatTotal = vatTotal;
      if (total !== undefined) newData.total = total;
      if (body.issueDate) newData.issueDate = body.issueDate;
      if (body.dueDate) newData.dueDate = body.dueDate;

      // Update the invoice
      const invoice = await db.invoice.update({
        where: { id },
        data: {
          ...(newStatus && { status: newStatus }),
          ...(paidDateForUpdate !== undefined && { paidDate: paidDateForUpdate }),
          ...(body.notes !== undefined && { notes: body.notes }),
          ...(body.customerName !== undefined && { customerName: body.customerName }),
          ...(body.customerAddress !== undefined && { customerAddress: body.customerAddress }),
          ...(body.customerEmail !== undefined && { customerEmail: body.customerEmail }),
          ...(body.customerPhone !== undefined && { customerPhone: body.customerPhone }),
          ...(body.customerCvr !== undefined && { customerCvr: body.customerCvr }),
          ...(body.lineItems && { lineItems: body.lineItems }),
          ...(subtotal !== undefined && { subtotal }),
          ...(vatTotal !== undefined && { vatTotal }),
          ...(total !== undefined && { total }),
          ...(body.issueDate && { issueDate: new Date(body.issueDate) }),
          ...(body.dueDate && { dueDate: new Date(body.dueDate) }),
        },
      });

      // Audit log
      await auditUpdate(ctx.id, 'Invoice', id, oldData, newData, requestMetadata(request), ctx.activeCompanyId);

      const accrualRef = existing.invoiceNumber;
      const cashRef = `${existing.invoiceNumber}-IND`;

      // ─── STATUS TRANSITION: DRAFT → SENT ────────────────────────────
      // Create accrual journal entry (double-entry bookkeeping only)
      // This follows the accrual principle (periodiseringsprincippet):
      // Revenue is recognized when the invoice is sent, not when paid.
      if (newStatus === 'SENT' && previousStatus === 'DRAFT') {
        // Create accrual journal entry if none exists
        const existingJE = await db.journalEntry.findFirst({
          where: {
            ...tenantFilter(ctx),
            reference: accrualRef,
            cancelled: false,
          },
        });
        if (!existingJE) {
          await createAccrualJournalEntry(ctx, existing);
        }
      }

      // ─── STATUS TRANSITION: → PAID ──────────────────────────────────
      // Create cash receipt journal entry (Debit: Bank, Credit: Receivables)
      // Also ensure accrual entry exists (covers DRAFT → PAID edge case
      // and existing SENT invoices from before the accrual-on-SENT code change)
      if (newStatus === 'PAID' && previousStatus !== 'PAID') {
        // Use the user-selected paid date (defaults to today when not provided).
        // This date becomes the booking date of the cash receipt journal entry
        // (Debit Bank / Credit Receivables), keeping the ledger aligned with
        // the actual bank settlement date.
        const paymentDate = paidDate ?? new Date();

        // Ensure accrual entry exists (covers DRAFT → PAID and old SENT → PAID)
        const existingAccrualJE = await db.journalEntry.findFirst({
          where: {
            ...tenantFilter(ctx),
            reference: accrualRef,
            cancelled: false,
          },
        });
        if (!existingAccrualJE) {
          await createAccrualJournalEntry(ctx, existing);
        }

        // Create cash receipt journal entry (Debit: Bank, Credit: Receivables)
        const existingCashJE = await db.journalEntry.findFirst({
          where: {
            ...tenantFilter(ctx),
            reference: cashRef,
            cancelled: false,
          },
        });
        if (!existingCashJE) {
          // Non-fatal: the invoice status is already committed to PAID above.
          // If the cash receipt creation throws, DON'T propagate — that would
          // return a 500, leaving the user with a PAID invoice + no closing
          // entry + an error toast. Instead, log the failure; the self-healing
          // on GET /api/invoices/[id] will retry creating the cash receipt on
          // the next fetch.
          try {
            await createCashReceiptJournalEntry(ctx, existing, paymentDate);
          } catch (err) {
            logger.error(
              `[Invoice PAID] Failed to create cash receipt JE for ${existing.invoiceNumber} (status already PAID — self-healing will retry on next GET):`,
              err,
            );
          }
        }
      }

      // ─── STATUS TRANSITION: PAID → SENT ─────────────────────────────
      // Cancel ONLY the cash receipt entry (reference = invoiceNumber-IND)
      // Keep the accrual entry (invoice is still outstanding)
      if (previousStatus === 'PAID' && newStatus === 'SENT') {
        await cancelJournalEntries(
          ctx,
          [cashRef],
          `Faktura ${existing.invoiceNumber} ændret fra BETALT til SENDT – indbetaling annulleret`,
        );
        // Do NOT cancel accrual — invoice is still sent/outstanding
      }

      // ─── PAID-syntese: upgrade EInvoiceSendings for this invoice ─────
      // When the Invoice is marked PAID locally, propagate that to all
      // e-invoice sendings for this invoice that are in an eligible state
      // (ACCEPTED / DELIVERED / PENDING_APPROVAL). This closes the loop in
      // the timeline: SENT → DELIVERED → ACCEPTED → PAID, so the tenant
      // sees the full lifecycle end-to-end. Sproom itself doesn't know
      // about payments — this is a local-only synthesis.
      //
      // Run after the cash receipt JE creation so the timeline reflects
      // the actual booking date. Non-fatal: failures are logged (the JE
      // + Invoice status already succeeded).
      if (newStatus === 'PAID' && previousStatus !== 'PAID') {
        try {
          const { applyPaidSyntese } = await import('@/lib/einvoice-status-tracker');
          const paymentDate = paidDate ?? new Date();
          const result = await applyPaidSyntese(
            id,
            paymentDate,
            ctx.id,
          );
          if (result.upgraded > 0) {
            logger.info(`[Invoice PAID] E-invoice PAID-syntese: ${result.upgraded} sendings upgraded`, {
              invoiceId: id,
              invoiceNumber: existing.invoiceNumber,
            });
            // Notify frontend: einvoice-sends scope so the tracking UI
            // + send-status popup refresh in real time.
            notifyDataChanges([
              { scope: 'invoices', companyId: ctx.activeCompanyId!, action: 'update' },
              { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
              { scope: 'einvoice-sends', companyId: ctx.activeCompanyId!, action: 'update' },
            ]).catch(() => {});
          }
        } catch (err) {
          logger.warn(`[Invoice PAID] E-invoice PAID-syntese failed (non-fatal — invoice status already committed):`, err);
        }
      }

      // ─── STATUS TRANSITION: PAID → DRAFT / CANCELLED ────────────────
      // Cancel BOTH the cash receipt entry AND the accrual entry
      if (previousStatus === 'PAID' && newStatus && newStatus !== 'PAID' && newStatus !== 'SENT') {
        await cancelJournalEntries(
          ctx,
          [accrualRef, cashRef],
          `Faktura ${existing.invoiceNumber} ændret fra BETALT til ${newStatus}`,
        );
      }

      // ─── STATUS TRANSITION: SENT → DRAFT / CANCELLED ────────────────
      // Cancel the accrual entry (invoice no longer outstanding)
      if (previousStatus === 'SENT' && newStatus && newStatus !== 'SENT' && newStatus !== 'PAID') {
        await cancelJournalEntries(
          ctx,
          [accrualRef],
          `Faktura ${existing.invoiceNumber} ændret fra SENDT til ${newStatus}`,
        );
      }

      notifyDataChanges([
        { scope: 'invoices', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
      ]).catch(() => {});

      return NextResponse.json({ invoice });
    } catch (error) {
      logger.error('Failed to update invoice:', error);
      return NextResponse.json({ error: 'Failed to update invoice' }, { status: 500 });
    }
  }
);

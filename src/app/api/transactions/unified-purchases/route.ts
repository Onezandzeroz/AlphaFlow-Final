import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tenantFilter, Permission } from '@/lib/rbac';
import { logger } from '@/lib/logger';
import { withGuard } from '@/lib/route-guard';
import { enrichTransactionsWithVAT } from '@/lib/vat-utils';

/**
 * GET /api/transactions/unified-purchases
 *
 * Unified purchase list for the "Køb & Kvittering" tabs (Købsfakturaer /
 * Købs-kreditnota). Merges the TWO purchase sources into ONE list:
 *
 *   1. Locally created purchases — Transaction rows (type = PURCHASE,
 *      cancelled = false). Regular purchases have documentType null; purchase
 *      credit notes are tagged documentType = 'PURCHASE_CREDIT_NOTE' (and
 *      carry negative amounts).
 *
 *   2. Posted e-invoices from Sproom — ReceivedInvoice rows with status
 *      POSTED or SETTLED (the ones that left the e-inbox and were booked).
 *      documentType CREDIT_NOTE / SELF_BILLED = purchase credit notes.
 *
 * Each item is normalized to a common shape (source, kind, date, title,
 * amount, …) so the client can render ONE list with source badges
 * ("E-faktura" / "Manuelt"). Amounts are signed — credit notes are negative.
 *
 * Manual purchases store the NET amount (excl. VAT) while e-invoices store
 * the gross payableAmount (incl. VAT). For a consistent "Beløb" column the
 * gross amount for manual purchases is computed here: authoritative
 * journal-entry VAT (enrichTransactionsWithVAT) with a vatPercent fallback,
 * mirroring the display logic used by the transactions list.
 */
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx) => {
    try {
      const companyId = ctx.activeCompanyId!;

      // ── 1) Locally created purchases (manual source) ────────────────────
      const manualPurchases = await db.transaction.findMany({
        where: {
          ...tenantFilter(ctx),
          type: 'PURCHASE',
          cancelled: false,
        },
        orderBy: { date: 'desc' },
        select: {
          id: true,
          type: true,
          date: true,
          amount: true,
          currency: true,
          amountDKK: true,
          description: true,
          vatPercent: true,
          receiptImage: true,
          documentType: true,
          createdAt: true,
        },
      });

      // ── 2) Posted + settled e-invoices (e-invoice source) ───────────────
      const postedEInvoices = await db.receivedInvoice.findMany({
        where: {
          ...tenantFilter(ctx),
          status: { in: ['POSTED', 'SETTLED'] },
        },
        orderBy: { issueDate: 'desc' },
        select: {
          id: true,
          invoiceNumber: true,
          supplierName: true,
          supplierCvr: true,
          issueDate: true,
          dueDate: true,
          currencyCode: true,
          format: true,
          documentType: true,
          status: true,
          payableAmount: true,
          taxAmount: true,
          taxExclusiveAmount: true,
          journalEntryId: true,
          settledAt: true,
          rawXml: true,
          responseXml: true,
          responseType: true,
          createdAt: true,
        },
      });

      // ── 3) Journal enrichment for the manual purchases ──────────────────
      // enrichTransactionsWithVAT provides the authoritative VAT amount plus
      // the bank-reconciliation (paid) flag per transaction. A second
      // lightweight lookup resolves each purchase's journalEntryId via the
      // JE reference — purchase JEs are created with reference `TX-{id}`.
      const vatMap = await enrichTransactionsWithVAT(
        manualPurchases.map((t) => ({
          id: t.id,
          type: t.type,
          amount: Number(t.amount),
          description: t.description,
          vatPercent: Number(t.vatPercent),
          date: t.date,
        })),
        companyId,
      );

      const linkedJEs = manualPurchases.length > 0
        ? await db.journalEntry.findMany({
            where: {
              companyId,
              status: 'POSTED',
              cancelled: false,
              OR: manualPurchases.map((t) => ({
                reference: { startsWith: `TX-${t.id.slice(0, 8)}`, mode: 'insensitive' },
              })),
            },
            select: { id: true, reference: true },
          })
        : [];
      const jeIdByTxId = new Map<string, string>();
      for (const je of linkedJEs) {
        if (!je.reference) continue;
        for (const t of manualPurchases) {
          if (je.reference === `TX-${t.id}` || je.reference === `TX-${t.id.slice(0, 8)}`) {
            jeIdByTxId.set(t.id, je.id);
          }
        }
      }

      // ── 4) Normalize manual purchases ───────────────────────────────────
      const manualItems = manualPurchases.map((t) => {
        const isCreditNote =
          t.documentType === 'PURCHASE_CREDIT_NOTE' || Number(t.amount) < 0;
        // NET amount incl. legacy fallback. amountDKK is the DKK-converted
        // value for foreign-currency purchases (equals amount for DKK).
        const net = Number(t.amountDKK ?? t.amount) || 0;
        // VAT: journal-derived (authoritative) → vatPercent fallback.
        // Credit notes carry negative VAT (reversal), preserved as-is.
        const enrichment = vatMap.get(t.id);
        const vat = enrichment
          ? enrichment.vatAmount
          : Math.round(net * (Number(t.vatPercent) || 0)) / 100;
        return {
          id: t.id,
          source: 'MANUAL' as const,
          kind: (isCreditNote ? 'CREDIT_NOTE' : 'PURCHASE') as 'PURCHASE' | 'CREDIT_NOTE',
          date: t.date.toISOString(),
          // Manual purchases have no supplier record — the description is
          // the user-entered supplier/purpose text.
          title: t.description,
          invoiceNumber: null as string | null,
          // Gross incl. VAT (signed: negative for credit notes).
          amount: Math.round((net + vat) * 100) / 100,
          netAmount: Math.round(net * 100) / 100,
          vatAmount: Math.round(vat * 100) / 100,
          currency: t.currency || 'DKK',
          // Manual purchases are posted immediately (paired POSTED journal
          // entry is created at creation time).
          status: 'POSTED',
          journalEntryId: jeIdByTxId.get(t.id) ?? null,
          settledAt: null as string | null,
          supplierCvr: null as string | null,
          dueDate: null as string | null,
          format: null as string | null,
          rawXml: null as string | null,
          responseXml: null as string | null,
          responseType: null as string | null,
          receiptImage: t.receiptImage,
          vatPercent: Number(t.vatPercent) || 0,
          bankReconciled: enrichment?.bankReconciled ?? false,
          createdAt: t.createdAt.toISOString(),
        };
      });

      // ── 5) Normalize posted e-invoices ──────────────────────────────────
      const eInvoiceItems = postedEInvoices.map((ri) => {
        const isCreditNote =
          ri.documentType === 'CREDIT_NOTE' || ri.documentType === 'SELF_BILLED';
        const sign = isCreditNote ? -1 : 1;
        return {
          id: ri.id,
          source: 'E_INVOICE' as const,
          kind: (isCreditNote ? 'CREDIT_NOTE' : 'PURCHASE') as 'PURCHASE' | 'CREDIT_NOTE',
          date: ri.issueDate.toISOString(),
          title: ri.supplierName,
          invoiceNumber: ri.invoiceNumber,
          // Gross incl. VAT (signed: negative for credit notes).
          amount: Math.round((sign * (Number(ri.payableAmount) || 0)) * 100) / 100,
          netAmount: Math.round((sign * (Number(ri.taxExclusiveAmount) || 0)) * 100) / 100,
          vatAmount: Math.round((sign * (Number(ri.taxAmount) || 0)) * 100) / 100,
          currency: ri.currencyCode || 'DKK',
          // POSTED | SETTLED (SETTLED = bank recon matched the payment).
          status: ri.status,
          journalEntryId: ri.journalEntryId,
          settledAt: ri.settledAt ? ri.settledAt.toISOString() : null,
          supplierCvr: ri.supplierCvr,
          dueDate: ri.dueDate ? ri.dueDate.toISOString() : null,
          format: ri.format,
          rawXml: ri.rawXml,
          responseXml: ri.responseXml,
          responseType: ri.responseType,
          receiptImage: null as string | null,
          vatPercent: null as number | null,
          bankReconciled: ri.status === 'SETTLED',
          createdAt: ri.createdAt.toISOString(),
        };
      });

      // ── 6) Merge + sort by date (newest first) ──────────────────────────
      const items = [...manualItems, ...eInvoiceItems].sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      );

      return NextResponse.json({ items });
    } catch (error) {
      logger.error('Get unified purchases error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

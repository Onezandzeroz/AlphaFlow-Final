import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { generatePurchasePDF, PurchaseInvoiceData } from '@/lib/purchase-pdf-generator';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';

// GET /api/transactions/[id]/pdf — Download a manually created purchase
// invoice (or purchase credit note) as a PDF showing all journal entry
// lines (account number, account name, debit, credit, VAT code) plus
// totals. Mirrors /api/invoices/[id]/pdf for the sales side.
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };

      // ── 1) Fetch the transaction (scoped to the active tenant) ──
      const tx = await db.transaction.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!tx) {
        return NextResponse.json(
          { error: 'Transaction not found' },
          { status: 404 }
        );
      }

      // ── 2) Fetch the linked JournalEntry (reference = TX-<id8>) ──
      // Manual purchases get a paired POSTED JournalEntry at creation
      // time with reference `TX-${id.slice(0, 8)}`. Some legacy rows
      // may also use the full id — match both.
      //
      // `cancelled: false` is deliberately NOT filtered: when the JE has
      // been reversed (modpostering) from the financial journal, the
      // ORIGINAL entry is cancelled=true — the PDF must still render the
      // original data (the user can see the receipt of what was cancelled).
      // The reversal entry has reference `REVERSAL-…` so it never matches
      // these exact `TX-` lookups.
      const shortId = tx.id.slice(0, 8);
      const je = await db.journalEntry.findFirst({
        where: {
          ...tenantFilter(ctx),
          status: 'POSTED',
          OR: [
            { reference: `TX-${tx.id}` },
            { reference: `TX-${shortId}` },
          ],
        },
        include: {
          lines: {
            include: {
              account: { select: { number: true, name: true, nameEn: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'asc' },
      });

      // ── 3) Fetch the active company for the header ──
      const company = ctx.activeCompanyId
        ? await db.company.findUnique({ where: { id: ctx.activeCompanyId } })
        : null;

      // ── 4) Build the PurchaseInvoiceData payload ──
      const isCreditNote =
        tx.documentType === 'PURCHASE_CREDIT_NOTE' || Number(tx.amount) < 0;

      // Net amount in DKK — `amount` is the original-currency net,
      // `amountDKK` is the DKK-converted net (equal to `amount` for DKK
      // purchases). Use the absolute value because credit notes store
      // negative amounts; the PDF's "KREDITNOTA" title + green styling
      // already conveys the reversal direction.
      const netDKK = Math.abs(
        Number(tx.amountDKK != null ? tx.amountDKK : tx.amount) || 0
      );
      const vatPct = Number(tx.vatPercent) || 0;
      const vatTotalDKK = Math.round(netDKK * vatPct) / 100;
      const totalDKK = Math.round((netDKK + vatTotalDKK) * 100) / 100;

      // Map journal entry lines (always DKK) into the PDF's line shape.
      // Fall back to a single synthetic line if the JE isn't linked
      // (legacy/cancelled rows) so the PDF still renders something
      // useful instead of an empty table.
      const lines: PurchaseInvoiceData['lines'] = je && je.lines.length > 0
        ? je.lines.map((l) => ({
            accountNumber: l.account?.number ?? '',
            accountName: l.account?.name ?? '',
            debit: Number(l.debit) || 0,
            credit: Number(l.credit) || 0,
            vatCode: l.vatCode ? String(l.vatCode) : null,
            description: l.description ?? null,
          }))
        : [
            {
              accountNumber: '',
              accountName: tx.description,
              debit: isCreditNote ? 0 : totalDKK,
              credit: isCreditNote ? totalDKK : 0,
              vatCode: null,
              description: tx.description,
            },
          ];

      const purchaseData: PurchaseInvoiceData = {
        supplierName: tx.description,
        supplierInvoiceNumber: tx.supplierInvoiceNumber ?? null,
        date: tx.date,
        description: tx.description,
        currency: tx.currency || 'DKK',
        exchangeRate: tx.exchangeRate ? Number(tx.exchangeRate) : null,
        isCreditNote,
        lines,
        subtotal: netDKK,
        vatTotal: vatTotalDKK,
        total: totalDKK,
        companyInfo: {
          companyName: company?.name ?? '',
          address: [company?.address, company?.postalCode, company?.city]
            .filter(Boolean)
            .join(' '),
          cvrNumber: company?.cvrNumber ?? '',
          email: company?.email ?? '',
          phone: company?.phone ?? '',
        },
      };

      // ── 5) Generate the PDF ──
      const pdfBytes = await generatePurchasePDF(purchaseData);

      // Filename: købsfaktura-{refNr}.pdf (or købskreditnota-… for credit notes)
      const refNr = (tx.supplierInvoiceNumber || tx.id).replace(/^#/, '').replace(/[^a-zA-Z0-9\-]/g, '_');
      const filename = isCreditNote
        ? `købskreditnota-${refNr}.pdf`
        : `købsfaktura-${refNr}.pdf`;

      return new NextResponse(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${filename}"`,
          'Content-Length': pdfBytes.length.toString(),
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      });
    } catch (error) {
      logger.error('[PDF] Failed to generate purchase invoice PDF:', error);
      return NextResponse.json(
        { error: 'Failed to generate PDF' },
        { status: 500 }
      );
    }
  }
);

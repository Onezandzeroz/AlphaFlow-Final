import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';

// GET /api/transactions/[id]/preview — Returns purchase invoice data as JSON
// for in-dialog preview (no PDF rendering). Mirrors the data logic from
// /api/transactions/[id]/pdf but returns JSON instead of PDF bytes.
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };

      const tx = await db.transaction.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!tx) {
        return NextResponse.json({ error: 'Transaction not found' }, { status: 404 });
      }

      const isCreditNote = tx.documentType === 'PURCHASE_CREDIT_NOTE' || Number(tx.amount) < 0;

      // Fetch linked JournalEntry with account details (including group for VAT identification).
      // NOTE: `cancelled: false` is deliberately NOT filtered here — when a
      // purchase's journal entry has been reversed (modpostering) from the
      // financial journal, the ORIGINAL entry is marked cancelled=true. The
      // preview must still show the original data (greyed out + "ANNULLERET"
      // overlay in the dialog — see posted-einvoices-list.tsx), which lives
      // on that cancelled entry. The reversal entry has reference
      // `REVERSAL-…` so it never matches these exact `TX-` lookups.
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
              account: { select: { number: true, name: true, group: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
      const jeCancelled = !!je?.cancelled;

      // Fetch company info
      const company = ctx.activeCompanyId
        ? await db.company.findUnique({
            where: { id: ctx.activeCompanyId },
            select: { name: true, cvrNumber: true, address: true, postalCode: true, city: true, phone: true, email: true },
          })
        : null;

      // Calculate totals FROM the journal entry lines — NOT from tx.vatPercent.
      // A purchase can have multiple lines with different VAT rates (e.g. K25 + K12),
      // so the single tx.vatPercent field is unreliable for mixed-rate purchases.
      //
      // Logic:
      //   - VAT lines = lines on accounts with group INPUT_VAT or OUTPUT_VAT
      //   - Subtotal (excl. VAT) = sum of non-VAT, non-bank/creditor debit amounts (expense lines)
      //   - VAT total = sum of VAT line amounts
      //   - Total = subtotal + VAT total
      //   - Bank/creditor line (the payment line) is excluded from subtotal (it's the gross, not an expense)
      const rawLines = je?.lines ?? [];
      const vatGroups = new Set(['INPUT_VAT', 'OUTPUT_VAT']);
      const bankGroups = new Set(['CASH', 'BANK']);

      let subtotal = 0;
      let vatTotal = 0;
      let total = 0;

      for (const l of rawLines) {
        const debit = Number(l.debit) || 0;
        const credit = Number(l.credit) || 0;
        const amount = debit || credit; // whichever is non-zero
        const group = l.account?.group;

        if (group && vatGroups.has(group)) {
          // VAT line
          vatTotal += amount;
        } else if (group && bankGroups.has(group)) {
          // Bank/creditor line — this IS the total (gross), skip for subtotal
          total = amount;
        } else {
          // Expense/revenue line — part of subtotal
          subtotal += amount;
        }
      }

      // If no bank line found (e.g. single-line legacy entries), compute total
      if (total === 0) {
        total = subtotal + vatTotal;
      }

      const lines = rawLines.map((l) => ({
        accountNumber: l.account?.number || '',
        accountName: l.account?.name || '',
        debit: Number(l.debit) || 0,
        credit: Number(l.credit) || 0,
        vatCode: l.vatCode || null,
        description: l.description || null,
      }));

      return NextResponse.json({
        supplierName: tx.description,
        supplierInvoiceNumber: tx.supplierInvoiceNumber,
        date: tx.date,
        description: tx.description,
        currency: tx.currency,
        isCreditNote,
        // Cancellation state from the linked journal entry (set when a
        // modpostering neutralises the purchase). Drives the greyed-out
        // styling + red "ANNULLERET" overlay in the preview dialog.
        cancelled: jeCancelled || !!tx.cancelled,
        cancelReason: je?.cancelReason ?? (tx.cancelled ? tx.cancelReason : null),
        lines,
        subtotal,
        vatTotal,
        total,
        companyName: company?.name || '',
        companyCvr: company?.cvrNumber || '',
      });
    } catch (error) {
      logger.error('Purchase preview error:', error);
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
  }
);

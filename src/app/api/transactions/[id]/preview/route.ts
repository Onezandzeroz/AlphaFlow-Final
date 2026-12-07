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

      // Fetch linked JournalEntry (reference = TX-<id8>)
      const shortId = tx.id.slice(0, 8);
      const je = await db.journalEntry.findFirst({
        where: {
          ...tenantFilter(ctx),
          status: 'POSTED',
          cancelled: false,
          OR: [
            { reference: `TX-${tx.id}` },
            { reference: `TX-${shortId}` },
          ],
        },
        include: {
          lines: {
            include: {
              account: { select: { number: true, name: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });

      // Fetch company info
      const company = ctx.activeCompanyId
        ? await db.company.findUnique({
            where: { id: ctx.activeCompanyId },
            select: { name: true, cvrNumber: true, address: true, postalCode: true, city: true, phone: true, email: true },
          })
        : null;

      const isCreditNote = tx.documentType === 'PURCHASE_CREDIT_NOTE' || Number(tx.amount) < 0;
      const netAmount = Math.abs(Number(tx.amountDKK ?? tx.amount));
      const vatPct = Number(tx.vatPercent) || 0;
      const vatTotal = netAmount * vatPct / 100;
      const total = netAmount + vatTotal;

      const lines = je?.lines?.map((l) => ({
        accountNumber: l.account?.number || '',
        accountName: l.account?.name || '',
        debit: Number(l.debit) || 0,
        credit: Number(l.credit) || 0,
        vatCode: l.vatCode || null,
        description: l.description || null,
      })) ?? [];

      return NextResponse.json({
        supplierName: tx.description,
        supplierInvoiceNumber: tx.supplierInvoiceNumber,
        date: tx.date,
        description: tx.description,
        currency: tx.currency,
        isCreditNote,
        lines,
        subtotal: netAmount,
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

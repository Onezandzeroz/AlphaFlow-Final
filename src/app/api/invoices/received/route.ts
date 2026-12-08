import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tenantFilter, Permission } from '@/lib/rbac';
import { ReceivedInvoiceStatus } from '@prisma/client';
import { logger } from '@/lib/logger';
import { withGuard } from '@/lib/route-guard';

// GET /api/invoices/received — List received e-invoices
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx) => {
    try {
      const { searchParams } = new URL(request.url);
      const status = searchParams.get('status');
      const search = searchParams.get('search');
      const page = parseInt(searchParams.get('page') || '1', 10);
      const limit = Math.min(parseInt(searchParams.get('limit') || '50', 10), 100);
      const skip = (page - 1) * limit;

      // Build where clause
      const where: Record<string, unknown> = { ...tenantFilter(ctx) };

      if (status && Object.values(ReceivedInvoiceStatus).includes(status as ReceivedInvoiceStatus)) {
        where.status = status;
      }

      if (search) {
        where.OR = [
          { supplierName: { contains: search, mode: 'insensitive' as const } },
          { invoiceNumber: { contains: search, mode: 'insensitive' as const } },
          { supplierCvr: { contains: search, mode: 'insensitive' as const } },
        ];
      }

      // Count and fetch in parallel
      const [count, invoices] = await Promise.all([
        db.receivedInvoice.count({ where }),
        db.receivedInvoice.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
      ]);

      // ── Journal-cancellation enrichment ──────────────────────────────
      // When an e-invoice's linked JournalEntry has been reversed
      // (modpostering) from the financial journal, the ReceivedInvoice row
      // itself stays POSTED/SETTLED — the only signal is the JE's
      // cancelled=true flag. Flag it here so the unified purchase list can
      // grey the row out exactly like the journal does.
      const linkedJeIds = invoices
        .map((inv) => inv.journalEntryId)
        .filter((v): v is string => !!v);
      const jeCancelledMap = new Map<string, { cancelled: boolean; cancelReason: string | null }>();
      if (linkedJeIds.length > 0) {
        const linkedJEs = await db.journalEntry.findMany({
          where: { id: { in: linkedJeIds }, ...tenantFilter(ctx) },
          select: { id: true, cancelled: true, cancelReason: true },
        });
        for (const je of linkedJEs) {
          jeCancelledMap.set(je.id, { cancelled: je.cancelled, cancelReason: je.cancelReason });
        }
      }
      const invoicesWithJeState = invoices.map((inv) => {
        const jeState = inv.journalEntryId ? jeCancelledMap.get(inv.journalEntryId) : undefined;
        return {
          ...inv,
          journalCancelled: jeState?.cancelled ?? false,
          journalCancelReason: jeState?.cancelReason ?? null,
        };
      });

      return NextResponse.json({
        receivedInvoices: invoicesWithJeState,
        pagination: {
          page,
          limit,
          total: count,
          totalPages: Math.ceil(count / limit),
        },
      });
    } catch (error) {
      logger.error('List received invoices error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

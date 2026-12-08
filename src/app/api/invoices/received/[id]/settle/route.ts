import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { auditUpdate } from '@/lib/audit';
import { tenantFilter, Permission } from '@/lib/rbac';
import { logger } from '@/lib/logger';
import { withGuard } from '@/lib/route-guard';
import { notifyDataChange, notifyDataChanges } from '@/lib/notify-data-change';

// ─── PUT /api/invoices/received/[id]/settle ─────────────────────
//
// Manually toggle a posted ReceivedInvoice between SETTLED ("Betalt") and
// POSTED ("Ubetalt"). Sales invoices already have a manual mark-as-paid
// dialog; this is the equivalent for purchase e-invoices — e.g. when the
// user knows the supplier was paid in cash / via a non-bank channel that
// won't surface in bank reconciliation.
//
// Body: { settled: boolean, date?: string (ISO) }
//   settled=true  → status='SETTLED', settledAt=date||now, settledBy=ctx.id
//   settled=false → status='POSTED', settledAt=null, settledBy=null,
//                   settledByBankStatementLineId=null (clears bank recon link)
//
// Only POSTED ↔ SETTLED transitions are allowed. Invoices in RECEIVED /
// APPROVED / REJECTED must go through the normal approve→post flow first.

export const PUT = withGuard(
  {
    auth: true,
    requireCompany: true,
    blockOversight: true,
    blockDemo: true,
    requireTokenPay: true,
    permissions: [Permission.DATA_EDIT],
  },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };
      const companyId = ctx.activeCompanyId!;
      const body = await request.json().catch(() => ({}));
      const { settled, date } = body as { settled?: boolean; date?: string };

      if (typeof settled !== 'boolean') {
        return NextResponse.json(
          { error: 'Missing or invalid "settled" (boolean) in body.' },
          { status: 400 }
        );
      }

      const existing = await db.receivedInvoice.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!existing) {
        return NextResponse.json(
          { error: 'Received invoice not found' },
          { status: 404 }
        );
      }

      // Only allow toggling on already-posted invoices.
      if (existing.status !== 'POSTED' && existing.status !== 'SETTLED') {
        return NextResponse.json(
          {
            error: `Cannot settle invoice with status "${existing.status}". Only POSTED or SETTLED invoices can be toggled.`,
          },
          { status: 400 }
        );
      }

      // No-op: status already matches the desired state.
      if (settled && existing.status === 'SETTLED') {
        return NextResponse.json({ receivedInvoice: existing });
      }
      if (!settled && existing.status === 'POSTED') {
        return NextResponse.json({ receivedInvoice: existing });
      }

      // Parse the optional settlement date (ISO string). Default to now.
      // Invalid strings fall back to now (don't 400 — the toggle is the
      // primary intent, the date is a refinement).
      const settledAt = settled
        ? (() => {
            const parsed = date ? new Date(date) : null;
            return parsed && !isNaN(parsed.getTime()) ? parsed : new Date();
          })()
        : null;

      const updated = await db.receivedInvoice.update({
        where: { id },
        data: settled
          ? {
              status: 'SETTLED',
              settledAt,
              settledBy: ctx.id,
              // Manual settlement — no bank statement line link.
              settledByBankStatementLineId: null,
            }
          : {
              status: 'POSTED',
              settledAt: null,
              settledBy: null,
              // Clearing the bank recon link on un-settle keeps the
              // ReceivedInvoice's settlement state authoritative — the
              // bank reconciliation match (if any) was the source of the
              // SETTLED state and is no longer valid.
              settledByBankStatementLineId: null,
            },
      });

      await auditUpdate(
        ctx.id,
        'ReceivedInvoice' as never,
        id,
        {
          status: existing.status,
          settledAt: existing.settledAt,
          settledBy: existing.settledBy,
          settledByBankStatementLineId: existing.settledByBankStatementLineId,
        },
        {
          status: updated.status,
          settledAt: updated.settledAt,
          settledBy: updated.settledBy,
          settledByBankStatementLineId: updated.settledByBankStatementLineId,
        },
        { action: settled ? 'manual-settle' : 'manual-unsettle' },
        companyId
      );

      // Bump the scopes that display settlement state: the purchase list,
      // the dashboard (Unpaid/Paid stat cards), the transactions UNION
      // (which surfaces settled e-invoices), and cash-flow / reports which
      // net settled payables.
      notifyDataChanges([
        { scope: 'received-invoices', companyId, action: 'update' },
        { scope: 'transactions', companyId, action: 'update' },
        { scope: 'dashboard', companyId, action: 'update' },
        { scope: 'cash-flow', companyId, action: 'update' },
        { scope: 'reports', companyId, action: 'update' },
      ]).catch(() => {});

      // Fire-and-forget single-scope bump (mirrors the pattern in the
      // received [id] route for non-critical side effects).
      notifyDataChange({ scope: 'received-invoices', companyId, action: 'update' }).catch(() => {});

      return NextResponse.json({ receivedInvoice: updated });
    } catch (error) {
      logger.error('Settle received invoice error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

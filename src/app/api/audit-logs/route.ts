import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { companyScope, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { Prisma } from '@prisma/client';

// GET - List audit logs with pagination, filtering, and search
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx) => {
    try {
      const { searchParams } = new URL(request.url);

      const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '20', 10)));
      const action = searchParams.get('action') || undefined;
      const entityType = searchParams.get('entityType') || undefined;
      const search = searchParams.get('search')?.trim() || undefined;
      const voucherNumber = searchParams.get('voucherNumber')?.trim() || undefined;

      // Build where clause — use companyScope (NOT tenantFilter) because
      // AuditLog doesn't have an isDemo field.
      const where: Prisma.AuditLogWhereInput = { ...companyScope(ctx) };
      if (action) {
        where.action = action;
      }
      if (entityType) {
        where.entityType = entityType;
      }

      // ── Voucher number search (R3 fix) ──
      // Search inside the changes JSON for a matching voucherNumber.
      // This lets auditors find the audit record for a specific bilag.
      if (voucherNumber) {
        where.changes = {
          path: ['voucherNumber', 'new'],
          string_contains: voucherNumber,
        };
      }

      // ── General text search (R3 fix) ──
      // Searches in the changes JSON for any text match (description,
      // reference, voucherNumber, etc.). Uses Prisma's JSON path search.
      if (search && !voucherNumber) {
        where.OR = [
          { changes: { path: ['voucherNumber', 'new'], string_contains: search } },
          { changes: { path: ['description', 'new'], string_contains: search } },
          { changes: { path: ['reference', 'new'], string_contains: search } },
          { changes: { path: ['name', 'new'], string_contains: search } },
          { changes: { path: ['invoiceNumber', 'new'], string_contains: search } },
          { user: { email: { contains: search, mode: 'insensitive' } } },
          { user: { displayName: { contains: search, mode: 'insensitive' } } },
          { user: { initials: { contains: search, mode: 'insensitive' } } },
          { company: { name: { contains: search, mode: 'insensitive' } } },
        ];
      }

      // Fetch logs and total count in parallel
      // Include user + company relations so the UI can show human-readable
      // names instead of raw cuid IDs (R5 fix — "initialer eller lignende").
      // The snapshot fields (userSnapshotInitials, userSnapshotDisplayName)
      // preserve the user's identity AT THE TIME of the action — preferred
      // over the live user relation for historical accuracy (R3 traceability).
      const [logs, total] = await Promise.all([
        db.auditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
          include: {
            user: {
              select: {
                id: true,
                email: true,
                initials: true,
                displayName: true,
                businessName: true,
              },
            },
            company: {
              select: {
                id: true,
                name: true,
                cvrNumber: true,
              },
            },
          },
        }),
        db.auditLog.count({ where }),
      ]);

      return NextResponse.json({ logs, total, page, limit });
    } catch (error) {
      logger.error('List audit logs error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

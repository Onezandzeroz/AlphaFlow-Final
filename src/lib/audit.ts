/**
 * Immutable Audit Trail System
 *
 * Required by Danish Bookkeeping Law §10-12:
 * All changes to accounting data must be logged immutably.
 * Entries can never be deleted or modified.
 *
 * IMMUTABILITY IS ENFORCED AT THREE LEVELS:
 *
 * 1. Application level: This module exports only CREATE functions.
 *    No update or delete functions are exposed.
 *    The API route (audit-logs/route.ts) exposes only GET endpoints.
 *
 * 2. Database level: PostgreSQL triggers (prisma/audit-immutability.sql)
 *    prevent UPDATE and DELETE on the "AuditLog" table entirely.
 *    Even a database administrator or compromised connection cannot
 *    modify or delete audit entries.
 *    Deployment: bun run scripts/apply-audit-immutability.ts
 *
 * 3. Account deactivation: Instead of hard-deleting users (which would
 *    cascade-delete audit logs), account deletion deactivates the user
 *    (sets deactivatedAt timestamp). All data and audit logs are preserved.
 *    Login is blocked for deactivated accounts (login/route.ts + session.ts).
 *    This prevents audit trail destruction via cascade deletion.
 *    See: src/app/api/auth/delete-account/route.ts
 *
 * Additionally, foreign keys use onDelete: Restrict, preventing deletion
 * of Users or Companies that have AuditLog entries (Bogføringsloven §12
 * 5-year retention obligation takes precedence over GDPR Art. 17 deletion
 * requests per GDPR Art. 17(3)(c)).
 *
 * Every CREATE, UPDATE, CANCEL, DELETE_ATTEMPT, LOGIN, LOGOUT action
 * is recorded with full before/after values.
 */

import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'CANCEL'
  | 'DELETE_ATTEMPT'
  | 'LOGIN'
  | 'LOGIN_FAILED'
  | 'LOGOUT'
  | 'REGISTER'
  | 'BACKUP_CREATE'
  | 'BACKUP_RESTORE'
  | 'BACKUP_DELETE'
  | 'SESSION_INVALIDATE'
  | 'DATA_RESET'
  | 'OVERSIGHT'
  | 'TWO_FACTOR_SETUP_STARTED'
  | 'TWO_FACTOR_ACTIVATED'
  | 'TWO_FACTOR_DISABLED'
  | 'TWO_FACTOR_BACKUP_CODES_REGENERATED'
  | 'TWO_FACTOR_TENANT_TOGGLE'
  | 'LOGIN_2FA_VERIFIED'
  | 'ACCOUNT_DEACTIVATED'
  | 'USER_HARD_DELETED';

export type EntityType =
  | 'User'
  | 'Transaction'
  | 'Invoice'
  | 'Company'
  | 'CompanyInfo'
  | 'Session'
  | 'Backup'
  | 'Account'
  | 'JournalEntry'
  | 'Contact'
  | 'FiscalPeriod'
  | 'BankStatement'
  | 'BankConnection'
  | 'Document'
  | 'RecurringEntry'
  | 'Budget'
  | 'YearEndClosing'
  | 'Invitation'
  | 'UserCompany'
  | 'System'
  | 'EInvoiceSending'
  | 'ReceivedInvoice'
  | 'VATSubmission'
  | 'Project'
  | 'Payment'
  | 'CustomVatCode';

interface AuditOptions {
  action: AuditAction;
  entityType: EntityType;
  entityId: string;
  /**
   * The user who triggered the action. Pass `null` for system-initiated
   * events (e.g. Sproom inbound webhook delivering an e-invoice with no
   * authenticated user in context). The AuditLog.userId column is nullable.
   */
  userId: string | null;
  companyId?: string | null;
  performedByUserId?: string | null;
  /** JSON object of changed fields: { field: { old, new } } */
  changes?: Record<string, { old: unknown; new: unknown }>;
  /** Additional metadata: IP, userAgent, etc. */
  metadata?: Record<string, unknown>;
}

/**
 * Log an audit event. This is the core function — all API routes
 * should call this for any data mutation.
 *
 * CRITICAL events (e.g. DELETE_ATTEMPT on JournalEntry/Transaction)
 * trigger an IMMEDIATE email to ALERT_EMAIL_RECIPIENT — they do NOT
 * wait for the daily 06:00 log-monitor scan. This ensures the SuperDev
 * is notified right away when someone attempts to circumvent
 * immutability (Bogføringsloven §10-12).
 */
export async function auditLog(opts: AuditOptions): Promise<void> {
  try {
    // ── User identity snapshot (R5+R3 traceability fix) ──
    // Snapshot the user's current initials + displayName AT THE TIME of the
    // action. This ensures the audit log always shows who performed the
    // action as they were known at that moment — even if they later change
    // their name. The `userId` foreign key still provides a permanent link,
    // but the snapshot fields preserve the historical identity for
    // Bogføringsloven §10-12 compliance.
    let userSnapshotInitials: string | null = null;
    let userSnapshotDisplayName: string | null = null;
    if (opts.userId) {
      const snapshotUser = await db.user.findUnique({
        where: { id: opts.userId },
        select: { initials: true, displayName: true, email: true, businessName: true },
      });
      if (snapshotUser) {
        userSnapshotInitials = snapshotUser.initials
          ?? (snapshotUser.email ? snapshotUser.email.split('@')[0] : null);
        userSnapshotDisplayName = snapshotUser.displayName
          ?? snapshotUser.businessName
          ?? snapshotUser.email
          ?? null;
      }
    }

    await db.auditLog.create({
      data: {
        userId: opts.userId,
        companyId: opts.companyId ?? null,
        performedByUserId: opts.performedByUserId ?? opts.userId,
        action: opts.action,
        entityType: opts.entityType,
        entityId: opts.entityId,
        changes: (opts.changes ?? null) as Prisma.InputJsonValue,
        metadata: (opts.metadata ?? null) as Prisma.InputJsonValue,
        userSnapshotInitials,
        userSnapshotDisplayName,
      },
    });

    // ── Immediate critical-incident notification ────────────────
    //
    // Check if this event is critical-severity. If so, send an
    // immediate email to the SuperDev — don't wait for the daily scan.
    // This is fire-and-forget (non-blocking) so the API response isn't
    // delayed by the email send. Rate-limited per category (5 min cooldown)
    // to prevent flooding during an attack.
    //
    // Dynamic import avoids a circular dependency: log-monitor.ts
    // imports from audit.ts indirectly via the scan function, so we
    // can't statically import it here.
    try {
      const { getCriticalEventSeverity, notifyCriticalEventImmediately } = await import('@/lib/log-monitor');
      const severity = getCriticalEventSeverity(opts.action, opts.entityType);
      if (severity === 'critical') {
        // Fire-and-forget — don't block the audit log write
        notifyCriticalEventImmediately({
          action: opts.action,
          entityType: opts.entityType,
          entityId: opts.entityId,
          userId: opts.userId,
          companyId: opts.companyId,
          metadata: opts.metadata as Record<string, unknown> | undefined,
        }).catch((err) => {
          logger.error('[AUDIT] Failed to send immediate critical alert:', err);
        });
      }
    } catch (importErr) {
      // Non-fatal — if log-monitor can't be imported (e.g. during
      // build/edge runtime), skip the immediate notification. The
      // daily scan will still catch it at 06:00.
      logger.debug('[AUDIT] Could not load log-monitor for immediate notification:', importErr);
    }
  } catch (error) {
    // Audit logging should never crash the application
    logger.error('[AUDIT] Failed to write audit log:', error);
  }
}

/**
 * Convenience: log a creation event
 */
export async function auditCreate(
  userId: string | null,
  entityType: EntityType,
  entityId: string,
  newData?: Record<string, unknown>,
  meta?: Record<string, unknown>,
  companyId?: string | null
): Promise<void> {
  const changes: Record<string, { old: unknown; new: unknown }> = {};
  if (newData) {
    for (const [key, value] of Object.entries(newData)) {
      changes[key] = { old: null, new: value };
    }
  }
  return auditLog({ action: 'CREATE', entityType, entityId, userId, companyId, changes, metadata: meta });
}

/**
 * Convenience: log an update event with old and new values
 */
export async function auditUpdate(
  userId: string,
  entityType: EntityType,
  entityId: string,
  oldData: Record<string, unknown>,
  newData: Record<string, unknown>,
  meta?: Record<string, unknown>,
  companyId?: string | null
): Promise<void> {
  const changes: Record<string, { old: unknown; new: unknown }> = {};
  for (const key of Object.keys(newData)) {
    if (newData[key] !== oldData[key]) {
      changes[key] = { old: oldData[key], new: newData[key] };
    }
  }
  if (Object.keys(changes).length > 0) {
    return auditLog({ action: 'UPDATE', entityType, entityId, userId, companyId, changes, metadata: meta });
  }
}

/**
 * Convenience: log a cancellation (soft-delete) event
 */
export async function auditCancel(
  userId: string,
  entityType: EntityType,
  entityId: string,
  reason?: string,
  meta?: Record<string, unknown>,
  companyId?: string | null
): Promise<void> {
  return auditLog({
    action: 'CANCEL',
    entityType,
    entityId,
    userId,
    companyId,
    metadata: { reason, ...meta },
  });
}

/**
 * Convenience: log a delete attempt (for audit compliance — actual data is preserved)
 */
export async function auditDeleteAttempt(
  userId: string,
  entityType: EntityType,
  entityId: string,
  meta?: Record<string, unknown>,
  companyId?: string | null
): Promise<void> {
  return auditLog({ action: 'DELETE_ATTEMPT', entityType, entityId, userId, companyId, metadata: meta });
}

/**
 * Convenience: log authentication events
 */
export async function auditAuth(
  userId: string,
  action: 'LOGIN' | 'LOGIN_FAILED' | 'LOGOUT' | 'REGISTER',
  meta?: Record<string, unknown>,
  companyId?: string | null
): Promise<void> {
  return auditLog({
    action,
    entityType: 'User',
    entityId: userId,
    userId,
    companyId,
    metadata: meta,
  });
}

/**
 * Build metadata object from a Request
 */
export function requestMetadata(request: Request): Record<string, unknown> {
  return {
    ip: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-real-ip')
      || null,
    userAgent: request.headers.get('user-agent') || null,
    timestamp: new Date().toISOString(),
  };
}

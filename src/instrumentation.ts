/**
 * Instrumentation Hook — Base Entry Point (Next.js 16)
 *
 * WHY THIS FILE EXISTS:
 * Next.js 16.1's file detection regex is `^instrumentation\.(ts|tsx|js|jsx)$`.
 * This file is the canonical entry point that Next.js reliably loads at boot
 * in ALL runtimes. We guard the Node-only startup code with a runtime check
 * so it doesn't crash the Edge runtime.
 *
 * HISTORY: A previous `instrumentation.node.ts` file existed in this project,
 * based on the assumption that Next.js 16 supports a runtime-specific
 * `.node.ts` variant. It does NOT — the regex above does not match
 * `instrumentation.node.ts`, so that file was never loaded. This caused the
 * backup scheduler to not start at boot, missing backup windows until a user
 * manually visited the backup page (which triggered a lazy-start fallback).
 * The dead file has been removed; this is the sole instrumentation entry point.
 *
 * Background services started here (Node runtime only):
 *  - Backup scheduler    (Danish Bookkeeping Act / Bogføringsloven §15)
 *  - Recurring scheduler (automatic recurring purchase/invoice execution)
 *  - Billing scheduler   (subscription-lifecycle reminder emails — FASE 6)
 *  - Log monitor scheduler (daily AuditLog security scan, 06:00 Europe/Copenhagen
 *    — required by Erhvervsstyrelsen compliance review, Krav 18, row 18)
 *  - Sproom inbox puller (safety-net poller for the e-invoice DocumentReceived
 *    webhook — every 5 min, fires real-time toasts for new received documents)
 *  - Immutability guard (verifies + self-heals the PostgreSQL triggers that
 *    enforce Bogføringsloven §10-12 — runs FIRST, before any other service,
 *    so posted JournalEntry/Transaction/AuditLog rows are protected from the
 *    very first request. See src/lib/immutability-guard.ts)
 *
 * All are idempotent — guarded by internal `_schedulerStarted` flags — so
 * duplicate calls are safe.
 *
 * All can be disabled via env vars:
 *   - DISABLE_BACKUP_SCHEDULER=true
 *   - DISABLE_RECURRING_SCHEDULER=true
 *   - DISABLE_BILLING_SCHEDULER=true
 *   - DISABLE_LOG_MONITOR_SCHEDULER=true
 *   - DISABLE_SPROOM_INBOX_SCHEDULER=true
 *   - DISABLE_IMMUTABILITY_GUARD=true            (skip trigger verification)
 *   - DISABLE_IMMUTABILITY_AUTO_APPLY=true       (verify only, don't self-heal)
 *
 * NOTE ON IMPORTS: ALL imports here are dynamic (inside register/unregister),
 * including `logger`. This is intentional — a static top-level import of
 * `logger` pulls `process.stderr` into the Edge instrumentation bundle,
 * triggering "Node.js API not supported in Edge Runtime" build warnings.
 * Dynamic imports after the NEXT_RUNTIME guard keep the Edge bundle clean.
 */

export async function register(): Promise<void> {
  // Only start background services in the Node.js runtime.
  // The Edge runtime cannot use node-cron, fs, prisma, etc.
  //
  // STRUCTURE NOTE (Edge-bundle safety): the Node-only graph is imported
  // INSIDE the NEXT_RUNTIME==='nodejs' branch (not after an early return).
  // NEXT_RUNTIME is statically replaced at compile time, so bundlers can
  // dead-code-eliminate the ENTIRE branch for the Edge bundle — otherwise
  // the Edge variant compiles the pg/archiver graph and fails on node
  // builtins (fs/path/stream).
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Operator override: ALPHAFLOW_SKIP_INSTRUMENTATION=1 skipper ALLE
    // baggrundsservices (samme mønster som DISABLE_*-variablerne nedenfor,
    // men til én samlet kontakt). Bruges i begrænsede sandboxes/dev-miljøer
    // hvor scheduler-grafen (pg/archiver/node-cron) ikke kan bundles eller
    // databasen ikke er tilgængelig — appen serverer stadig requests normalt.
    if (process.env.ALPHAFLOW_SKIP_INSTRUMENTATION === '1') {
      console.log('[INSTRUMENTATION] ALPHAFLOW_SKIP_INSTRUMENTATION=1 — skipping background services');
      return;
    }

    try {
      // Dynamic imports — including logger — so Node-only modules are NOT
      // statically pulled into the Edge instrumentation bundle.
      const { logger } = await import('@/lib/logger');

    // ─── Immutability Guard (runs FIRST) ─────────────────────────────
    // Verifies the PostgreSQL triggers enforcing Bogføringsloven §10-12 are
    // present, and self-heals (re-applies the SQL) if any are missing. This
    // guarantees posted JournalEntry/Transaction/AuditLog rows are protected
    // from the very first request, even if the deploy skipped `bun run
    // db:deploy`. Never blocks startup — errors are logged CRITICAL.
    // See src/lib/immutability-guard.ts for full behavior + env overrides.
    try {
      const { verifyAndApplyImmutability } = await import('@/lib/immutability-guard');
      await verifyAndApplyImmutability(process.env.DATABASE_URL);
    } catch (error) {
      // Never let the guard crash boot — log and continue. The app still
      // serves requests; the CRITICAL log line is the operator signal.
      logger.error('[INSTRUMENTATION] Immutability guard threw (non-blocking):', error);
    }

    const { startBackupScheduler } = await import('@/lib/backup-scheduler');
    const { startRecurringScheduler } = await import('@/lib/recurring-scheduler');
    // FASE 6 — billing scheduler for subscription-lifecycle reminder emails
    // (pre-renewal reminders, expiry marking). Required by the bank's
    // payment-gateway compliance review.
    const { startBillingScheduler } = await import('@/lib/billing-scheduler');
    // FIX-5 — log-monitor scheduler (daily AuditLog security scan at 06:00
    // Europe/Copenhagen). Required by Erhvervsstyrelsen compliance review,
    // Krav 18, row 18 ("Er der advarsler vedr. logs").
    const { startLogMonitorScheduler } = await import('@/lib/log-monitor-scheduler');
    // Safety-net puller for the Sproom e-invoice inbox (DocumentReceived
    // webhook fallback). Polls each tenant's inbox every 5 min for documents
    // the webhook may have missed, and fires a real-time einvoice-event toast
    // for new ones — mirroring the webhook path.
    const { startSproomInboxScheduler } = await import('@/lib/sproom-inbox-scheduler');
    // Safety-net poller for OUTBOUND DocumentStatusChanged events (GAP I-4 fix).
    // Polls each non-terminal sending's state-history every 10 min via
    // getDocumentState() — catches missed webhooks so a sending doesn't stay
    // "DELIVERED" forever when the recipient has actually rejected it.
    // Also auto-retries FAILED sendings whose nextRetryAt has elapsed.
    const { startSproomOutboxScheduler } = await import('@/lib/sproom-outbox-scheduler');

    logger.info('[INSTRUMENTATION] Node.js runtime — initializing background services');
    startBackupScheduler();
    startRecurringScheduler();
    startBillingScheduler();
    startLogMonitorScheduler();
    startSproomInboxScheduler();
    startSproomOutboxScheduler();
    logger.info('[INSTRUMENTATION] Background services initialized successfully');
    } catch (error) {
      // Never let instrumentation failure crash the server boot. Background
      // services are important but not critical to serving requests — the
      // app should still start and respond to users.
      console.error('[INSTRUMENTATION] Failed to initialize background services:', error);
    }
  }
}

export async function unregister(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { logger } = await import('@/lib/logger');
      const { stopBackupScheduler } = await import('@/lib/backup-scheduler');
      const { stopRecurringScheduler } = await import('@/lib/recurring-scheduler');
      const { stopBillingScheduler } = await import('@/lib/billing-scheduler');
      const { stopLogMonitorScheduler } = await import('@/lib/log-monitor-scheduler');
      const { stopSproomInboxScheduler } = await import('@/lib/sproom-inbox-scheduler');
      const { stopSproomOutboxScheduler } = await import('@/lib/sproom-outbox-scheduler');

      logger.info('[INSTRUMENTATION] Server shutting down — stopping background services');
      stopBackupScheduler();
      stopRecurringScheduler();
      stopBillingScheduler();
      stopLogMonitorScheduler();
      stopSproomInboxScheduler();
      stopSproomOutboxScheduler();
    } catch (error) {
      // Best-effort cleanup — never let unregister throw during shutdown.
      console.error('[INSTRUMENTATION] Error during unregister:', error);
    }
  }
}

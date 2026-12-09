/**
 * GET /api/cvr/lookup?cvr=XXXXXXXX
 *
 * Verifies that a Danish CVR number exists in the official CVR register
 * (Erhvervsstyrelsen / VIRK) and returns company metadata for auto-fill.
 *
 * Requires authentication + an active company (follows the same guard
 * pattern as /api/sproom/participants). Rate-limited to 20 lookups
 * per minute per IP to protect the CVR API quota.
 *
 * Response (200):
 *   { exists: boolean, cvrNumber: string, name?: string, status?: string,
 *     address?: string, postalCode?: string, city?: string, country?: string,
 *     simulated?: boolean }
 *
 * Response (400): { error: 'Invalid CVR number (8 digits required)' }
 * Response (429): { error: 'Too many CVR lookup requests...', retryAfter }
 * Response (500): { error: 'CVR lookup failed' }
 * Response (503): { error: 'CVR lookup service is in simulation mode...' }
 */

import { NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limit';
import { cvrClient } from '@/lib/cvr-client';
import { logger } from '@/lib/logger';
import { Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { db } from '@/lib/db';
import { maybeNotifyNemHandelAfterCompanySave } from '@/lib/nemhandel-notification';

// GET /api/cvr/lookup — Verify a CVR number against the CVR register
export const GET = withGuard(
  {
    auth: true,
    requireCompany: true,
    permissions: [Permission.DATA_READ],
  },
  async (request, ctx) => {
    try {
      // Rate limit: 20 lookups per minute per IP (matches Sproom participants route)
      const clientIp = getClientIp(request);
      const rl = rateLimit(`cvr-lookup:${clientIp}`, {
        maxRequests: 20,
        windowMs: 60 * 1000,
        message: 'Too many CVR lookup requests. Please try again later.',
      });
      if (!rl.allowed) {
        return NextResponse.json(
          { error: 'Too many CVR lookup requests. Please try again later.', retryAfter: rl.resetAt },
          {
            status: 429,
            headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
          }
        );
      }

      // Parse + validate CVR
      const url = new URL(request.url);
      const cvrParam = url.searchParams.get('cvr') ?? '';
      const cvrDigits = cvrParam.toUpperCase().replace(/^DK/, '').replace(/\D/g, '');
      if (cvrDigits.length !== 8) {
        return NextResponse.json(
          { error: 'Invalid CVR number (8 digits required)' },
          { status: 400 }
        );
      }

      // Scope: 'company' (default) = verifying the TENANT'S OWN CVR from
      // Virksomhedsoplysninger → persist cvrNumber + cvrVerifiedAt on the
      // active Company row (required for NemHandel/Peppol/Sproom onboarding
      // + cross-tenant CVR uniqueness gate).
      // 'contact' = verifying a CUSTOMER/SUPPLIER'S CVR from the contact
      // form → ONLY check the register + return info for auto-fill. The
      // tenant's Company row is NEVER touched (a contact's CVR must never
      // overwrite the tenant's own CVR — that was a real bug before this
      // scope flag was added).
      const scope = url.searchParams.get('scope') === 'contact' ? 'contact' : 'company';
      const isTenantScope = scope === 'company';

      const result = await cvrClient.lookup(cvrDigits);

      logger.info('[CVR_LOOKUP] CVR lookup', {
        companyId: ctx.activeCompanyId,
        userId: ctx.id,
        cvr: cvrDigits,
        exists: result.exists,
        simulated: result.simulated ?? false,
        scope,
      });

      // ─── Cross-tenant CVR uniqueness gate ────────────────────────
      //
      // A CVR number identifies a single legal entity. Two tenants must
      // NEVER be able to verify the same CVR — otherwise both could send
      // e-invoices under the same Peppol identifier (0184:<CVR>), which
      // is illegal and would cause Sproom "Peppol identifier already
      // exists" errors at best, and duplicate-delivery confusion at worst.
      //
      // The uniqueness gate + the cvrVerifiedAt stamp apply ONLY when the
      // tenant is verifying THEIR OWN CVR (scope=company). A contact's CVR
      // (scope=contact) is just a lookup — it must not trigger the gate or
      // stamp the tenant's Company row.
      if (result.exists && isTenantScope && ctx.activeCompanyId) {
        const claimant = await db.company.findFirst({
          where: {
            cvrNumber: cvrDigits,
            cvrVerifiedAt: { not: null },
            id: { not: ctx.activeCompanyId },
          },
          select: { id: true, name: true },
        });

        if (claimant) {
          logger.warn('[CVR_LOOKUP] CVR already verified by another tenant', {
            cvr: cvrDigits,
            attemptCompanyId: ctx.activeCompanyId,
            claimantCompanyId: claimant.id,
            claimantName: claimant.name,
            userId: ctx.id,
          });
          return NextResponse.json(
            {
              exists: false,
              cvrNumber: cvrDigits,
              error: 'Dette CVR-nummer er allerede verificeret af en anden virksomhed på AlphaFlow.',
              code: 'CVR_ALREADY_CLAIMED',
            },
            { status: 409 }
          );
        }

        // Persist verification timestamp on the company when the CVR exists
        try {
          await db.$executeRaw`UPDATE "Company" SET "cvrVerifiedAt" = NOW(), "cvrNumber" = ${cvrDigits} WHERE id = ${ctx.activeCompanyId}`;
        } catch (dbErr) {
          logger.warn('[CVR_LOOKUP] Could not persist cvrVerifiedAt', dbErr);
        }

        // ── Complementary NemHandel notice trigger ──
        // The primary trigger is in PUT /api/company (fires on save with a
        // verified CVR). This complementary trigger covers the reverse
        // ordering: a tenant who SAVED their company info first (CVR field
        // present but not yet verified) and THEN verifies the CVR via this
        // lookup. NemHandel/OIOUBL is offered to ALL tenants regardless of
        // plan — no plan-tier gate. The helper dedupes via
        // Company.nemhandelNoticeSentAt, so it fires exactly once regardless
        // of which path completes the conditions last. Fire-and-forget.
        try {
          const freshCompany = await db.company.findUnique({
            where: { id: ctx.activeCompanyId },
            select: {
              id: true, email: true, name: true,
              cvrVerifiedAt: true, nemhandelNoticeSentAt: true,
              address: true, postalCode: true, city: true, country: true,
              phone: true, cvrNumber: true, bankAccount: true, bankRegistration: true,
            },
          });
          if (freshCompany) {
            maybeNotifyNemHandelAfterCompanySave(freshCompany, ctx.id).catch((err) => {
              logger.warn('[CVR_LOOKUP] maybeNotifyNemHandelAfterCompanySave failed:', err);
            });
          }
        } catch (triggerErr) {
          logger.warn('[CVR_LOOKUP] NemHandel notice trigger error:', triggerErr);
        }
      }

      return NextResponse.json(result);
    } catch (error) {
      logger.error('[CVR_LOOKUP] Lookup failed:', error);
      const message = error instanceof Error ? error.message : 'CVR lookup failed';

      // Distinguish auth/config errors (503 — service unavailable) from
      // transient/network errors (502 — bad gateway upstream).
      const isConfigError =
        message.includes('authentication failed') || message.includes('credentials');
      const status = isConfigError ? 503 : 502;
      return NextResponse.json({ error: message }, { status });
    }
  }
);

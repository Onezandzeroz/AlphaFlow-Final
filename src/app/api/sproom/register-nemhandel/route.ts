import { NextResponse } from 'next/server';
import { sproomClient } from '@/lib/sproom-client';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { auditCreate, requestMetadata } from '@/lib/audit';
import { Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';

/**
 * POST /api/sproom/register-nemhandel
 *
 * Registers the tenant's Sproom child company in the NemHandel network
 * (OIOUBL 2.1 profiles) and PERSISTS the result on
 * Company.sproomNemHandelRegistered = true.
 *
 * This is the standalone NemHandel network registration for an EXISTING
 * child company. The create-child-company route already attempts this
 * registration, but it is non-fatal there — if it failed (network glitch,
 * Sproom not yet ready, etc.), this route lets the user retry it without
 * recreating the child company.
 *
 * Preconditions:
 *   - A Sproom child company must already exist (Company.sproomChildCompanyId)
 *   - Company.cvrNumber must be set
 *   - Sproom must be configured (SPROOM_API_TOKEN in .env)
 *
 * Idempotent: if sproomNemHandelRegistered is already true, returns
 * success without re-calling the Sproom API.
 */
export const POST = withGuard(
  {
    auth: true,
    requireCompany: true,
    blockOversight: true,
    blockDemo: true,
    requireTokenPay: true,
    permissions: [Permission.DATA_EDIT],
  },
  async (request, ctx) => {
    try {
      // ── 1. Fetch + validate company ──────────────────────────────
      // R9: select all 4 e-invoicing endpoint identifiers so we can
      // register each one the tenant has set (CVR + GLN + SE + P-nummer).
      const company = await db.company.findUnique({
        where: { id: ctx.activeCompanyId! },
        select: {
          id: true,
          cvrNumber: true,
          einvoiceGLN: true,
          einvoiceSE: true,
          einvoicePNumber: true,
          sproomChildCompanyId: true,
          sproomNemHandelRegistered: true,
        },
      });

      if (!company) {
        return NextResponse.json({ error: 'Company not found' }, { status: 404 });
      }

      if (!company.sproomChildCompanyId) {
        return NextResponse.json(
          {
            error: 'Ingen Sproom child company fundet. Opret en child company først.',
            code: 'NO_CHILD_COMPANY',
          },
          { status: 400 }
        );
      }

      if (!company.cvrNumber) {
        return NextResponse.json(
          {
            error: 'CVR-nummer mangler. Sæt og verificér dit CVR først.',
            code: 'NO_CVR',
          },
          { status: 400 }
        );
      }

      if (!sproomClient.isConfigured) {
        return NextResponse.json(
          {
            error: 'Sproom er ikke konfigureret på platformen. Sæt SPROOM_API_TOKEN i .env.',
            code: 'PLATFORM_NOT_CONFIGURED',
          },
          { status: 503 }
        );
      }

      // ── 2. Idempotency: already registered? ───────────────────────
      if (company.sproomNemHandelRegistered) {
        logger.info('[SPROOM_NEMHANDEL] Already registered — skipping', {
          companyId: ctx.activeCompanyId,
          childCompanyId: company.sproomChildCompanyId,
        });
        return NextResponse.json({ success: true, registered: true, already: true });
      }

      // ── 3. Register child company endpoint(s) in NemHandel network ──
      // R9: Erhvervsstyrelsen requires AlphaFlow to support all 4
      // endpoint types for receiving — CVR, GLN/EAN, SE, P-nummer.
      // We register the CVR first (always required), then each of the
      // others the tenant has set. Each registration is independent —
      // a failure on one endpoint doesn't block the others.
      logger.info('[SPROOM_NEMHANDEL] Registering in NemHandel', {
        companyId: ctx.activeCompanyId,
        childCompanyId: company.sproomChildCompanyId,
        cvr: company.cvrNumber,
      });

      // Normalize the optional endpoint identifiers. Skip malformed
      // values so a single bad value doesn't fail the whole registration.
      const rawGln = company.einvoiceGLN?.trim() || '';
      const gln = /^\d{13}$/.test(rawGln) ? rawGln : undefined;
      const rawSe = company.einvoiceSE?.trim() || '';
      const seNumber = /^\d{8}$/.test(rawSe) ? rawSe : undefined;
      const rawP = company.einvoicePNumber?.trim() || '';
      const pNumber = /^\d{10}$/.test(rawP) ? rawP : undefined;

      // 3a. Register CVR (always — primary identifier).
      const nemhandelResult = await sproomClient.registerNemHandel(
        { schemeId: 'DK:CVR', value: company.cvrNumber },
        ['Nes5Customer'], // Standard invoice + credit note profile
        { childCompanyId: company.sproomChildCompanyId } // impersonate the child company
      );

      // 3b. Register GLN (optional).
      let glnRegistered = false;
      if (gln) {
        try {
          await sproomClient.registerNemHandel(
            { schemeId: 'DK:GLN', value: gln },
            ['Nes5Customer'],
            { childCompanyId: company.sproomChildCompanyId },
          );
          glnRegistered = true;
          logger.info('[SPROOM_NEMHANDEL] Registered GLN endpoint', { gln });
        } catch (err) {
          logger.warn('[SPROOM_NEMHANDEL] GLN registration failed (non-fatal)', {
            gln,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // 3c. Register SE-number (optional).
      let seRegistered = false;
      if (seNumber) {
        try {
          await sproomClient.registerNemHandel(
            { schemeId: 'DK:SE', value: seNumber },
            ['Nes5Customer'],
            { childCompanyId: company.sproomChildCompanyId },
          );
          seRegistered = true;
          logger.info('[SPROOM_NEMHANDEL] Registered SE-number endpoint', { seNumber });
        } catch (err) {
          logger.warn('[SPROOM_NEMHANDEL] SE-number registration failed (non-fatal)', {
            seNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // 3d. Register P-nummer (optional).
      let pRegistered = false;
      if (pNumber) {
        try {
          await sproomClient.registerNemHandel(
            { schemeId: 'DK:P', value: pNumber },
            ['Nes5Customer'],
            { childCompanyId: company.sproomChildCompanyId },
          );
          pRegistered = true;
          logger.info('[SPROOM_NEMHANDEL] Registered P-nummer endpoint', { pNumber });
        } catch (err) {
          logger.warn('[SPROOM_NEMHANDEL] P-nummer registration failed (non-fatal)', {
            pNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // ── 4. Persist NHR flag in DB ────────────────────────────────
      await db.company.update({
        where: { id: ctx.activeCompanyId! },
        data: {
          sproomNemHandelRegistered: true,
          sproomLastTestedAt: new Date(),
        },
      });

      logger.info('[SPROOM_NEMHANDEL] Registered in NemHandel', {
        companyId: ctx.activeCompanyId,
        childCompanyId: company.sproomChildCompanyId,
        networkId: nemhandelResult.networkId,
        glnRegistered,
        seRegistered,
        pRegistered,
      });

      // ── 5. Audit trail ───────────────────────────────────────────
      await auditCreate(
        ctx.id,
        'Company',
        ctx.activeCompanyId!,
        {
          action: 'sproom_nemhandel_registered',
          childCompanyId: company.sproomChildCompanyId,
          cvr: company.cvrNumber,
          gln: gln ?? null,
          seNumber: seNumber ?? null,
          pNumber: pNumber ?? null,
          glnRegistered,
          seRegistered,
          pRegistered,
        },
        requestMetadata(request),
        ctx.activeCompanyId
      );

      return NextResponse.json({
        success: true,
        registered: true,
        glnRegistered,
        seRegistered,
        pRegistered,
      });
    } catch (error) {
      logger.error('[SPROOM_NEMHANDEL] Registration failed:', error);
      const message = error instanceof Error ? error.message : 'Failed to register in NemHandel';
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }
);

import { NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limit';
import { sproomClient, SproomChildCompanyConflictError, SproomApiRequestError, type SproomChildCompany } from '@/lib/sproom-client';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { auditCreate, requestMetadata } from '@/lib/audit';
import { Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';

/**
 * POST /api/sproom/create-child-company
 *
 * Creates a Sproom "child company" for the active tenant. This is Sproom's
 * equivalent of the previous AP's "legal entity" — the tenant's identity in
 * the Sproom platform that can send and receive e-invoices.
 *
 * After creating the child company, this route also:
 *   1. Registers the child in the NemHandel network (OIOUBL profiles)
 *   2. Registers the child in the Peppol network (BIS Billing 3.0 profile)
 *
 * If createChildCompany returns 409 (the CVR already has a Sproom profile),
 * this route auto-starts the enrollment flow (POST
 * /api/child-companies/enrollments) and returns the enrollmentLink so the
 * tenant can complete acceptance. A subsequent call re-discovers the
 * accepted child via listChildCompanies and finalizes the connection.
 *
 * The child company ID is stored on Company.sproomChildCompanyId.
 *
 * Preconditions:
 *   - Company.cvrNumber must be set and verified (CVR gate)
 *   - Sproom must be configured (SPROOM_API_TOKEN in .env)
 *   - EINVOICE_ACCESS_POINT=sproom in .env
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
      // Rate limit: 3 attempts per minute per IP
      const clientIp = getClientIp(request);
      const rl = rateLimit(`sproom-create-child:${clientIp}`, {
        maxRequests: 3,
        windowMs: 60 * 1000,
        message: 'Too many child company creation attempts. Please try again later.',
      });
      if (!rl.allowed) {
        return NextResponse.json(
          { error: 'Too many attempts. Please try again later.', retryAfter: rl.resetAt },
          { status: 429, headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) } }
        );
      }

      // ── 1. Fetch + validate company ──────────────────────────────
      const company = await db.company.findUnique({
        where: { id: ctx.activeCompanyId! },
        select: {
          id: true,
          name: true,
          cvrNumber: true,
          cvrVerifiedAt: true,
          address: true,
          email: true,
          phone: true,
          einvoiceGLN: true,
          einvoiceSE: true,
          einvoicePNumber: true,
          sproomChildCompanyId: true,
        },
      });

      if (!company) {
        return NextResponse.json({ error: 'Company not found' }, { status: 404 });
      }

      // CVR gate — Sproom validates the CVR against the real Danish CVR
      // register, so we require cvrVerifiedAt to be set (which means the
      // tenant has verified their CVR via /api/cvr/lookup against the
      // official CVR register). This prevents attempting to create a
      // Sproom child company with a CVR that Sproom will reject anyway,
      // saving the user from a confusing HTTP 400 from Sproom.
      if (!company.cvrVerifiedAt) {
        return NextResponse.json(
          {
            error: 'Dit CVR-nummer er ikke blevet verificeret. Bekræft dit CVR-nummer i Virksomhedsindstillinger før du opretter en child company i Sproom.',
            code: 'CVR_NOT_VERIFIED',
          },
          { status: 403 }
        );
      }

      const cvr = company.cvrNumber.trim();
      if (!/^\d{8}$/.test(cvr)) {
        return NextResponse.json(
          {
            error: `Ugyldigt CVR-nummer: "${cvr}". Et dansk CVR-nummer skal være præcis 8 cifre.`,
            code: 'INVALID_CVR',
          },
          { status: 400 }
        );
      }

      // ── GLN (Global Location Number / EAN-13) ──────────────────────
      // Optional. If the tenant has entered a GLN in e-invoice settings
      // (Company.einvoiceGLN), forward it to Sproom at child-company creation
      // (Sproom stores it on the child company) and register it as a NemHandel
      // endpoint so the tenant can RECEIVE e-invoices addressed to their GLN
      // (not just their CVR). Sproom does NOT issue GLNs — they are
      // company-owned (assigned by GS1 Denmark). Only a valid 13-digit GLN
      // is forwarded; a malformed one is skipped so it doesn't break creation.
      const rawGln = company.einvoiceGLN?.trim() || '';
      const gln = /^\d{13}$/.test(rawGln) ? rawGln : undefined;
      if (rawGln && !gln) {
        logger.warn('[SPROOM_CREATE_CHILD] Skipping malformed GLN (not 13 digits)', {
          companyId: ctx.activeCompanyId,
          rawGln,
        });
      }

      // ── SE number (Danish SE number for sole proprietors) ─────────
      // Optional. SE numbers are used by VAT-registered sole proprietors
      // who don't have a CVR. Erhvervsstyrelsen requires AlphaFlow to
      // support SE as a routing endpoint for both sending and receiving.
      // Stored on Company.einvoiceSE. A SE number is 8 digits (same
      // length as CVR but issued to a different population).
      const rawSe = company.einvoiceSE?.trim() || '';
      const seNumber = /^\d{8}$/.test(rawSe) ? rawSe : undefined;
      if (rawSe && !seNumber) {
        logger.warn('[SPROOM_CREATE_CHILD] Skipping malformed SE number (not 8 digits)', {
          companyId: ctx.activeCompanyId,
          rawSe,
        });
      }

      // ── P-nummer (Danish production unit number) ──────────────────
      // Optional. A P-nummer identifies a specific physical production
      // unit (a branch / location) of a CVR-registered company. A
      // company can have multiple P-numre. Erhvervsstyrelsen requires
      // AlphaFlow to support P-nummer as a routing endpoint. Stored on
      // Company.einvoicePNumber. A P-nummer is 10 digits.
      const rawP = company.einvoicePNumber?.trim() || '';
      const pNumber = /^\d{10}$/.test(rawP) ? rawP : undefined;
      if (rawP && !pNumber) {
        logger.warn('[SPROOM_CREATE_CHILD] Skipping malformed P-nummer (not 10 digits)', {
          companyId: ctx.activeCompanyId,
          rawP,
        });
      }

      // Idempotency: refuse if already connected
      if (company.sproomChildCompanyId) {
        return NextResponse.json(
          {
            error: 'Denne virksomhed har allerede en Sproom child company.',
            code: 'ALREADY_CONNECTED',
            childCompanyId: company.sproomChildCompanyId,
          },
          { status: 409 }
        );
      }

      // Check Sproom is configured
      if (!sproomClient.isConfigured) {
        return NextResponse.json(
          {
            error: 'Sproom er ikke konfigureret på platformen. Sæt SPROOM_API_TOKEN i .env.',
            code: 'PLATFORM_NOT_CONFIGURED',
          },
          { status: 503 }
        );
      }

      // ── 2. Resolve a child company for this CVR ───────────────
      // Three paths:
      //   (a) createChildCompany succeeds → new child → store + register.
      //   (b) 409 conflict (CVR already has a Sproom profile) + the company
      //       is already AlphaFlow's child (e.g. a previous enrollment was
      //       accepted) → re-discover via listChildCompanies → store + register.
      //   (c) 409 conflict + not yet a child → auto-start the enrollment flow
      //       (POST /api/child-companies/enrollments) and return the
      //       enrollmentLink so the user can complete acceptance. After
      //       accepting, the user clicks "Opret child company i Sproom" again
      //       and path (b) completes the connection.
      logger.info('[SPROOM_CREATE_CHILD] Resolving child company', {
        companyId: ctx.activeCompanyId,
        companyName: company.name,
        cvr,
      });

      // Find a child company of THIS parent matching the CVR (for re-discovery).
      const findOwnedChild = async (): Promise<SproomChildCompany | null> => {
        const children = await sproomClient.listChildCompanies();
        return children.find((c) => c.organizationIdentifier?.value === cvr) ?? null;
      };

      let childCompany: SproomChildCompany | null = null;
      let resolveSource: 'created' | 'rediscovered' = 'created';

      try {
        childCompany = await sproomClient.createChildCompany({
          name: company.name,
          cvr,
          schemeId: 'DK:CVR',
          // Forward the tenant's GLN so Sproom stores it on the child company.
          gln,
        });
        logger.info('[SPROOM_CREATE_CHILD] Child company created', {
          companyId: ctx.activeCompanyId,
          childCompanyId: childCompany.id,
        });
      } catch (err) {
        // Only the typed conflict error is recoverable; re-throw others
        // (network, auth, 5xx) so the outer catch returns 500.
        if (!(err instanceof SproomChildCompanyConflictError)) throw err;

        const conflict = err;
        logger.info('[SPROOM_CREATE_CHILD] CVR already has a Sproom profile — checking ownership', {
          companyId: ctx.activeCompanyId,
          cvr,
          existingChildCompanyId: conflict.childCompanyId,
        });

        // (b) Already a child? (covers the case where a previous enrollment
        // was accepted — re-discover it instead of re-enrolling.)
        const owned = await findOwnedChild();
        if (owned) {
          childCompany = owned;
          resolveSource = 'rediscovered';
          logger.info('[SPROOM_CREATE_CHILD] Re-discovered existing child company (already a child)', {
            companyId: ctx.activeCompanyId,
            childCompanyId: owned.id,
          });
        } else {
          // (c) Not a child yet → auto-start the enrollment flow.
          if (!company.email) {
            return NextResponse.json(
              {
                error:
                  'Virksomheden har allerede en Sproom-profil, men er ikke din child company. Enrollment kræver en email på virksomheden — sæt den i Virksomhedsindstillinger og prøv igen.',
                code: 'ENROLLMENT_NO_EMAIL',
              },
              { status: 400 }
            );
          }

          logger.info('[SPROOM_CREATE_CHILD] Starting enrollment flow', {
            companyId: ctx.activeCompanyId,
            cvr,
            existingChildCompanyId: conflict.childCompanyId,
          });

          let enrollmentLink: string | null = null;
          let alreadyChild = false;
          try {
            const enr = await sproomClient.enrollChildCompany({
              childCompanyName: company.name,
              organizationIdentifier: { schemeId: 'DK:CVR', value: cvr },
              userEmail: company.email,
              parentCompanyName: 'AlphaFlow',
              shouldSendEmail: false,
            });
            enrollmentLink = enr.enrollmentLink;
            alreadyChild = enr.alreadyChild === true;
          } catch (enrollErr) {
            const msg = enrollErr instanceof Error ? enrollErr.message : String(enrollErr);
            logger.error('[SPROOM_CREATE_CHILD] Enrollment failed', { cvr, error: msg });
            return NextResponse.json(
              { error: `Kunne ikke påbegynde Sproom enrollment: ${msg}`, code: 'ENROLLMENT_FAILED' },
              { status: 502 }
            );
          }

          // Race: enroll said "already a child" between our list and enroll.
          if (alreadyChild) {
            const owned2 = await findOwnedChild();
            if (owned2) {
              childCompany = owned2;
              resolveSource = 'rediscovered';
              logger.info('[SPROOM_CREATE_CHILD] Enrollment "already a child" — re-discovered', {
                companyId: ctx.activeCompanyId,
                childCompanyId: owned2.id,
              });
            } else {
              return NextResponse.json(
                {
                  error:
                    'Sproom rapporterer virksomheden som allerede child, men den blev ikke fundet. Prøv igen.',
                  code: 'ENROLLMENT_STATE_INCONSISTENT',
                },
                { status: 409 }
              );
            }
          } else {
            // Enrollment started → return the link (no store yet; the user
            // completes acceptance via the link, then clicks "Opret" again
            // and path (b) re-discovers + completes).
            await auditCreate(
              ctx.id,
              'Company',
              ctx.activeCompanyId!,
              {
                action: 'sproom_enrollment_started',
                cvr,
                existingChildCompanyId: conflict.childCompanyId,
                enrollmentLink,
              },
              requestMetadata(request),
              ctx.activeCompanyId
            );
            return NextResponse.json({
              enrolled: true,
              enrollmentLink,
              childCompanyId: conflict.childCompanyId,
              message:
                'Virksomheden har allerede en Sproom-profil. Fuldfør enrollment via linket, og klik derefter "Opret child company i Sproom" igen for at gennemføre forbindelsen.',
            });
          }
        }
      }

      if (!childCompany?.id) {
        return NextResponse.json(
          { error: 'Sproom returned no child company ID' },
          { status: 500 }
        );
      }

      // ── 3. Register in NemHandel network ─────────────────────────
      // (re-run on the rediscovery path too — non-fatal if already registered)
      let nemhandelRegistered = false;
      try {
        await sproomClient.registerNemHandel(
          { schemeId: 'DK:CVR', value: cvr },
          ['Nes5Customer'], // Standard invoice + credit note profile
          { childCompanyId: childCompany.id } // impersonate the child company
        );
        nemhandelRegistered = true;
        logger.info('[SPROOM_CREATE_CHILD] Registered in NemHandel', { childCompanyId: childCompany.id });
      } catch (err) {
        logger.warn('[SPROOM_CREATE_CHILD] NemHandel registration failed (non-fatal)', {
          childCompanyId: childCompany.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      // ── 3b. Register the GLN endpoint in NemHandel (optional) ──────
      // If the tenant has a GLN, register it as an ADDITIONAL NemHandel
      // endpoint so they can RECEIVE e-invoices addressed to their GLN (not
      // just their CVR). Sproom's NemHandel registration accepts CVR or GLN
      // as the endpointId (per the swagger: "Registers a given ID (CVR, GLN)
      // for reception of documents in NemHandel"). Non-fatal — the CVR
      // registration above is the primary; a GLN failure just means
      // GLN-addressed reception isn't enabled (retry via the dashboard).
      //
      // R9: schemeId corrected to 'DK:GLN' (NemHandel-native scheme). The
      // previous 'GLN' was not a valid Sproom schemeId and silently failed.
      let nemhandelGlnRegistered = false;
      if (gln) {
        try {
          await sproomClient.registerNemHandel(
            { schemeId: 'DK:GLN', value: gln },
            ['Nes5Customer'],
            { childCompanyId: childCompany.id },
          );
          nemhandelGlnRegistered = true;
          logger.info('[SPROOM_CREATE_CHILD] Registered GLN endpoint in NemHandel', {
            childCompanyId: childCompany.id,
            gln,
          });
        } catch (err) {
          logger.warn('[SPROOM_CREATE_CHILD] GLN NemHandel registration failed (non-fatal)', {
            childCompanyId: childCompany.id,
            gln,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // ── 3c. Register the SE-number endpoint in NemHandel (optional) ─
      // R9: Erhvervsstyrelsen requires AlphaFlow to support all 4 endpoint
      // types for receiving — CVR, GLN, SE, P-nummer. A SE-number is used
      // by VAT-registered sole proprietors. Non-fatal.
      let nemhandelSeRegistered = false;
      if (seNumber) {
        try {
          await sproomClient.registerNemHandel(
            { schemeId: 'DK:SE', value: seNumber },
            ['Nes5Customer'],
            { childCompanyId: childCompany.id },
          );
          nemhandelSeRegistered = true;
          logger.info('[SPROOM_CREATE_CHILD] Registered SE-number endpoint in NemHandel', {
            childCompanyId: childCompany.id,
            seNumber,
          });
        } catch (err) {
          logger.warn('[SPROOM_CREATE_CHILD] SE-number NemHandel registration failed (non-fatal)', {
            childCompanyId: childCompany.id,
            seNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // ── 3d. Register the P-nummer endpoint in NemHandel (optional) ──
      // R9: A P-nummer identifies a specific production unit / branch.
      // Register it so the tenant can RECEIVE e-invoices addressed to a
      // specific production unit. Non-fatal.
      let nemhandelPRegistered = false;
      if (pNumber) {
        try {
          await sproomClient.registerNemHandel(
            { schemeId: 'DK:P', value: pNumber },
            ['Nes5Customer'],
            { childCompanyId: childCompany.id },
          );
          nemhandelPRegistered = true;
          logger.info('[SPROOM_CREATE_CHILD] Registered P-nummer endpoint in NemHandel', {
            childCompanyId: childCompany.id,
            pNumber,
          });
        } catch (err) {
          logger.warn('[SPROOM_CREATE_CHILD] P-nummer NemHandel registration failed (non-fatal)', {
            childCompanyId: childCompany.id,
            pNumber,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // ── 4. Peppol network registration ─────────────────────────────
      // Peppol is OPT-IN — NOT auto-registered at child creation. The
      // "Peppol afventer" badge in the Sproom card is clickable to start
      // the participant verification flow (MitID/AcceptButton signing) +
      // registerPeppol when Signed. For Danish domestic e-invoicing,
      // Peppol isn't required (NemHandel suffices) — it's for international.
      const peppolRegistered = false;

      // ── 4b. Register webhooks (DocumentReceived + DocumentStatusChanged)
      // so Sproom notifies AlphaFlow when the child company RECEIVES an
      // e-invoice (DocumentReceived → e-invoice inbox) or a sent document's
      // delivery status changes (DocumentStatusChanged → EInvoiceSending
      // status update). Without these, received e-invoices never reach
      // AlphaFlow's inbox even though Sproom's dashboard shows them.
      // Non-fatal: registration failure doesn't block child-company creation
      // (backfill via POST /api/sproom/register-webhook).
      {
        const appUrl = (process.env.APP_URL || 'https://alphaflow.dk').replace(/\/$/, '');
        const webhookUrl = `${appUrl}/api/sproom/webhook`;
        for (const whType of ['DocumentReceived', 'DocumentStatusChanged'] as const) {
          try {
            await sproomClient.createWebhook(whType, webhookUrl, { childCompanyId: childCompany.id });
            logger.info('[SPROOM_CREATE_CHILD] Registered webhook', {
              childCompanyId: childCompany.id,
              type: whType,
              webhookUrl,
            });
          } catch (err) {
            logger.warn('[SPROOM_CREATE_CHILD] Webhook registration failed (non-fatal)', {
              childCompanyId: childCompany.id,
              type: whType,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      // ── 5. Store child company ID + auto-configure e-invoicing ──
      await db.company.update({
        where: { id: ctx.activeCompanyId! },
        data: {
          sproomChildCompanyId: childCompany.id,
          sproomConnectedAt: new Date(),
          sproomLastTestedAt: new Date(),
          sproomNemHandelRegistered: nemhandelRegistered,
          sproomPeppolRegistered: peppolRegistered,
          // Auto-enable e-invoicing
          einvoiceEnabled: true,
          einvoiceEndpointId: `0184:${cvr}`,
          einvoicePeppolAs4Id: `0188:CVR${cvr}`,
          einvoiceDeliveryMode: 'automatic',
          // Persist the GLN Sproom has on file for this child company. On
          // the create path this echoes the GLN we forwarded; on the
          // rediscovery path it is Sproom's authoritative stored value
          // (retrieved via listChildCompanies). Only set when non-null so we
          // never clear an existing GLN.
          ...(childCompany.glnNumber ? { einvoiceGLN: childCompany.glnNumber } : {}),
        },
      });

      // ── 6. Audit trail ───────────────────────────────────────────
      await auditCreate(
        ctx.id,
        'Company',
        ctx.activeCompanyId!,
        {
          action:
            resolveSource === 'rediscovered'
              ? 'sproom_child_company_rediscovered'
              : 'sproom_child_company_created',
          childCompanyId: childCompany.id,
          nemhandelRegistered,
          nemhandelGlnRegistered,
          nemhandelSeRegistered,
          nemhandelPRegistered,
          peppolRegistered,
          cvr,
          gln: childCompany.glnNumber ?? null,
          seNumber: seNumber ?? null,
          pNumber: pNumber ?? null,
        },
        requestMetadata(request),
        ctx.activeCompanyId
      );

      logger.info('[SPROOM_CREATE_CHILD] Complete', {
        companyId: ctx.activeCompanyId,
        childCompanyId: childCompany.id,
        resolveSource,
        nemhandelRegistered,
        nemhandelGlnRegistered,
        nemhandelSeRegistered,
        nemhandelPRegistered,
        peppolRegistered,
      });

      return NextResponse.json({
        connected: true,
        childCompanyId: childCompany.id,
        nemhandelRegistered,
        nemhandelGlnRegistered,
        nemhandelSeRegistered,
        nemhandelPRegistered,
        peppolRegistered,
        endpointId: `0184:${cvr}`,
        // The GLN Sproom has stored for this child company (null if the
        // tenant has no GLN, or Sproom didn't return one).
        gln: childCompany.glnNumber ?? null,
        // Echo back the SE/P-nummer that were registered (null if not set
        // or invalid).
        seNumber: seNumber ?? null,
        pNumber: pNumber ?? null,
      });
    } catch (error) {
      // Surface Sproom validation details to the user.
      //
      // Sproom returns HTTP 400 with a generic message ("The request is invalid")
      // when ASP.NET model validation fails, but the per-field details are
      // usually buried in the `errors` array inside the response body. The
      // SproomApiRequestError class preserves that body in its `details`
      // field — we extract the human-readable validation messages here so
      // the user sees *what* Sproom rejected, not just *that* it rejected.
      //
      // If Sproom returns a body without an `errors` array (just a plain
      // `{ message: "The request is invalid." }`), we fall back to showing
      // the raw body, the payload we sent, and response headers so the user
      // (and we) can diagnose the issue.
      if (error instanceof SproomApiRequestError) {
        logger.error('[SPROOM_CREATE_CHILD] Sproom API error:', {
          status: error.status,
          errorCode: error.errorCode,
          details: error.details,
          responseHeaders: error.responseHeaders,
        });

        // Extract the per-field validation messages from the ASP.NET
        // model state error array. Sproom's 400 body can look like:
        //   {
        //     "message": "The request is invalid.",
        //     "errors": [
        //       { "text": "The companyName field is required." },
        //       { "details": "CVR must be 8 digits." }
        //     ]
        //   }
        // but `errors` can also be an object keyed by field name in
        // some ASP.NET validation modes — we handle both shapes.
        let validationDetails: string[] = [];
        const details = error.details as
          | { errors?: unknown; [k: string]: unknown }
          | undefined;
        if (details?.errors) {
          const errs = details.errors;
          if (Array.isArray(errs)) {
            validationDetails = errs
              .map((e: unknown) => {
                if (typeof e === 'string') return e;
                if (e && typeof e === 'object') {
                  const obj = e as Record<string, unknown>;
                  return (
                    (typeof obj.text === 'string' && obj.text) ||
                    (typeof obj.details === 'string' && obj.details) ||
                    (typeof obj.message === 'string' && obj.message) ||
                    JSON.stringify(obj)
                  );
                }
                return String(e);
              })
              .filter(Boolean);
          } else if (errs && typeof errs === 'object') {
            // Object form: { fieldName: ['message1', 'message2'] }
            validationDetails = Object.entries(errs).flatMap(([field, msgs]) => {
              if (Array.isArray(msgs)) {
                return msgs.map((m: unknown) => (typeof m === 'string' ? `${field}: ${m}` : String(m)));
              }
              return typeof msgs === 'string' ? [`${field}: ${msgs}`] : [];
            });
          }
        }

        // Build a detailed error message that includes:
        //   1. The base error message (HTTP status + Sproom's message)
        //   2. Per-field validation details (if any)
        //   3. Sproom's raw response body (so the user can see exactly
        //      what Sproom rejected)
        const baseMsg = error.message;
        const sections: string[] = [];

        if (validationDetails.length > 0) {
          sections.push(
            `Sproom valideringsfejl:\n${validationDetails.map((d) => `• ${d}`).join('\n')}`
          );
        }

        // Always include Sproom's raw response body — even if it's just
        // `{ message: "The request is invalid." }`, seeing the actual
        // body is more useful than seeing nothing. Truncate to 2 KB so
        // the toast doesn't become unreadable for large error bodies.
        const rawBodyStr = (() => {
          if (error.details === undefined) return '(intet body)';
          if (typeof error.details === 'string') return error.details.slice(0, 2000);
          try {
            return JSON.stringify(error.details, null, 2).slice(0, 2000);
          } catch {
            return String(error.details).slice(0, 2000);
          }
        })();
        sections.push(`Sproom rå respons (body):\n${rawBodyStr}`);

        // Include response headers if any — Sproom sometimes puts a
        // correlation ID in X-* headers that's useful for support tickets.
        if (error.responseHeaders && Object.keys(error.responseHeaders).length > 0) {
          const interestingHeaders = Object.entries(error.responseHeaders)
            .filter(([k]) => k.toLowerCase().startsWith('x-') || k.toLowerCase() === 'correlation-id' || k.toLowerCase() === 'request-id')
            .map(([k, v]) => `${k}: ${v}`);
          if (interestingHeaders.length > 0) {
            sections.push(`Sproom response headers:\n${interestingHeaders.join('\n')}`);
          }
        }

        const fullMsg = `${baseMsg}\n\n${sections.join('\n\n')}`;

        return NextResponse.json(
          {
            error: fullMsg,
            code: 'SPROOM_API_ERROR',
            sproomStatus: error.status,
            sproomErrorCode: error.errorCode,
            validationDetails: validationDetails.length > 0 ? validationDetails : undefined,
            rawResponseBody: rawBodyStr,
            responseHeaders: error.responseHeaders,
          },
          { status: error.status === 400 ? 400 : 502 }
        );
      }

      logger.error('[SPROOM_CREATE_CHILD] Failed:', error);
      const message = error instanceof Error ? error.message : 'Failed to create child company';
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }
);

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { auditCreate, auditCancel, requestMetadata } from '@/lib/audit';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { assignVoucherNumberIfPosted } from '@/lib/voucher-number';
import { sealJournalEntry } from '@/lib/journal-hash-chain';
import { notifyDataChanges } from '@/lib/notify-data-change';

// POST - Reverse (modpostering) a POSTED journal entry
//
// Per bogføringsloven §10-12, cancelling a POSTED journal entry must be done
// by creating a counter-entry (modpostering) that neutralises the original —
// NOT by hiding/deleting the original. The original stays POSTED + sealed
// (its hash chain link is immutable) but is marked `cancelled=true` so bank
// reconciliation, VAT reports, and dashboards exclude it. The counter-entry
// has the same lines with debit/credit swapped, so the two entries net to
// zero in every calculation.
//
// DATE: the reversal is dated at the ORIGINAL entry's date — NOT today. This
// keeps both entries in the same fiscal period so period-based reports (VAT,
// profit & loss) always net them out, regardless of when the user reverses
// the entry. (computeVATRegister additionally excludes cancelled JEs as a
// belt-and-suspenders safeguard, but dating them in the same period is the
// correct accounting treatment.)
export const POST = withGuard(
  {
    auth: true,
    requireCompany: true,
    blockOversight: true,
    blockDemo: true,
    requireTokenPay: true,
    permissions: [Permission.DATA_CANCEL],
  },
  async (request, ctx, context) => {
    try {
      const { id: originalId } = await context.params as { id: string };
      const body = await request.json().catch(() => ({}));
      const reason =
        typeof body?.reason === 'string' && body.reason.trim()
          ? body.reason.trim()
          : 'SYSTEM:REVERSAL_REQUEST';

      // ── Load the original entry with its lines ──
      const original = await db.journalEntry.findFirst({
        where: { id: originalId, ...tenantFilter(ctx) },
        include: {
          lines: true,
        },
      });

      if (!original) {
        return NextResponse.json(
          { error: 'Journal entry not found' },
          { status: 404 }
        );
      }

      if (original.status !== 'POSTED') {
        return NextResponse.json(
          { error: 'Only POSTED journal entries can be reversed (modpostering). DRAFT entries should be cancelled instead.' },
          { status: 400 }
        );
      }

      if (original.cancelled) {
        return NextResponse.json(
          { error: 'Journal entry is already cancelled' },
          { status: 400 }
        );
      }

      if (original.lines.length === 0) {
        return NextResponse.json(
          { error: 'Cannot reverse an entry with no lines' },
          { status: 400 }
        );
      }

      const companyId = ctx.activeCompanyId!;

      // ── Build the reversal entry inside a single transaction ──
      // The new entry is created as POSTED, voucher number assigned, hash
      // sealed, AND the original is marked cancelled (via immutability_bypass)
      // — all atomically. If any step fails, the whole reversal rolls back
      // and the original is left untouched.
      const reversal = await db.$transaction(async (tx) => {
        // (a) Create the reversal entry with swapped debit/credit on each line.
        const newEntry = await tx.journalEntry.create({
          data: {
            // Date the reversal at the ORIGINAL entry's date so both land in
            // the same fiscal period (see header comment for rationale).
            date: original.date,
            description: `Modpostering – ${original.description}`,
            // `REVERSAL-<voucherNumber>` (eller `REVERSAL-<id8>` som fallback)
            // kobler original + modpostering så UI'et kan parre dem og
            // groupByCancellation kan kollapse dem sammen.
            //
            // R4 fix: vi bruger voucherNumber (fortløbende bilagsnummer) når
            // det findes, fordi manuelle journalposter som regel har `reference=null`
            // — den gamle `REVERSAL-<id8>`-regel var umulig for UI'et at matche
            // tilbage til originalen (originalens `reference` er jo null). Med
            // voucherNumber kan UI'et slå originalen op via dens voucherNumber
            // og dermed markere den som "Annulleret" + parre den sammen med
            // modposteringen. Faldt tilbage på id8 for ældre entries uden
            // voucherNumber (f.eks. hvis originalen er en DRAFT der blev
            // reverseret — bør ikke ske i praksis, men er en sikkerhed).
            reference: `REVERSAL-${original.voucherNumber || original.id.slice(-8)}`,
            status: 'POSTED',
            currency: original.currency || 'DKK',
            exchangeRate: original.exchangeRate ? Number(original.exchangeRate) : null,
            userId: ctx.id,
            companyId,
            lines: {
              create: original.lines.map((line) => ({
                companyId: line.companyId,
                accountId: line.accountId,
                // Swap debit ↔ credit to reverse the entry
                debit: Number(line.credit) || 0,
                credit: Number(line.debit) || 0,
                description: line.description || null,
                vatCode: line.vatCode,
                projectId: line.projectId ?? null,
              })),
            },
          },
          include: {
            lines: {
              include: {
                account: true,
              },
            },
          },
        });

        // (b) Assign the sequential voucher number for the POSTED reversal.
        await assignVoucherNumberIfPosted(tx, newEntry.id, companyId, 'POSTED');

        // (c) Seal the reversal into the hash chain (Bogføringsloven §10-12).
        // Must run AFTER voucher number assignment so the voucherNumber is
        // included in the canonical hash input.
        await sealJournalEntry(tx, newEntry.id, companyId);

        // (d) Mark the ORIGINAL entry as cancelled. The original is POSTED +
        // sealed, so the immutability trigger blocks UPDATE — temporarily
        // set app.immutability_bypass inside this transaction.
        await tx.$executeRaw`SET LOCAL app.immutability_bypass = 'true'`;
        await tx.journalEntry.update({
          where: { id: originalId },
          data: {
            cancelled: true,
            cancelReason: reason,
          },
        });
        await tx.$executeRaw`SET LOCAL app.immutability_bypass = 'false'`;

        return newEntry;
      });

      // Re-fetch the reversal to include the voucherNumber assigned inside
      // the transaction (the `reversal` returned by create() does not have it).
      const reversalWithVoucher = await db.journalEntry.findUnique({
        where: { id: reversal.id },
        select: { voucherNumber: true },
      });

      logger.info(
        `[JOURNAL REVERSE] Created reversal ${reversal.id} (voucher=${reversalWithVoucher?.voucherNumber ?? 'n/a'}, reference=${reversal.reference}) for original ${originalId}`
      );

      // ── Audit log the reversal ──
      //
      // H3 fix (Erhvervsstyrelsen kolonne H, Bilag 1, 2): modposteringen skal
      // FREMGÅ af revisionsloggen som en selvstændig "Oprettet"-hændelse.
      // Tidligere fik kun originalen et CANCEL-indlæg, så modposteringen
      // (Bilag 2) var usynlig i loggen. Nu får selve modposteringen et
      // CREATE-indlæg med krydsreferencer i begge retninger:
      //   • originalVoucherNumber → peger tilbage på Bilag 1
      //   • CANCEL-indlægget på originalen peger (via reversalVoucherNumber)
      //     frem til Bilag 2
      await auditCreate(
        ctx.id,
        'JournalEntry',
        reversal.id,
        {
          description: reversal.description,
          reference: reversal.reference,
          voucherNumber: reversalWithVoucher?.voucherNumber ?? null,
          status: 'POSTED',
          date: original.date.toISOString(),
          isModposteringOf: original.voucherNumber ?? original.id,
          originalEntryId: originalId,
          originalVoucherNumber: original.voucherNumber ?? null,
        },
        requestMetadata(request),
        ctx.activeCompanyId
      );

      // Action: CANCEL on the original entry (the user-facing event), with
      // metadata linking original + reversal IDs so auditors can follow the
      // chain. The reversal entry itself is a normal POSTED creation and is
      // already covered by the seal/audit trail.
      await auditCancel(
        ctx.id,
        'JournalEntry',
        originalId,
        reason,
        {
          ...requestMetadata(request),
          reversalEntryId: reversal.id,
          reversalVoucherNumber: reversalWithVoucher?.voucherNumber ?? null,
          reversalReference: reversal.reference,
          originalReference: original.reference ?? null,
          originalVoucherNumber: original.voucherNumber ?? null,
          method: 'REVERSAL',
        },
        ctx.activeCompanyId
      );

      notifyDataChanges([
        { scope: 'journal-entries', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'ledger', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'cash-flow', companyId: ctx.activeCompanyId!, action: 'update' },
        { scope: 'reports', companyId: ctx.activeCompanyId!, action: 'update' },
        // Bank reconciliation must refresh — the cancelled original may have
        // bank matches that should now be visually struck through.
        { scope: 'bank-reconciliation', companyId: ctx.activeCompanyId!, action: 'update' },
      ]).catch(() => {});

      return NextResponse.json({ journalEntry: reversal }, { status: 201 });
    } catch (error) {
      logger.error('Reverse journal entry error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

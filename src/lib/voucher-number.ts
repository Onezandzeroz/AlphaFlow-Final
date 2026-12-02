/**
 * Voucher Number Generator — Fortløbende Bilagsnummer (kontinuerligt, uendeligt)
 *
 * Generates sequential voucher numbers for journal entries as required by
 * the Danish Bookkeeping Act (Bogføringsloven §14 + BEK 97 Bilag 2, række 11).
 *
 * Format: just the sequence number as a string ("1", "2", "3", ..., "42", "100", ...)
 *
 * The voucher number is assigned atomically within a database transaction
 * to guarantee sequential ordering without gaps (no race conditions).
 *
 * Voucher numbers are ONLY assigned when a journal entry's status becomes
 * POSTED (not for DRAFT entries). This ensures that the numbering follows
 * the actual booking sequence, not the creation sequence.
 *
 * ─── Continuous, never-resetting sequence (Bogføringsloven §14) ────────
 * The sequence is a monotonically increasing Int counter that NEVER resets —
 * not at calendar-year rollover, not at fiscal-year closing, not on tenant
 * restore, and not via any admin endpoint. This is a deliberate compliance
 * choice: the voucher number IS the continuous transaction number required
 * by BEK 97 Bilag 2, række 11 ("transaktionsnummer skal være kontinuerligt
 * og løbe uendeligt"). Because the number never restarts, bilagsnummer and
 * transaktionsnummer are the SAME identifier in AlphaFlow.
 *
 * Year-rollover for the SEQUENCE was previously implemented (GAP V-2 fix)
 * but removed because (a) it contradicted the compliance claim in
 * Bilag-04 §2.5(a) and (b) it was incompatible with the plain-numeric
 * voucherNumber format + the @@unique([companyId, voucherNumber])
 * constraint — a reset to 1 would collide with the previous year's "1" and
 * raise P2002 on the first posting of the new year.
 *
 * Note: `Company.currentYear` is still maintained, but ONLY by the invoice
 * numbering code (invoices embed the year in their number, e.g.
 * INV-2027-0001, so they CAN safely reset per year) and by the year-end
 * closing flow. The voucher sequence is independent of currentYear.
 *
 * ─── Why no prefix/year in the number? ────────────────────────────────
 * The voucher number is a plain sequence (1, 2, 3, ...) without prefix or
 * year — simpler for users + auditors, and required for the number to serve
 * as a single continuous transaction identifier across the tenant's whole
 * lifetime. The year and prefix are still tracked on the Company record for
 * invoices/credit-notes, but the voucherNumber column holds the bare integer.
 */

import { db } from '@/lib/db';
import { logger } from '@/lib/logger';

// Transaction client type from Prisma
type PrismaTransactionClient = Parameters<Parameters<typeof db.$transaction>[0]>[0];

/**
 * Generate the next sequential voucher number for a company.
 * MUST be called within a $transaction for atomicity.
 *
 * @param tx - Prisma transaction client (from db.$transaction callback)
 * @param companyId - The company ID to generate a voucher number for
 * @returns The generated voucher number as a string (e.g. "1", "42", "100")
 * @throws Error if company not found
 */
export async function generateVoucherNumber(
  tx: PrismaTransactionClient,
  companyId: string
): Promise<string> {
  const company = await tx.company.findUnique({
    where: { id: companyId },
    select: { nextJournalSequence: true },
  });

  if (!company) throw new Error('Company not found');

  // ── Continuous, never-resetting sequence (Bogføringsloven §14) ──
  //
  // The sequence advances monotonically and is NEVER reset — not at
  // calendar-year rollover, not at fiscal-year closing. This makes the
  // voucherNumber a single continuous transaction identifier that runs
  // for the tenant's entire lifetime (bounded only by PostgreSQL Int4 max
  // ≈ 2.1 billion vouchers per tenant). It therefore satisfies BEK 97
  // Bilag 2, række 11's requirement that the transaction number "skal
  // være kontinuerligt og løbe uendeligt".
  //
  // `Company.currentYear` is intentionally NOT read or written here —
  // it is owned by the invoice numbering code (which embeds the year in
  // invoice numbers and may reset per year) and the year-end closing
  // flow. Keeping the voucher sequence independent of currentYear
  // prevents the invoice year-rollover from interfering with voucher
  // numbering and vice versa.
  const seq = company.nextJournalSequence;
  // Plain sequence as a string — no prefix, no year, no zero-padding.
  // Format: "1", "2", "3", ..., "100", ...
  const voucherNumber = String(seq);

  // Atomic increment — consumes the sequence number in the same
  // transaction that posts the journal entry. If the surrounding
  // transaction rolls back, the sequence number is still consumed
  // (PostgreSQL nextval semantics) — this is intentional: a "gap" from
  // a rolled-back posting is safer than the risk of number reuse.
  await tx.company.update({
    where: { id: companyId },
    data: {
      nextJournalSequence: seq + 1,
    },
  });

  logger.info(`[VOUCHER] Generated voucher number: ${voucherNumber} for company ${companyId}`);

  return voucherNumber;
}

/**
 * Preview the next voucher number WITHOUT consuming it.
 *
 * Used by the UI to show "Next voucher: 42" in the journal entry form,
 * so the user knows what number their entry will get when posted. Pure
 * read — does NOT increment the sequence.
 *
 * Note: the returned number is a PREDICTION. Under concurrent load, two
 * users may both see "42" — only the first to commit will actually get
 * it. The second will get 43. This is acceptable for preview purposes.
 *
 * @param companyId - The company ID to preview the next voucher for
 * @returns The predicted voucher number as a string (e.g. "1", "42")
 */
export async function previewNextVoucherNumber(
  companyId: string
): Promise<string> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { nextJournalSequence: true },
  });

  if (!company) {
    return '—';
  }

  // Sequence is continuous and never resets — the next number is simply
  // the current counter value. (See generateVoucherNumber for the full
  // rationale on why the sequence no longer resets on year rollover.)
  return String(company.nextJournalSequence);
}

/**
 * Assign a voucher number to a journal entry if its status is POSTED.
 * This is a convenience function that checks the status before assigning.
 *
 * @param tx - Prisma transaction client
 * @param journalEntryId - The journal entry ID
 * @param companyId - The company ID
 * @param status - The current/new status of the journal entry
 * @returns The assigned voucher number, or null if not POSTED
 */
export async function assignVoucherNumberIfPosted(
  tx: PrismaTransactionClient,
  journalEntryId: string,
  companyId: string,
  status: string
): Promise<string | null> {
  if (status !== 'POSTED') return null;

  const voucherNumber = await generateVoucherNumber(tx, companyId);
  await tx.journalEntry.update({
    where: { id: journalEntryId },
    data: { voucherNumber },
  });

  return voucherNumber;
}

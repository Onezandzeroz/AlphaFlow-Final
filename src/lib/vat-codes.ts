/**
 * VAT Codes — pure constants, safe for both client and server.
 *
 * This file is deliberately FREE of any `db` / `@prisma/client` imports so it
 * can be imported from client components without pulling Prisma into the
 * browser bundle (which crashes with "Extensions.defineExtension is unable to
 * run in this browser environment").
 *
 * Server-only VAT functions (computeVATRegister, enrichTransactionsWithVAT,
 * enrichInvoicesWithVAT) live in vat-utils.ts and MUST NOT be imported from
 * client code. This file holds only the pure data definitions they share.
 *
 * VAT Code Mapping (Prisma enum):
 *   Output (salg):  S25, S12, S0, SEU
 *   Input (køb):    K25, K12, K0, KEU, KUF
 *   Special:        NONE
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * Why these 9 codes are sufficient for the standard SME case
 * ─────────────────────────────────────────────────────────────────────────────
 * The codes below are the 9 standard VAT codes from the Danish momslov /
 * Skat Standardkontoplan 2026 that cover >99% of all SME (klasse B/D)
 * transactions:
 *
 *   Output (4 codes):
 *     S25 — Salg indenlands, 25% moms
 *     S12 — Salg indenlands, 12% moms (f.eks. levnedsmidler)
 *     S0  — Salg indenlands, 0% moms (momsfritaget med momsangivelse)
 *     SEU — Salg til Virk i andet EU-land (intra-community supply, IGS)
 *
 *   Input (5 codes):
 *     K25 — Køb indenlands, 25% indgående moms
 *     K12 — Køb indenlands, 12% indgående moms
 *     K0  — Køb indenlands, 0% indgående moms
 *     KEU — Køb af varer fra EU (reverse charge / IGF)
 *     KUF — Køb af varer fra lande uden for EU (import, reverse charge)
 *
 * Specialised codes (S82 momcefritaget salg efter momslovens §13,
 * ydelser udenlandsk, partial deductions, etc.) are NOT in the standard set
 * because they require company-specific configuration of the account plan.
 * Companies needing these codes can configure them in Settings → VAT →
 * Custom codes, where they map the code to the correct Standardkontoplan
 * account. The dropdown shows a help text pointing to this setting so it is
 * clear that the list is NOT closed.
 */

// ─── Single canonical VAT definitions ────────────────────────────────────────

/** VAT code → rate mapping — the ONLY place this is defined */
export const VAT_RATE_MAP: Record<string, number> = {
  S25: 25, S12: 12, S0: 0, SEU: 0,
  K25: 25, K12: 12, K0: 0, KEU: 25, KUF: 25, NONE: 0,
};

/**
 * Output VAT codes (udgående / salgsmoms) — 4 standard codes.
 *
 * These cover all standard Danish SME sales scenarios. Specialised
 * momscodes (e.g. S82 momcefritaget efter §13) can be configured in
 * Settings → VAT → Custom codes if needed.
 */
export const OUTPUT_VAT_CODES = ['S25', 'S12', 'S0', 'SEU'] as const;

/**
 * Input VAT codes (indgående / købsmoms) — 5 standard codes.
 *
 * These cover all standard Danish SME purchase scenarios including EU
 * purchases (KEU) and imports from outside the EU (KUF), both of which
 * use the reverse-charge mechanism.
 */
export const INPUT_VAT_CODES = ['K25', 'K12', 'K0', 'KEU', 'KUF'] as const;

/** Reverse-charge codes (omvendt betalingspligt) — supplier doesn't charge VAT,
 *  buyer self-assesses both input and output VAT at the Danish rate. */
export const REVERSE_CHARGE_CODES = new Set(['KEU', 'KUF']);

/** Valid VAT percentages for Danish tax — the ONLY place this set is defined */
export const VALID_VAT_PERCENTAGES = [0, 12, 25] as const;

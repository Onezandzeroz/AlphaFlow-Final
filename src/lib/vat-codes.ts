/**
 * VAT Codes — pure constants, safe for both client and server.
 *
 * This file is deliberately FREE of any `db` / `@prisma/client` imports so it
 * can be imported from client components without pulling Prisma into the
 * browser bundle.
 *
 * VAT Code Mapping (Prisma enum) — udvidet per Erhvervsstyrelsens test-fund R6+R7:
 *   Output (salg):  S25, S12, S0, SEU, S23, S41, S42, S82, S81, S62, S63
 *   Input (køb):    K25, K12, K0, KEU, KUF, K26, K46, K020, K110, K070
 *   Special:        NONE
 *
 * Kilderne til koderne er Erhvervsstyrelsens officielle Momskoder-Bruttoliste
 * (Standardkontoplan 2026, sheet III), tilgængelig på
 * https://git.erst.dk/standard-filformater/standard-filformater
 */

// ─── Single canonical VAT definitions ────────────────────────────────────────

/** VAT code → rate mapping — the ONLY place this is defined */
export const VAT_RATE_MAP: Record<string, number> = {
  // Salg (udgående moms)
  S25: 25, S12: 12, S0: 0, SEU: 0,
  S23: 0, S41: 0, S42: 0, S82: 0, S81: 0, S62: 0, S63: 0,
  // Køb (indgående moms)
  K25: 25, K12: 12, K0: 0, KEU: 25, KUF: 25,
  K26: 25, K46: 25, K020: 25, K110: 25, K070: 25,
  // Special
  NONE: 0,
};

/**
 * Output VAT codes (udgående / salgsmoms) — 11 koder der dækker de almindeligste
 * salgssituationer for danske virksomheder per Standardkontoplan 2026.
 */
export const OUTPUT_VAT_CODES = [
  'S25',   // Salg indenlands, 25% moms
  'S12',   // Salg indenlands, 12% moms (levnedsmidler)
  'S0',    // Salg indenlands, 0% moms
  'SEU',   // Varesalg B2B til EU (IGS)
  'S23',   // Ydelsessalg B2B til EU, 0% (omvendt betalingspligt)
  'S41',   // Varesalg B2B til lande udenfor EU, 0% (eksport)
  'S42',   // Ydelsessalg B2B til lande udenfor EU, 0%
  'S82',   // Momselfritaget salg (§13 fritagelser)
  'S81',   // Udenfor momslovens område (sponsorater mv.)
  'S62',   // OSS: B2C varesalg fra DK til EU
  'S63',   // OSS: B2C varesalg fra andre EU-/tredjelande
] as const;

/**
 * Input VAT codes (indgående / købsmoms) — 10 koder der dækker de almindeligste
 * købssituationer for danske virksomheder per Standardkontoplan 2026.
 */
export const INPUT_VAT_CODES = [
  'K25',   // Køb indenlands, 25% (fuldt fradrag)
  'K12',   // Køb indenlands, 12%
  'K0',    // Køb uden moms / momsfritaget (ingen fradrag)
  'KEU',   // Varekøb fra EU (erhvervelsesmoms, IGF)
  'KUF',   // Varekøb fra lande udenfor EU (importmoms)
  'K26',   // Ydelseskøb fra EU (omvendt betalingspligt)
  'K46',   // Ydelseskøb fra lande udenfor EU (omvendt betalingspligt)
  'K020',  // Køb indenlands, skønsmæssigt fradrag
  'K110',  // Køb indenlands, delvis fradrag (pro rata)
  'K070',  // Repræsentationsmoms, delvis fradrag (25%)
] as const;

/** Reverse-charge codes (omvendt betalingspligt) */
export const REVERSE_CHARGE_CODES = new Set(['KEU', 'KUF', 'K26', 'K46', 'S23', 'S42']);

/** Valid VAT percentages for Danish tax */
export const VALID_VAT_PERCENTAGES = [0, 5, 12, 20, 25] as const;

// ─── Momsangivelse rubrik mapping ────────────────────────────────────────
//
// Cross-border / reverse-charge codes must report their BASE (grundbeløb —
// the ex-VAT turnover or purchase value) in dedicated rubrikker of the
// Danish VAT return, even when the VAT amount is 0 (EU sale) or a
// self-assessed pair (EU purchase). The bases are aggregated from the
// CODED REVENUE/EXPENSE journal lines (computeVATRegister → rubrikBases),
// NOT from the VAT accounts — 0% codes have no VAT-account lines at all.
//
// Rubrik letters follow the structure of the Danish momsangivelse:
//   B: Varesalg uden moms til andre EU-lande
//   C: Varesalg uden moms til lande uden for EU (eksport)
//   D: Ydelsessalg uden moms til udlandet (inkl. EU B2B, omvendt betalingspligt)
//   G: Varekøb fra andre EU-lande (erhvervelsesmoms)
//   H: Varekøb fra lande uden for EU (importmoms)
//   I: Ydelseskøb fra udlandet (omvendt betalingspligt)
// OSS B2C sales (S62/S63) are NOT part of the Danish return — they are
// reported through the One Stop Shop scheme in each destination country.
export interface VATReturnRubrikInfo {
  /** Rubrik label on the momsangivelse (e.g. 'B'). */
  rubrik: string;
  /** Danish rubrik description. */
  da: string;
  /** English rubrik description. */
  en: string;
  /** true = not part of the Danish return (OSS — reported via the One Stop Shop). */
  ossOnly?: boolean;
}

export const VAT_RETURN_RUBRIK: Record<string, VATReturnRubrikInfo> = {
  SEU: { rubrik: 'B', da: 'Varesalg uden moms til andre EU-lande', en: 'EU goods sales without VAT' },
  S41: { rubrik: 'C', da: 'Varesalg uden moms til lande uden for EU (eksport)', en: 'Exports outside the EU without VAT' },
  S23: { rubrik: 'D', da: 'Ydelsessalg uden moms til udlandet (EU B2B, omvendt betalingspligt)', en: 'Services abroad without VAT (EU B2B, reverse charge)' },
  S42: { rubrik: 'D', da: 'Ydelsessalg uden moms til lande uden for EU', en: 'Services outside the EU without VAT' },
  KEU: { rubrik: 'G', da: 'Varekøb fra andre EU-lande (erhvervelsesmoms)', en: 'EU goods acquisitions (acquisition VAT)' },
  KUF: { rubrik: 'H', da: 'Varekøb fra lande uden for EU (importmoms)', en: 'Goods imports from outside the EU' },
  K26: { rubrik: 'I', da: 'Ydelseskøb fra EU (omvendt betalingspligt)', en: 'Services purchased from the EU (reverse charge)' },
  K46: { rubrik: 'I', da: 'Ydelseskøb fra lande uden for EU', en: 'Services purchased from outside the EU' },
  S62: { rubrik: 'OSS', da: 'OSS B2C-varesalg DK→EU — indberettes via OSS-ordningen, ikke momsangivelsen', en: 'OSS B2C goods DK→EU — reported via the OSS scheme, not the VAT return', ossOnly: true },
  S63: { rubrik: 'OSS', da: 'OSS B2C-varesalg fra andre EU-/tredjelande — indberettes via OSS-ordningen', en: 'OSS B2C goods from other EU/third countries — reported via the OSS scheme', ossOnly: true },
};

/** All codes carrying a reportable base in the VAT return. */
export const BASE_REPORTING_CODES = Object.keys(VAT_RETURN_RUBRIK);

/**
 * Kategorier til gruppering i dropdown — gør det overskueligt for brugeren.
 * Hver kode er placeret i én kategori.
 */
export type VATCategory =
  | 'salg_indenlands'
  | 'salg_eu'
  | 'salg_udland'
  | 'salg_oss'
  | 'salg_sarlig'
  | 'kob_indenlands'
  | 'kob_eu'
  | 'kob_udland'
  | 'kob_delvis';

export interface VATCodeInfo {
  code: string;
  rate: number;
  category: VATCategory;
  shortName: string;
  description: string;
}

/**
 * Detaljeret information om hver momskode — bruges af VATCodeSelect
 * til at vise grupperede, menneskelæsbare valgmuligheder.
 */
export const VAT_CODE_INFO: Record<string, VATCodeInfo> = {
  // ─── Salg indenlands ───
  S25:  { code: 'S25',  rate: 25, category: 'salg_indenlands', shortName: 'Salg 25%',           description: 'Momspligtigt salg indenlands, 25% moms' },
  S12:  { code: 'S12',  rate: 12, category: 'salg_indenlands', shortName: 'Salg 12%',           description: 'Momspligtigt salg indenlands, 12% moms (levnedsmidler)' },
  S0:   { code: 'S0',   rate: 0,  category: 'salg_indenlands', shortName: 'Salg 0%',            description: 'Momspligtigt salg indenlands, 0% moms' },
  S82:  { code: 'S82',  rate: 0,  category: 'salg_indenlands', shortName: 'Momsfritaget salg',  description: 'Momsfritaget salg efter momslovens §13 (undervisning, sundhed, forening)' },
  S81:  { code: 'S81',  rate: 0,  category: 'salg_indenlands', shortName: 'Udenfor momslov',   description: 'Udenfor momslovens anvendelsesområde (f.eks. sponsorater)' },

  // ─── Salg til EU ───
  SEU:  { code: 'SEU',  rate: 0,  category: 'salg_eu', shortName: 'Varesalg EU (IGS)',         description: 'Varesalg B2B til EU-land (intra-community supply)' },
  S23:  { code: 'S23',  rate: 0,  category: 'salg_eu', shortName: 'Ydelsessalg EU B2B',        description: 'Ydelsessalg B2B til EU, 0% (omvendt betalingspligt)' },

  // ─── Salg til lande udenfor EU ───
  S41:  { code: 'S41',  rate: 0,  category: 'salg_udland', shortName: 'Vareeksport (udenfor EU)', description: 'Varesalg B2B til lande udenfor EU, 0% moms (eksport)' },
  S42:  { code: 'S42',  rate: 0,  category: 'salg_udland', shortName: 'Ydelsessalg udenfor EU',   description: 'Ydelsessalg B2B til lande udenfor EU, 0% moms' },

  // ─── OSS (One Stop Shop) ───
  S62:  { code: 'S62',  rate: 0,  category: 'salg_oss', shortName: 'OSS varesalg DK→EU',     description: 'B2C varesalg fra DK til andre EU-lande (OSS)' },
  S63:  { code: 'S63',  rate: 0,  category: 'salg_oss', shortName: 'OSS varesalg EU/3.land', description: 'B2C varesalg fra andre EU-lande eller lande udenfor EU (OSS)' },

  // ─── Køb indenlands ───
  K25:  { code: 'K25',  rate: 25, category: 'kob_indenlands', shortName: 'Køb 25%',          description: 'Køb indenlands, 25% indgående moms (fuldt fradrag)' },
  K12:  { code: 'K12',  rate: 12, category: 'kob_indenlands', shortName: 'Køb 12%',          description: 'Køb indenlands, 12% indgående moms' },
  K0:   { code: 'K0',   rate: 0,  category: 'kob_indenlands', shortName: 'Køb 0% / fritaget', description: 'Køb uden moms eller momsfritaget køb (ingen fradrag)' },

  // ─── Køb fra EU ───
  KEU:  { code: 'KEU',  rate: 25, category: 'kob_eu', shortName: 'Varekøb EU (IGF)',         description: 'Varekøb fra EU (erhvervelsesmoms, omvendt betalingspligt)' },
  K26:  { code: 'K26',  rate: 25, category: 'kob_eu', shortName: 'Ydelseskøb EU',           description: 'Ydelseskøb fra EU (omvendt betalingspligt, fuldt fradrag)' },

  // ─── Køb fra lande udenfor EU ───
  KUF:  { code: 'KUF',  rate: 25, category: 'kob_udland', shortName: 'Import (udenfor EU)',  description: 'Varekøb fra lande udenfor EU (importmoms, omvendt betalingspligt)' },
  K46:  { code: 'K46',  rate: 25, category: 'kob_udland', shortName: 'Ydelseskøb udenfor EU', description: 'Ydelseskøb fra lande udenfor EU (omvendt betalingspligt, fuldt fradrag)' },

  // ─── Køb med delvist/skønsmæssigt fradrag ───
  K020: { code: 'K020', rate: 25, category: 'kob_delvis', shortName: 'Skønsmæssigt fradrag', description: 'Køb indenlands, skønsmæssigt fradrag (blandet anvendelse)' },
  K110: { code: 'K110', rate: 25, category: 'kob_delvis', shortName: 'Delvis fradrag (pro rata)', description: 'Køb indenlands, delvis fradrag (pro rata for momsfrie/momspligtige aktiviteter)' },
  K070: { code: 'K070', rate: 25, category: 'kob_delvis', shortName: 'Repræsentation (25%)', description: 'Repræsentationsmoms, delvis fradragsberettiget (¼ fradrag)' },
};

/** Kategori-labels (dansk) til brug i dropdown-gruppering */
export const VAT_CATEGORY_LABELS_DA: Record<VATCategory, string> = {
  salg_indenlands: 'Salg indenlands',
  salg_eu: 'Salg til EU-lande',
  salg_udland: 'Salg til lande udenfor EU',
  salg_oss: 'OSS — One Stop Shop (B2C onlinehandel)',
  salg_sarlig: 'Særlige salgskoder',
  kob_indenlands: 'Køb indenlands',
  kob_eu: 'Køb fra EU-lande',
  kob_udland: 'Køb fra lande udenfor EU',
  kob_delvis: 'Køb med delvist/skønsmæssigt fradrag',
};

/** Kategori-labels (engelsk) */
export const VAT_CATEGORY_LABELS_EN: Record<VATCategory, string> = {
  salg_indenlands: 'Domestic sales',
  salg_eu: 'Sales to EU countries',
  salg_udland: 'Sales to non-EU countries',
  salg_oss: 'OSS — One Stop Shop (B2C online)',
  salg_sarlig: 'Special sales codes',
  kob_indenlands: 'Domestic purchases',
  kob_eu: 'Purchases from EU countries',
  kob_udland: 'Purchases from non-EU countries',
  kob_delvis: 'Purchases with partial/estimated deduction',
};

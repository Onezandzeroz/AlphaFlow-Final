/**
 * VAT Code Resolution for Posting — Erhvervsstyrelsen kolonne H fix (Bilag 1, 3, a/b)
 *
 * KRITIKPUNKT: "Kan ikke vælge nyoprettet købsmoms K23 / salgsmoms S07 — det
 * skal selvfølgelig være muligt at vælge alle købs-/salgsmoms ved oprettelse."
 *
 * Baggrund: `JournalEntryLine.vatCode` er en Prisma ENUM over de 21 interne
 * AlphaFlow-koder (+ NONE). Brugerdefinerede momskoder (CustomVatCode, f.eks.
 * "K23" eller "S07") kan derfor ikke gemmes direkte på linjen. Løsningen er
 * at RESOLVERE den custom kode til dens interne repræsentation ved
 * bogføringstidspunktet, mens den custom kodes EGEN sats bruges til
 * momsbeløbsberegningen:
 *
 *   1. Er koden en gyldig intern kode → brug den som den er.
 *   2. Er koden en CustomVatCode:
 *      a. Har den en `standardVatCode`-mapping (officiel kode fra
 *         Momskoder-Bruttoliste, f.eks. "K040") og den officielle kode har en
 *         `alphaFlowCode` (intern kode) → brug den.
 *      b. Ellers fallback efter retning + sats:
 *         input: 25→K25, 12→K12, ellers K0 · output: 25→S25, 12→S12, ellers S0.
 *   3. Ukendt kode → fejl (400), aldrig stille konvertering til NONE.
 *
 * Momsregisteret, momsangivelsen og SAF-T-eksporten virker uændret, fordi de
 * altid aggregerer på de interne koder — den custom kodes sats styrer
 * momsbeløbet, og den interne kode styrer rubrik/konto-aggregeringen.
 */

import { VATCode } from '@prisma/client';
import { db } from '@/lib/db';
import { SAFT_VAT_CODES } from './saft-vat-codes';
import { VAT_RATE_MAP } from './vat-codes';

/** Alle gyldige interne momskode-værdier (Prisma enum VATCode). */
const VAT_CODE_ENUM_VALUES = new Set<string>([
  'S25', 'S12', 'S0', 'SEU', 'S23', 'S41', 'S42', 'S82', 'S81', 'S62', 'S63',
  'K25', 'K12', 'K0', 'KEU', 'KUF', 'K26', 'K46', 'K020', 'K110', 'K070',
  'NONE',
]);

export interface ResolvedVatCode {
  /** Den interne enum-kode der gemmes på JournalEntryLine.vatCode. */
  stored: VATCode | null;
  /** Den sats der bruges til momsbeløbsberegning (custom kodes egen sats). */
  rate: number;
  /** true hvis koden var en brugerdefineret kode (CustomVatCode). */
  isCustom: boolean;
  /** Den oprindelige (custom) kode — til audit/log. */
  originalCode?: string;
  /** Custom kodens visningsnavn — til audit/log. */
  customName?: string;
}

/** Koder der betyder "ingen moms" — gemmes som NULL på linjen. */
const NO_VAT_INPUTS = new Set(['', 'NONE', 'none', 'INGEN']);

/**
 * Resolve en indkommende momskode til (intern kode, sats).
 *
 * @param companyId — tenant (custom koder er pr. virksomhed)
 * @param code — den indkommende kode (intern, custom eller NONE/null)
 * @returns ResolvedVatCode, eller null hvis koden er ukendt (→ 400 fejl)
 */
export async function resolveVatCodeForPosting(
  companyId: string,
  code: string | null | undefined,
): Promise<ResolvedVatCode | null> {
  // (0) Ingen moms — gem som NULL (linjen er ikke momspligtig/ikke kodet).
  if (code === null || code === undefined || NO_VAT_INPUTS.has(code)) {
    return { stored: null, rate: 0, isCustom: false };
  }

  // (1) Gyldig intern kode — brug uændret.
  if (VAT_CODE_ENUM_VALUES.has(code)) {
    return { stored: code as VATCode, rate: VAT_RATE_MAP[code] ?? 0, isCustom: false };
  }

  // (2) Custom kode — slå op pr. virksomhed.
  const custom = await db.customVatCode.findFirst({
    where: { companyId, code: code.toUpperCase().trim(), isActive: true },
  });

  if (!custom) {
    return null; // ukendt kode — kaldende route returnerer 400
  }

  // (2a) Følg den officielle standardkodes alphaFlowCode hvis den findes.
  if (custom.standardVatCode) {
    const saftCode = SAFT_VAT_CODES.find((c) => c.standardCode === custom.standardVatCode);
    const internal = saftCode?.alphaFlowCode;
    if (internal && VAT_CODE_ENUM_VALUES.has(internal)) {
      return {
        stored: internal as VATCode,
        rate: custom.rate,
        isCustom: true,
        originalCode: custom.code,
        customName: custom.name,
      };
    }
  }

  // (2b) Fallback efter retning + sats.
  const rate = custom.rate;
  let stored: VATCode;
  if (custom.direction === 'input') {
    stored = rate === 25 ? 'K25' : rate === 12 ? 'K12' : 'K0';
  } else {
    stored = rate === 25 ? 'S25' : rate === 12 ? 'S12' : 'S0';
  }

  return {
    stored,
    rate,
    isCustom: true,
    originalCode: custom.code,
    customName: custom.name,
  };
}

/**
 * Resolve en batch af linjers momskoder (paralleliseret pr. unik kode).
 * Returns Map<originalCode, ResolvedVatCode> — null-værdier = ugyldig kode.
 */
export async function resolveVatCodesForLines(
  companyId: string,
  codes: Array<string | null | undefined>,
): Promise<Map<string, ResolvedVatCode | null>> {
  const unique = [...new Set(codes.map((c) => (c ?? '') as string))];
  const map = new Map<string, ResolvedVatCode | null>();
  for (const code of unique) {
    map.set(code, await resolveVatCodeForPosting(companyId, code || null));
  }
  return map;
}

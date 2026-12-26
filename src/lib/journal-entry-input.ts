/**
 * Journal Entry Input Normalisation — Erhvervsstyrelsen kolonne H fixes
 *
 * H2 (Bilag 1, 1, e — valuta omregning): "Det er muligt at vælge valuta men
 * der sker ikke en omregning på finansposteringer. Angiver beløb 3456 i GBP
 * men debet/kredit bliver ikke omregnet."
 *
 * JournalEntry schema-dokumentationen siger: "All debit/credit amounts on the
 * lines are always in DKK." — men POST/PUT ruterne gemte de indtastede beløb
 * RAW. Nu konverteres alle linjer med transaktionsdagens kurs (beløb_i_DKK =
 * beløb_i_fremmed_valuta × kurs), og rest-cents fra afrunding udjævnes på den
 * største linje så debet/kredit fortsat matcher til splitningen.
 *
 * H7 (Moms på finanspostering): linjer kan nu bære en momskode — enten en
 * intern kode eller en brugerdefineret (CustomVatCode) som resolves via
 * vat-resolve.ts. Ukendte koder afvises med 400 i stedet for at crashe.
 *
 * Begge ruter (POST /api/journal-entries og PUT /api/journal-entries/[id])
 * deler denne funktion så adfærden er identisk ved oprettelse og redigering.
 */

import { VATCode } from '@prisma/client';
import { resolveVatCodeForPosting } from './vat-resolve';

export interface IncomingJournalLine {
  accountId: string;
  debit: number;
  credit: number;
  description?: string;
  vatCode?: string | null;
  projectId?: string | null;
}

export interface NormalisedJournalLine {
  accountId: string;
  debit: number;
  credit: number;
  description: string | null;
  vatCode: VATCode | null;
  projectId: string | null;
}

export interface NormalisationSuccess {
  ok: true;
  currency: string;
  exchangeRate: number | null;
  /** Konverterede DKK-beløb klar til DB. */
  lines: NormalisedJournalLine[];
  /** Balance valideret i INDTASTET valuta (før konvertering). */
  enteredTotalDebit: number;
  enteredTotalCredit: number;
  /** Balance i DKK efter konvertering + udjævning. */
  dkkTotalDebit: number;
  dkkTotalCredit: number;
  /** Custom koder der blev resolved (til audit-log). */
  customVatCodesUsed: Array<{ originalCode: string; storedCode: VATCode; rate: number; name?: string }>;
}

export type NormalisationFailure = { ok: false; error: string };

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Normaliser indkommende journalpost-linjer:
 *   1. Valider momskoder (intern eller custom) og resolve til interne koder.
 *   2. Valider balance i INDTASTET valuta (brugeren balancerer manuelt).
 *   3. Konverter til DKK hvis valuta ≠ DKK og kurs er angivet, med
 *      rest-cents-udjævning på den største linje.
 *
 * @returns NormalisationSuccess eller NormalisationFailure (med brugervendt fejl)
 */
export async function normaliseJournalEntryInput(params: {
  companyId: string;
  lines: IncomingJournalLine[];
  currency: string | undefined | null;
  exchangeRate: number | string | undefined | null;
}): Promise<NormalisationSuccess | NormalisationFailure> {
  const { companyId } = params;
  const lines = params.lines;

  // ── 1) Currency + kurs ──
  const currency = typeof params.currency === 'string' && params.currency ? params.currency : 'DKK';
  const parsedRate =
    currency !== 'DKK' &&
    params.exchangeRate !== undefined &&
    params.exchangeRate !== null &&
    params.exchangeRate !== ''
      ? Number(params.exchangeRate)
      : null;
  if (currency !== 'DKK' && (parsedRate === null || !isFinite(parsedRate) || parsedRate <= 0)) {
    return {
      ok: false,
      error:
        'Valuta ' + currency + " kræver en gyldig kurs (fremmed valuta → DKK). / Currency " + currency + ' requires a valid exchange rate.',
    };
  }

  // ── 2) Balance i indtastet valuta (brugerens egen afstemning) ──
  const enteredTotalDebit = r2(lines.reduce((s, l) => s + (Number(l.debit) || 0), 0));
  const enteredTotalCredit = r2(lines.reduce((s, l) => s + (Number(l.credit) || 0), 0));
  if (Math.abs(enteredTotalDebit - enteredTotalCredit) > 0.005) {
    return {
      ok: false,
      error:
        `Journalposten er ikke i balance. Debet i alt: ${enteredTotalDebit}, Kredit i alt: ${enteredTotalCredit}. / Journal entry is not balanced. Total debit: ${enteredTotalDebit}, Total credit: ${enteredTotalCredit}.`,
    };
  }

  // ── 3) Resolve momskoder (intern / custom / NONE) ──
  const customVatCodesUsed: NormalisationSuccess['customVatCodesUsed'] = [];
  const resolvedCodes = new Map<string, { stored: VATCode | null; rate: number; isCustom: boolean; originalCode?: string; customName?: string }>();
  for (const line of lines) {
    const code = line.vatCode ?? null;
    const key = code ?? '__null__';
    if (!resolvedCodes.has(key)) {
      const resolved = await resolveVatCodeForPosting(companyId, code);
      if (!resolved) {
        return {
          ok: false,
          error:
            `Ukendt momskode "${code}". Vælg en gyldig kode eller opret den under Kontoplan → Momskoder. / Unknown VAT code "${code}".`,
        };
      }
      resolvedCodes.set(key, resolved);
      if (resolved.isCustom && resolved.originalCode) {
        customVatCodesUsed.push({
          originalCode: resolved.originalCode,
          storedCode: resolved.stored as VATCode,
          rate: resolved.rate,
          name: resolved.customName,
        });
      }
    }
  }

  // ── 4) Konverter til DKK (H2 fix) ──
  // Kursen multipliceres på ALLE linjer — beløbene i DB er altid i DKK,
  // mens valuta + kurs gemmes på JournalEntry for sporbarhed og visning.
  const multiplier =
    currency !== 'DKK' && parsedRate !== null && isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 1;

  const converted = lines.map((line) => {
    const resolved = resolvedCodes.get(line.vatCode ?? '__null__')!;
    return {
      accountId: line.accountId,
      debit: r2((Number(line.debit) || 0) * multiplier),
      credit: r2((Number(line.credit) || 0) * multiplier),
      description: line.description?.trim() || null,
      vatCode: (resolved.stored as VATCode | null) ?? null,
      projectId: line.projectId ?? null,
    };
  });

  // Rest-cents-udjævning: afrunding pr. linje kan gøre debet ≠ kredit i DKK
  // (f.eks. 3 × 333,33 GBP). Juster den STØRSTE linje med differencen, så
  // dobbeltbogførings-invarianten (debet = kredit) holder præcist i DKK.
  const dkkTotalDebit = r2(converted.reduce((s, l) => s + l.debit, 0));
  const dkkTotalCredit = r2(converted.reduce((s, l) => s + l.credit, 0));
  const drift = r2(dkkTotalDebit - dkkTotalCredit);
  if (drift !== 0 && converted.length > 0) {
    // Find linjen med det største absolute beløb på OVERSKUDS-siden og træk
    // differencen fra den (eller læg til på modsatte side hvis underskud).
    let target = converted[0];
    let targetAmount = Math.max(target.debit, target.credit);
    for (const l of converted) {
      const amount = Math.max(l.debit, l.credit);
      if (amount > targetAmount) {
        target = l;
        targetAmount = amount;
      }
    }
    if (drift > 0 && target.debit >= drift) {
      target.debit = r2(target.debit - drift);
    } else if (drift < 0 && target.credit >= -drift) {
      target.credit = r2(target.credit + drift);
    }
  }

  const finalDebit = r2(converted.reduce((s, l) => s + l.debit, 0));
  const finalCredit = r2(converted.reduce((s, l) => s + l.credit, 0));

  return {
    ok: true,
    currency,
    exchangeRate: currency !== 'DKK' ? parsedRate : null,
    lines: converted,
    enteredTotalDebit,
    enteredTotalCredit,
    dkkTotalDebit: finalDebit,
    dkkTotalCredit: finalCredit,
    customVatCodesUsed,
  };
}

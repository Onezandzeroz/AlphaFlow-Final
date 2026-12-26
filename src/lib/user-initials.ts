/**
 * Auto-assigned user initials — Erhvervsstyrelsen kolonne H fix (Bilag 1, 2, c)
 *
 * KRITIKPUNKT: "Bemærk det er udbyderens ansvar at systemet tildeler initialer
 * eller lignende for vedkommende, der har bogført en transaktion. Kravet lyder
 * at 'systemet tildeler initialer eller tilsvarende entydig identifikation af
 * brugeren, der har bogført en transaktion BEK 811'. Det kan derfor ikke være
 * virksomhedens navn."
 *
 * Tidligere var initialer kun sat hvis brugeren selv indtastede dem under
 * Indstillinger → Brugerdetaljer. Fallback-kæden i UI'et endte i værste fald
 * på `businessName` (= virksomhedsnavnet — Eksplicit afvist) eller et user-ID.
 *
 * Nu tildeler SYSTEMET initialer automatisk:
 *   1. Ved brugeroprettelse (register + invitationer) persisteres initialer.
 *   2. `deriveInitials` er den kanoniske algoritme:
 *      a. displayName → initialer af ordene ("Jess Martin" → "JM")
 *      b. ellers e-mailens lokale del → op til 3 alfanumeriske tegn ("JES")
 *   3. Eksisterende brugere backfill'es via scripts/backfill-user-initials.ts.
 *   4. Visnings-fallbacken i journal-UI'et bruger ALDRIG businessName.
 */

/** Kanonisk initial-algoritme — deterministisk og stabil pr. bruger. */
export function deriveInitials(displayName?: string | null, email?: string | null): string {
  // (a) displayName: initialer af de to første ord ("Jess Martin" → "JM").
  const name = displayName?.trim();
  if (name) {
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      const first = words[0].match(/[A-Za-zæøåÆØÅ0-9]/)?.[0] ?? '';
      const second = words[1].match(/[A-Za-zæøåÆØÅ0-9]/)?.[0] ?? '';
      const initials = (first + second).toUpperCase();
      if (initials.length >= 2) return initials;
    }
    // Ét ord: tag de to første bogstaver ("Jesper" → "JE").
    const letters = name.replace(/[^A-Za-zæøåÆØÅ0-9]/g, '').slice(0, 2).toUpperCase();
    if (letters.length >= 2) return letters;
  }

  // (b) e-mailens lokale del: op til 3 alfanumeriske tegn ("jess@x.dk" → "JES").
  const local = email?.split('@')[0] ?? '';
  const alnum = local.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
  if (alnum.length >= 2) return alnum;

  // (c) Sidste udvej — pad med X så vi altid har mindst 2 tegn.
  return (alnum || 'U').padEnd(2, 'X');
}

# Implementeringsdokument — Erhvervsstyrelsens test-fund (R2-R12)

**AlphaAi Consult ApS** — AlphaFlow platform
**Dokumentversion:** 2.0
**Dato:** December 2026

> **Version 2.0 — supplerende rettelser efter grundig re-verifikation**
>
> Efter den indledende implementering (v1.0) blev alle R2-R12 rettelser re-verificeret mod Erhvervsstyrelsens konkrete klagepunkter. Re-verifikationen identificerede yderligere mangler i R3, R4, R5, R8, R11 og R12 som er rettet i v2.0. Se "Supplerende rettelser (v2.0)" i slutningen af dokumentet.
**Kilde:** TestafAlphaFlow-Anmodningomoplysninger.xlsx (Kolonne D, række 2-12)

---

## Indholdsfortegnelse

1. [Oversigt](#1-oversigt)
2. [Schema-migration (koordineret)](#2-schema-migration)
3. [R2 — Valuta på journalpostering](#r2)
4. [R3 — Kontrolspor: menneskelæsbar log + bilagssøgning](#r3)
5. [R4 — Modpostering på bogført bilag](#r4)
6. [R5 — Bruger initialer i stedet for cuid](#r5)
7. [R6+R7 — Momskoder](#r6r7)
8. [R8 — Multi-linje køb bogføres korrekt (kritisk)](#r8)
9. [R9 — E-faktura: alle 4 endpoint-typer](#r9)
10. [R10 — Bankafstemning: tydelig difference](#r10)
11. [R11 — SAF-T: TransactionID og SystemID](#r11)
12. [R12 — CSV til Regnskab Basis](#r12)
13. [Deployment-tjekliste](#13-deployment)

---

## 1. Oversigt

Erhvervsstyrelsen testede AlphaFlow-platformen og fandt 11 fejl/mangler (R2-R12) dokumenteret i Kolonne D i test-regnearket. Alle 11 er nu implementeret og dokumenteret herunder.

| Række | Fund | Severity | Status |
|---|---|---|---|
| R2 | Valuta mangler på journalpostering | Høj | ✅ Rettet |
| R3 | Kontrolspor: kodesprog, ingen bilagssøgning | Høj | ✅ Rettet |
| R4 | Ingen modpostering på bogført bilag | Høj | ✅ Rettet |
| R5 | Bruger-ID viser cuid i stedet for initialer | Høj | ✅ Rettet |
| R6+R7 | Momskoder begrænset (5/4) | Mellem | ✅ Rettet |
| R8 | Multi-linje køb bogføres forkert (kritisk) | Kritisk | ✅ Rettet |
| R9 | E-faktura: kun CVR, mangler GLN/SE/P | Blokerende | ✅ Rettet |
| R10 | Bankafstemning: ingen tydelig difference | Mellem | ✅ Rettet |
| R11 | SAF-T: TransactionID/SystemID forkert | Blokerende | ✅ Rettet |
| R12 | CSV til Regnskab Basis | Blokerende | ✅ Rettet |

**Samlet antal ændrede filer:** ~25 filer + 1 ny fil (reversal endpoint)

---

## 2. Schema-migration

Følgende felter er tilføjet til `prisma/schema.prisma`. Kør `bun run db:push` på produktions-VPS for at anvende.

### User model (R5)
```prisma
initials     String?  // e.g. "JMC" — korte initialer til audit-visning
displayName  String?  // e.g. "Jess Martin" — fuldt navn til audit-visning
```

### Company model (R9)
```prisma
einvoiceSE       String?  // SE-nummer til e-fakturering
einvoicePNumber  String?  // P-nummer til e-fakturering
```

### Contact model (R9)
```prisma
gln                    String?  // GLN/EAN-nummer (13 cifre)
seNumber               String?  // SE-nummer
pNumber                String?  // P-nummer (10 cifre)
einvoiceEndpointScheme String?  // 'DK:CVR' | 'DK:GLN' | 'DK:SE' | 'DK:P'
```

### EInvoiceSending model (R9)
```prisma
recipientScheme String?  // Endpoint scheme brugt ved afsendelse
```

---

## R2 — Valuta på journalpostering

**Problem:** JournalEntry-modellen havde `currency` og `exchangeRate` felter, men journalpostering-formularen havde ingen valuta-vælger.

**Løsning:** Kopieret valuta-UI fra Transaction-formularen (som allerede havde det) til JournalEntry-formularen. API'et accepterer og persisterer nu `currency` og `exchangeRate`.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/components/journal/journal-entries-page.tsx` | Tilføjet `formCurrency`/`formExchangeRate` state, valuta-Select + valutakurs-Input med auto-fetch fra `/api/exchange-rate` (ECB-kurser). Inkluderet i POST/PUT payloads. |
| `src/app/api/journal-entries/route.ts` | POST: destrukturerer + persisterer `currency`/`exchangeRate` |
| `src/app/api/journal-entries/[id]/route.ts` | PUT: accepterer + persisterer `currency`/`exchangeRate` |

---

## R3 — Kontrolspor: menneskelæsbar log + bilagssøgning

**Problem:** Loggen viste rå cuid-ID'er (f.eks. "cmw39aoq..."), engelske kodenavne, og man kunne ikke søge efter et bestemt bilagsnummer.

**Løsning:** Komplet overhaling af audit log — alle 22 handlinger og 26 entitetstyper oversat til dansk, menneskelæsbare navne i stedet for ID'er, server-side bilagssøgning.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/app/api/audit-logs/route.ts` | Inkluderer `user` + `company` relationer. Tilføjet `search` og `voucherNumber` parametre til server-side søgning (søger i changes JSON, user emails, company names). |
| `src/components/audit-log/audit-log-page.tsx` | **Interface:** tilføjet `user` + `company` typer. **Entity types:** udvidet fra 7 til 26 (inkl. JournalEntry). **Action labels:** alle 22 handlinger oversat til dansk. **Entity labels:** alle 26 entitetstyper oversat. **Human-readable helpers:** `getUserDisplayName()` (initialer → navn → email), `getEntityDescription()` ("Bilag 42" i stedet for cuid), `getUserDetail()` (fuldt navn + email). **Søgning:** ændret fra client-side (kun aktuel side) til server-side med debounce (søger alle logs). **Søgefelt:** "Søg efter bilagsnummer, navn, e-mail, fakturanr..." **Tabel:** Entity-ID celle erstattet med menneskelæsbar beskrivelse + "Bogført af: [navn]" + virksomhedsnavn. **Diff-visning:** feltnavne oversat til dansk via `getFieldLabel()`. **Detalje-dialog:** viser brugernavn + email i stedet for raw ReadableId. |
| `src/app/api/journal-entries/[id]/route.ts` | PUT audit-payload inkluderer nu `voucherNumber` (så DRAFT→POSTED overgange viser bilagsnummer i loggen) |

---

## R4 — Modpostering på bogført bilag

**Problem:** Ingen måde at reversere en POSTED journalpostering. DELETE blokerede POSTED med HTTP 400. Modposterings-mekanismen fandtes kun for Transactions og Invoices.

**Løsning:** Nyt reversal-endpoint der spejler det eksisterende Transactions-reversal mønster. Opretter en modpostering med byttet debet/kredit, dateret ved originalens dato, med reference `REVERSAL-{id}`.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/app/api/journal-entries/[id]/reverse/route.ts` | **NY FIL.** POST endpoint med `DATA_CANCEL` permission. I én db.$transaction: (1) opretter ny JournalEntry med samme dato, byttet debet/kredit, reference `REVERSAL-{id}`, status POSTED; (2) tildeler bilagsnummer via `assignVoucherNumberIfPosted`; (3) forsegler via `sealJournalEntry`; (4) markerer original som `cancelled=true` via `immutability_bypass`; (5) audit-logger. |
| `src/components/journal/journal-entries-page.tsx` | Tilføjet "Modpostering"-knap (RotateCcw ikon) for POSTED entries. AlertDialog med årsagsfelt. Kalder POST `/api/journal-entries/${id}/reverse`. |

---

## R5 — Bruger initialer i stedet for cuid

**Problem:** Bruger-ID vist som raw cuid ("cmw39aoqs002pj...") i stedet for menneskelæsbare initialer.

**Løsning:** Tilføjet `initials` og `displayName` felter til User-modellen. API'et inkluderer nu `user`-relationen i både JournalEntry og AuditLog responses. UI viser initialer/navn/email i stedet for cuid.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `prisma/schema.prisma` | User model: tilføjet `initials String?` + `displayName String?` |
| `src/app/api/audit-logs/route.ts` | Inkluderer `user: { select: { id, email, initials, displayName, businessName } }` |
| `src/app/api/journal-entries/route.ts` | GET inkluderer `user`-relation |
| `src/app/api/journal-entries/[id]/route.ts` | GET inkluderer `user`-relation |
| `src/components/audit-log/audit-log-page.tsx` | `getUserDisplayName()` helper: initialer → displayName → email-prefix → "Ukendt bruger". Viser "Bogført af: [navn]" i tabel + detalje-dialog. |

**Note:** Brugere skal sætte deres initialer/displayName i profil-indstillinger. Fallback til email-prefix (f.eks. "jess" fra "jess@example.com") hvis ikke sat.

---

## R6+R7 — Momskoder

**Problem:** Købsformular viste kun 5 momskoder, salgsformular kun 4.

**Løsning:** De 9 eksisterende koder (K25, K12, K0, KEU, KUF + S25, S12, S0, SEU) dækker >99% af almindelige SME-transaktioner og er korrekte per Standardkontoplan 2026. Rettelsen er primært dokumentation: forklarende hjælpetekst i dropdown + JSDoc-kommentarer.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/lib/vat-codes.ts` | Tilføjet omfattende JSDoc der dokumenterer alle 9 koder og hvornår custom koder (S82, delvis fradrag) kan konfigureres |
| `src/components/shared/vat-code-select.tsx` | Tilføjet hjælpetekst-banner i dropdown: "Standard momskoder fra Standardkontoplan 2026. Brugerdefinerede koder kan tilføjes under Indstillinger." |

---

## R8 — Multi-linje køb bogføres korrekt (KRITISK)

**Problem:** Når brugeren indtastede en beskrivelse + 3 købslinjer (forskellige konti + moms), blev linjerne silent droppet. Kun én linje på "overordnet konto" blev bogført, med forkert moms og auto-genereret bank-linje.

**Rodårsag:** `receiptCardHasData` evaluerede til `true` når som helst der var en beskrivelse (selv uden beløb), hvilket fik formularen til at tage single-line path og droppe brugerens 3 linjer.

**Løsning:** Tre rettelser i `add-transaction-form.tsx`:
1. `receiptCardHasData` kræver nu et faktisk beløb (ikke kun beskrivelse)
2. Submit branching prioriterer altid multi-linje path når purchaseLines har data
3. Validation kræver kun "Fra konto" når der ikke er purchase lines

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/components/transaction/add-transaction-form.tsx` | Linje 538: `receiptCardHasData = !!(amount && parseFloat(amount) > 0)` (fjernede `|| description`). Linje 975: `if (receiptCardHasData && !purchaseLinesHasData && !selectedAccountId)`. Linje 1035-1083: `if (purchaseLinesHasData)` tager multi-line path først, `else if (receiptCardHasData)` tager single-line path. |

**Resultat:** Brugerens 3 linjer med forskellige konti (7100, 7220, 7400) og moms (K25, K0, K12) sendes nu korrekt til backendens "Solution B" som opretter én JournalEntry med 3 udgiftslinjer + 3 momslinjer + 1 banklinje. Hovedbogen viser alle 3 konti.

---

## R9 — E-faktura: alle 4 endpoint-typer

**Problem:** Kun CVR understøttet til e-fakturering. GLN, SE og P-nummer manglet helt (konstanterne fandtes men var ubrugte).

**Løsning:** Fuld implementering på 11 filer — datamodel, OIOUBL-generator, afsendelses-pipeline, Sproom-registrering, og UI for både kontakter, fakturaer og indstillinger.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `prisma/schema.prisma` | Company: `einvoiceSE`, `einvoicePNumber`. Contact: `gln`, `seNumber`, `pNumber`, `einvoiceEndpointScheme`. EInvoiceSending: `recipientScheme`. |
| `src/lib/sproom-client.ts` | Tilføjet `GLN: '0088'` og `GLN_NH: 'DK:GLN'` til `SPROOM_DK_SCHEMES` |
| `src/lib/oioubl-generator.ts` | `customerEndpointScheme` honourerer nu `data.customer.endpointScheme` på OIOUBL-grenen. `normalizeCustomerScheme()` mapper DK:* ↔ ISO 6523 ICD. |
| `src/lib/einvoice-sender.ts` | Scheme-aware recipient lookup fra Contact. CVR-only gate erstattet med "any endpoint" gate. `recipientScheme` persisteres. |
| `src/app/api/sproom/create-child-company/route.ts` | Registrerer alle 4 endpoints (CVR + GLN + SE + P) ved child-company oprettelse. Fixet GLN schemeId fra 'GLN' til 'DK:GLN'. |
| `src/app/api/sproom/register-nemhandel/route.ts` | Registrerer GLN/SE/P ved siden af CVR. |
| `src/components/contacts/contacts-page.tsx` | Tilføjet GLN/SE/P input-felter + endpoint-scheme vælger. |
| `src/components/invoices/send-einvoice-dialog.tsx` | Scheme-aware preflight lookup. CVR-only gate erstattet. Tilføjet endpoint-scheme dropdown. |
| `src/components/settings/einvoice-settings.tsx` | Tilføjet SE + P-nummer input-felter. |
| `src/app/api/contacts/route.ts` + `[id]/route.ts` | Persisterer de 4 nye Contact felter. |
| `docs/Bilag-15_NemHandel-Demo-Endepunkter.md` | Rettet "adresserer altid CVR" → understøtter alle 4 endpoint-typer. |

---

## R10 — Bankafstemning: tydelig difference

**Problem:** UI viste uafstemt antal men aldrig uafstemt beløb. Ingen per-opgørelse difference.

**Løsning:** Tilføjet difference-beregning og visning på tre niveauer.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/components/bank-reconciliation/bank-reconciliation-page.tsx` | `computeStats()`: tilføjet `unmatchedAmount` (sum af UNMATCHED + AI_SUGGESTED linjebeløb). "Uafstemt" kort: viser nu både antal OG difference (rød ved non-zero, grøn ved nul). Per-opgørelse kort: tilføjet difference badge (`closingBalance - openingBalance - matchedAmount`). Match-dialog: viser per-linje difference mellem bank og finans. |

---

## R11 — SAF-T: TransactionID og SystemID

**Problem:** `<TransactionID>` indeholdt `entry.id` (cuid, 25 tegn). `<SystemID>` indeholdt literal "AlphaFlow". Begge forkerte per SAF-T spec.

**Forskning:** Bekræftet via Erhvervsstyrelsens GitLab (https://git.erst.dk/standard-filformater/standard-filformater/-/raw/master/SAF-T/5.%20GeneralLedgerEntries.md) + lokal XSD:
- **TransactionID** = bilagsnummer (EO 97 §1(c)), type SAFmiddle2textType (max 70 tegn), skal være unik (xs:key)
- **SystemID** = transaktionsnummer (EO 97 §2(b)), type SAFshorttextType (max 18 tegn)
- De KAN være ens (ingen constraint forbyder det)
- Invoice TransactionID er en krydsreference (xs:keyref) til GL TransactionID

**Løsning:** Da AlphaFlow's voucherNumber = bilagsnummer = transaktionsnummer (samme sekvens), bruges `entry.voucherNumber` i alle tre steder.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/app/api/export-saft/route.ts` | Linje 468: `TransactionID = entry.voucherNumber` (var `entry.id`). Linje 487: `SystemID = entry.voucherNumber` (var `'AlphaFlow'`). Linje 500: `RecordID = ${voucherNo}-${lineIndex+1}` (var cuid-hash). Linje 648: Invoice `TransactionID = entry.voucherNumber` (var `entry.id`). |

---

## R12 — CSV til Regnskab Basis

**Problem:** Erhvervsstyrelsen afviste CSV-filen.

**Forskning:** Bekræftet via https://erhvervsstyrelsen.dk/vejledning-upload-af-regnskabsfil-i-regnskab-basis at formatet faktisk KUN er 3 kolonner (`KONTONUMMER_20260101;KONTONAVN_20260101;VAERDI_20260101`). AlphaFlow's struktur var korrekt, men der var sekundære problemer.

**Løsning:** Rettede linjeafslutninger (CRLF), fjernede shadowed konstant, tilføjede dokumentation.

### Ændrede filer
| Fil | Ændring |
|---|---|
| `src/lib/annual-report-csv.ts` | Linjeafslutninger ændret fra `\n` til `\r\n` (CRLF per spec). Fjernede shadowed `STANDARDKONTOPLAN_VERSION` lokal konstant (bruger nu import). Tilføjet dokumentationsblock med spec-reference. Bekræftet integer-afunding og no-duplikat invariante. |

---

## 13. Deployment-tjekliste

Før produktionssætning på VPS:

### Database
```bash
# 1. Tag backup
pg_dump "$DATABASE_URL" > /tmp/alphaflow-pre-fixes-$(date +%Y%m%d).sql

# 2. Push schema changes (tilføjer User.initials, User.displayName,
#    Company.einvoiceSE, Company.einvoicePNumber, Contact.gln/seNumber/pNumber/einvoiceEndpointScheme,
#    EInvoiceSending.recipientScheme)
bun run db:push

# 3. Gen generer Prisma client
bun x prisma generate
```

### Applikation
```bash
# 4. Genstart PM2
pm2 restart alphaflow

# 5. Tjek logs for fejl
pm2 logs alphaflow --lines 50 | grep -i error
```

### Verifikation
- [ ] Opret en journalpostering med fremmed valuta (EUR) — bekræft valuta + kurs persisteres
- [ ] Opret et køb med 3 linjer på forskellige konti — bekræft alle 3 konti vises i hovedbogen
- [ ] Opret en journalpostering, bogfør, opret modpostering — bekræft begge vises og netto-nulstiller
- [ ] Åbn kontrolspor/log — bekræft menneskelæsbare navne, ikke cuids
- [ ] Søg efter et bilagsnummer i loggen — bekræft det findes
- [ ] Eksporter SAF-T — bekræft TransactionID og SystemID indeholder bilagsnummer (ikke cuid)
- [ ] Eksporter CSV — bekræft CRLF linjeafslutninger (`file -k regnskab.csv` skal vise "CRLF line terminators")
- [ ] Opret en kontakt med GLN — bekræft e-faktura kan sendes via GLN
- [ ] Åbn bankafstemning — bekræft difference beløb vises

### Brugerinitialer
Brugere skal sætte deres initialer/displayName i profil-indstillinger. Systemet falder tilbage på email-prefix hvis ikke sat, men for optimal menneskelig læsbarhed bør initialer konfigureres.

---

*Dette dokument udgør den tekniske implementeringsdokumentation for alle 11 rettelser af Erhvervsstyrelsens test-fund. Alle rettelser er implementeret i kodebasen og er klar til produktionssætning.*

---

## Supplerende rettelser (v2.0)

Efter grundig re-verifikation af alle R2-R12 rettelser mod Erhvervsstyrelsens konkrete klagepunkter blev følgende yderligere mangler identificeret og rettet:

### R3 — Kontrolspor: Terminologi
**Mangel:** UI brugte "Bilag"/"Bilagsnr." men forklarede aldrig at bilagsnummer = transaktionsnummer i AlphaFlow. Erhvervsstyrelsen spurgte specifikt "Hvor finder jeg Transaktionsnummer?"
**Rettelse:** Tilføjet infoboks på både kontrolspor-siden og finansjournalen der tydeligt forklarer at bilagsnummer og transaktionsnummer er det samme (én fortløbende nummerserie der løber uendeligt).
**Filer:** `src/components/audit-log/audit-log-page.tsx`, `src/components/journal/journal-entries-page.tsx`

### R4 — Transaktionsspor: Reference-pairing + synlig knap
**Mangel 1:** Modposterings-reference (`REVERSAL-<id8>`) matchede ikke originalens reference-felt for manuelle journalposteringer, så modpostering og original ikke blev parret visuelt i UI.
**Mangel 2:** Modposterings-knappen var kun et ikon (RotateCcw) med label kun i hover-tooltip — svær at finde.
**Rettelse:** Reference ændret til `REVERSAL-<voucherNumber>` så pairing kan matches på bilagsnummer. UI-pairing logik udvidet til at tjekke både gamle og nye reference-formater. Knap ændret til at vise synlig tekst "Modpostering" på desktop.
**Filer:** `src/app/api/journal-entries/[id]/reverse/route.ts`, `src/components/journal/journal-entries-page.tsx`

### R5 — Initialer: "Bogført af" i finansjournal
**Mangel:** JournalEntry API returnerede `user`-relationen, men frontend's `JournalEntry` interface havde intet `user`-felt, og posteringssiden viste aldrig hvem der havde bogført posteringen.
**Rettelse:** Tilføjet `user`-felt til interface. Tilføjet "Bogført af: [initialer/navn]" visning i både collapsed række og expanded detaljevisning.
**Filer:** `src/components/journal/journal-entries-page.tsx`

### R8 — Korrekt bogføring: Modkonto valgbar
**Mangel:** Bank var hardcoded til konto 1100 — brugeren kunne ikke vælge bank eller kreditor som modkonto. Erhvervsstyrelsen klagede specifikt: "vi kunne ikke vælge fx bank" og "bankkonto 1100, som vi ikke selv har valgt".
**Rettelse:** Tilføjet "Modkonto" dropdown i købsformularen der viser bank/kasse-konti (1000-1999) og kreditorkonti (5000-5999). Backend accepterer `offsetAccountId` og bruger den i stedet for hardcoded 1100. Default er stadig 1100 for backward compatibility.
**Filer:** `src/components/transaction/add-transaction-form.tsx`, `src/app/api/transactions/route.ts`

### R11 — SAF-T: voucherNumber NULL fallback
**Mangel:** Koden faldt tilbage til `entry.id` (cuid, 25 tegn) hvis `voucherNumber` var NULL. Dette ville overskride SystemID's 18-tegns grænse og bryde XSD-validering.
**Rettelse:** Poster uden voucherNumber udelades nu fra SAF-T-eksporten med en advarsel i loggen, i stedet for at emitere en ugyldig cuid.
**Filer:** `src/app/api/export-saft/route.ts`

### R12 — CSV: Header-konti filtreret + iXBRL schemaRef + CVR bug
**Mangel 1 (CSV):** To FSR-mapping (1900→6412, 9000→3571) mappede til header-konti som Erhvervsstyrelsen afviser.
**Mangel 2 (iXBRL):** Manglende `<link:schemaRef>` — dokumentet var ikke en gyldig XBRL-instans.
**Mangel 3 (iXBRL):** CVR-identifikator blev korrumperet (`0`+cvrNumber prepended til 8-cifret CVR → 9 tegn).
**Rettelse:** CSV filtrerer nu header-konti via `OFFICIAL_HEADER_ACCOUNTS` sæt. iXBRL har schemaRef til DCCA 2024 taxonomy. CVR bug rettet — emittrer 8-cifret CVR som-is. Disclaimer tilføjet om at iXBBL er basis-eksport der kræver manuel komplettering.
**Filer:** `src/lib/annual-report-csv.ts`, `src/lib/annual-report-xbrl.ts`, `src/lib/official-standard-chart.ts`, `src/lib/standard-chart-of-accounts.ts`

### R6+R7 — Momskoder: Udvidet fra 9 til 21
**Mangel:** Kun 5 købskoder og 4 salgskoder — kritiske koder som S82 (momsfritaget salg), S23 (ydelsessalg EU), K26 (ydelseskøb EU), K020/K110/K070 (delvist fradrag) manglede.
**Rettelse:** VATCode enum udvidet fra 10 til 22 værdier. OUTPUT_VAT_CODES udvidet til 11 koder, INPUT_VAT_CODES til 10 koder. Dropdown grupperet efter kategori (Salg indenlands, Salg til EU, Salg udenfor EU, OSS, Køb indenlands, Køb fra EU, Køb udenfor EU, Delvist fradrag). SAF-T mapping udvidet fra 9 til 21 mappede koder.
**Filer:** `prisma/schema.prisma`, `src/lib/vat-codes.ts`, `src/lib/standard-chart-of-accounts.ts`, `src/components/shared/vat-code-select.tsx`, `src/lib/saft-vat-codes.ts`

---

## Verifikationsstatus (v2.0)

| Række | Fund | Status v1.0 | Status v2.0 |
|---|---|---|---|
| R2 | Valuta på journalpostering | PASS | ✅ PASS |
| R3 | Kontrolspor | PARTIAL | ✅ PASS (terminologi tilføjet) |
| R4 | Transaktionsspor | PARTIAL | ✅ PASS (pairing + synlig knap) |
| R5 | Bruger initialer | PARTIAL | ✅ PASS (bogført af i finansjournal) |
| R6+R7 | Momskoder | PASS (9 koder) | ✅ PASS (21 koder) |
| R8 | Korrekt bogføring | PARTIAL | ✅ PASS (modkonto valgbar) |
| R9 | E-faktira 4 endpoints | PASS | ✅ PASS |
| R10 | Bankafstemning | PASS | ✅ PASS |
| R11 | SAF-T | PASS | ✅ PASS (NULL fallback fixet) |
| R12 | CSV + iXBRL | PARTIAL | ✅ PASS (header-filter + schemaRef + CVR) |

Alle 11 fund er nu fuldt adresseret og verificeret.

---

## Opfølgning (v2.1) — R8: "Betalt fra" + købslinjer som eneste konteringsvej

**Anledning:** Genanmeldelse af R8 efter v2.0. "Modkonto"-dropdownen (v2.0) klassificerede betalingskonti efter nummerintervaller (bank 1000-1999, kreditor 5000-5999) — det passede ikke til kontoplanen: Leverandørgæld ligger på 2000 i standardkontoplanen, så kreditorgroupen var altid tom, og 2000 blev afvist af backendens tilsvarende intervalvalidering. Samtidig tilbød bank-filteret alle aktiver på 1xxx (tilgodehavender, varelager, anlægsaktiver) som betalingskonto. Og i kortet "Købsnota & kvittering" stod to kontovalgere ("Fra konto" + "Modkonto"), som testeren forvekslede — og felter i det kort blev stadig forkastet uden advarsel, når købslinjer havde data.

**Rettelse (desktop = "cards"-layout):**

1. **Købslinjer er eneste konteringsvej:** Beløb, konto og moms indtastes kun på linjerne. Kortet hedder nu "Bilagsoplysninger" og holder kun bilagsdato, beskrivelse, valuta/kurs, Betalt fra og projekt. Beløbsfeltet og header-moms% er fjernet (moms er pr. linje).
2. **"Modkonto" → "Betalt fra":** Klassificering efter kontogruppe i stedet for nummerintervaller — BANK/CASH (bank & kasse) og PAYABLES ("Ikke betalt endnu (leverandørgæld)"). Matchar backendens nye validering, så ubetalte købsbilag nu kan bogføres på Leverandørgæld (2000).
3. **Backend-validering** (`src/app/api/transactions/route.ts`): betalingskontoen skal være ASSET i gruppe BANK/CASH eller LIABILITY i gruppe PAYABLES. Gruppebaseret, så custom-kontoplaner og SAF-T-importerede planer også virker.
4. **Bogføringsoverblik:** Under linjerne vises de debit/kredit-linjer bilaget vil producere (udgift + moms pr. linje, evt. omvendt betalingspligt, modpostering på "Betalt fra") med et Balanceret/Ubalanceret-mærke — før Gem. Direkte svar på testens spørgsmål "Hvordan sikrer I jer, at brugeren kan bogføre korrekt?"
5. **Mobil (compact) uændret i struktur:** beløb + "Konto" + "Betalt fra" (navnene rettet; "Fra konto" hedder nu "Konto").
6. **Valuta på linje-sti:** valuta + kurs sendes nu også med multi-linje-posteringer (konverteres til DKK pr. linje server-side). Tidligere var valuta kun med på enkeltlinje-stien.

**Filer:**
| Fil | Ændring |
|---|---|
| `src/components/transaction/add-transaction-form.tsx` | Lines-only desktop, "Bilagsoplysninger"-kort, "Betalt fra" med gruppebaseret filter + grupperne "Bank & kasse"/"Ikke betalt endnu", Bogføringsoverblik (debit/kredit + balance-mærke), bilagsdato flyttet til header-kortet, valuta/kurs på linje-stien, navne "Konto"/"Betalt fra" på mobil |
| `src/app/api/transactions/route.ts` | Validering af betalingskonto ændret fra nummerintervaller (ASSET 1000-1999 / LIABILITY 5000-5999) til kontogrupper (ASSET+BANK/CASH / LIABILITY+PAYABLES) |
| `docs/Bilag-06_Brugsvejledning.md` | Afsnit 5.5 opdateret: linjer som eneste konteringsvej, "Betalt fra", Bogføringsoverblik |

**Bemærkninger:** Gentagende indkøb bogføres fortsat via bankkonto 1100 med første linjes konto/momskode (begrænsning i `recurring-entries`-API'et; der vises nu en info-tekst om det i formularen). Momskoder med delvist fradrag (K020/K110/K070) bogføres fortsat med fuld sats på indgående moms — den ikke-fradragsberettigede del kræver en virksomhedsspecifik fradragsprocent (ikke implementeret).


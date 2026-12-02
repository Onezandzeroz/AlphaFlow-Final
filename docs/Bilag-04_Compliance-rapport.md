# Compliance-rapport — AlphaFlow

---

## Forside

| Felt | Indhold |
|------|---------|
| **Dokumenttype** | Compliance-rapport til Erhvervsstyrelsen |
| **Systemnavn** | AlphaFlow (`alphaflow.dk`) — pakke-navn `alphaai-accounting` v1.0.0 |
| **Dokumentversion** | 3.6 |
| **Udarbejdet af** | AlphaAi Consult ApS (App Owner / dataansvarlig) |
| **Lovgrundlag** | Lov om bogføring (LOV nr. 700 af 24. maj 2022), Anmeldelsesbekendtgørelsen (BEK nr. 98 af 26. januar 2023), Kravbekendtgørelsen (BEK nr. 97 af 26. januar 2023), GDPR (forordning 2016/679), IT-sikkerhedsloven |
| **Formål** | Registrering/godkendelse som digitalt regnskabssystem hos Erhvervsstyrelsen |
| **Sprog** | Dansk |
| **Dokumentation** | Dette dokument dokumenterer platformens compliance-tilstand jf. Lov om bogføring, BEK 97/98 og GDPR. Alle oplysninger er verificerbare i kildekoden. |

**Seneste ændring (v3.6, Oktober 2026):** Opdateret for Erhvervsstyrelsen runde 2-svar — §2.5 (fortløbende bilagsnummerering), §2.3.1 (DELETE vs cancel/reverse), §2.4 (5-års+ bekræftelse), §2.1+§11.2 (SKAT SOAP/mTLS/WS-Security arkitektur).

---

## Indholdsfortegnelse

1. [Indledning](#1-indledning)
2. [Bogføringsloven-overholdelse](#2-bogføringsloven-overholdelse)
3. [GDPR-overholdelse](#3-gdpr-overholdelse)
4. [Adgangskontrol & identitet](#4-adgangskontrol--identitet)
5. [Kryptering](#5-kryptering)
6. [Audit & logning](#6-audit--logning)
7. [Multi-tenant isolation](#7-multi-tenant-isolation)
8. [Netværkssikkerhed](#8-netværkssikkerhed)
9. [Fil-upload sikkerhed](#9-fil-upload-sikkerhed)
10. [Sikkerhedsmæssige bemærkninger](#10-sikkerhedsmæssige-bemærkninger)
11. [Konklusion](#11-konklusion)

---

## 1. Indledning

### 1.1 Formål

Nærværende rapport er udarbejdet af AlphaAi Consult ApS med henblik på at dokumentere, i hvilket omfang AlphaFlow opfylder kravene i Lov om bogføring, Anmeldelsesbekendtgørelsen (BEK 98), Kravbekendtgørelsen (BEK 97) og GDPR med henblik på Erhvervsstyrelsens registrering/godkendelse af AlphaFlow som digitalt regnskabssystem.

Rapporten dokumenterer platformens compliance-tilstand med afsæt i den faktiske kodebase.

### 1.2 Anvendt lovgivning

| Lov / bekendtgørelse | Relevans for AlphaFlow |
|----------------------|------------------------|
| **Lov om bogføring** (LOV nr. 700 af 24. maj 2022) | Primær lovgivning for regnskabspligtige virksomheder — særligt § 3 (systemets egnethed), § 13 (sikring mod ødelæggelse/forvanskning), § 15 (krav til digitale bogføringssystemer). |
| **Anmeldelsesbekendtgørelsen** (BEK nr. 98 af 26. januar 2023) | Anmeldelse og registrering af digitale standard bogføringssystemer — herunder §8 (anmeldelseskrav) og §13 (it-sikkerhedsniveau). |
| **Kravbekendtgørelsen** (BEK nr. 97 af 26. januar 2023) | Krav til digitale standard bogføringssystemer — §3 (5-års opbevaring), §7 (backup), §8 stk. 4 (7 IT-sikkerhedshovedkrav: 1 netværkssikkerhed, 2 adgangsstyring, 3 leverandørstyring, 4 backup, 5 logning, 6 beredskab/reetablering, 7 databeskyttelse), Bilag 1 (bogføringskrav — herunder pkt 2.e uforanderlighed), Bilag 4 (automatiseringskrav). |
| **GDPR** (forordning 2016/679) | Personoplysningers sikkerhed og lovgrundlag for behandling — særligt art. 5, 6, 9, 17, 25, 30, 32, 33–35 og kapitel V (dataoverførsel til tredjelande). |
| **IT-sikkerhedsloven** (LBK nr. 603 af 30/05/2018) | Generelle krav til digital infrastruktur hos den dataansvarlige. |
| **SAF-T Financial DK v2.1** | Standardformat for udlevering af regnskabsdata til skattemyndigheder. |
| **Peppol BIS Billing 3.0 / OIOUBL** | Standard for elektronisk fakturering til offentlige myndigheder. |

### 1.3 Ansvarsområder

| Rolle | Ansvarlig | Bemærkning |
|------|-----------|------------|
| **Dataansvarlig** (controller) | AlphaAi Consult ApS | Definerer formål og midler for behandling af lejernes data. |
| **Databehandler** (processor) | AlphaAi Consult ApS (drift) | Drifter AlphaFlow på IONOS VPS (Tyskland/EU). |
| **Underbehandlere** | Neon (DB, USA-virksomhed, EU-datacentre), OpenRouter (USA — se kapitel V), Sproom (Danmark — e-faktura Access Point for Peppol + NemHandel), Tink (EU — Open Banking-bankdata ved aktiv integration; DPA med Tink indgås før produktion), Frisbii/Flatpay (Tyskland), SKAT/Virk (DK), CVR-registeret (DK). | Fulde fortegnelser i `Bilag-07_Databehandleraftale.md`. |
| **Systemansvarlig** | AlphaAi Consult ApS | Teknisk drift, sikkerhed, backup, vedligeholdelse. |
| **Revisor-tilgang** | Lejerens revisor via `AUDITOR`-rolle | Eksport af SAF-T, rapporter og audit-log. |

### 1.4 Platformens omfang

AlphaFlow er et cloud-baseret multi-tenant SaaS-regnskabssystem til små/mellemstore danske virksomheder. Kernefunktionalitet: dobbelt bogføring, FSR-baseret kontoplan, fakturering, e-fakturering (Peppol/NemHandel via Sproom), momsangivelse til SKAT, bank-integration (Tink Open Banking — reel integration; Demo-provider leverer syntetiske data), OCR-scanning af kvitteringer, AI-assistent (Hermes), SAF-T og årsrapport-eksport (CSV/iXBRL).

Teknisk stack: Next.js 16 (App Router), TypeScript 5, PostgreSQL på Neon (EU), Prisma ORM (45 modeller, 27 enums), Caddy reverse proxy på IONOS VPS, PM2 (6 apps: `alphaflow` + mini-services `tokenpay-access` :3100, `notification-ws` :3001, `hermes-agent` :3004, `scanner-service` :3005 (Python/FastAPI, OCR+VLM) og `knowledge-service` :3006 (RAG)). 176 API-route.ts-filer.

---

## 2. Bogføringsloven-overholdelse

### 2.1 § 3 — Systemets egnethed

Lov om bogføring § 3 stiller krav om, at regnskabssystemet skal være egnet til at sikre, at bogføringen kan ske i overensstemmelse med loven.

| Krav | Status | Implementering |
|------|--------|----------------|
| Dobbelt bogføring (debet/kredit) | ✅ Opfyldt | `JournalEntry` + `JournalEntryLine`-modeller (`prisma/schema.prisma`). Poster valideres til at balancere før bogføring. |
| Standard dansk kontoplan | ✅ Opfyldt | `Account`-model med `AccountType` (ASSET/LIABILITY/EQUITY/REVENUE/EXPENSE) og `AccountGroup` (22 FSR-grupper, der i praksis dækker FSR-standardens hovedkategorier). Standardkonti oprettes automatisk ved virksomhedsoprettelse. |
| Mapping til SKAT Fællesoffentlig Standardkontoplan | ✅ Opfyldt (AI-assisteret) | `StandardAccountMapping`-model + `buildAutoMapping` i `src/lib/standard-chart-of-accounts.ts` med en **4-fase AI-assisteret pipeline**: **Phase 0** — direkte opslag i `FSR_TO_OFFICIAL_MAPPING` (hårdkodet tabel med 64 standard AlphaFlow-konti → officielle 2026-kontonumre, valideret mod `OFFICIAL_STANDARD_CHART`) i `src/lib/fsr-official-mapping.ts`; **Phase 1** — `suggestStandardMapping` med validering mod `OFFICIAL_STANDARD_CHART` (afviser 0xxx legacy-numre); **Phase 2** — type/group-heuristikker for tilpassede konti; **Phase 3** — LLM (Hermes/OpenRouter) for semantisk mapping af tilpassede konti i `src/lib/ai-standard-mapping.ts`. Mapping-UI bruger nu den officielle 2026 Standardkontoplan (603 konti i `src/lib/official-standard-chart.ts` — **ikke** den gamle `PUBLIC_STANDARD_CHART` med kun 69 konti). UI: søgbar `StandardAccountCombobox` i `src/components/chart-of-accounts/standard-mapping-panel.tsx` der viser alle 603 konti (kun den officielle 2026-kontoplan — legacy 49-konti `PUBLIC_STANDARD_CHART` er helt fjernet, U-24 gennemført) med type-badges (EXPENSE, REVENUE, ASSET, LIABILITY, EQUITY, FINANCIAL, TAX, YEAR_END, STATISTICAL, INVENTORY). Auto-map-rute: `POST /api/accounts/standard-mapping/auto` kører alle 4 faser; AI-mappede konti markeres `mappingType='ai'` (lilla badge), heuristiske `mappingType='auto'`. |
| Automatisk momsberegning | ✅ Opfyldt | 22 momskoder (`VATCode`-enum) med automatisk kontering. Koderne dækker salg indenlands (S25, S12, S0, S82, S81), salg til EU (SEU, S23), salg udenfor EU (S41, S42), OSS (S62, S63), køb indenlands (K25, K12, K0, K020, K110, K070), køb fra EU (KEU, K26), køb udenfor EU (KUF, K46) samt NONE. Alle koder er mappet til Erhvervsstyrelsens officielle Momskoder-Bruttoliste (Standardkontoplan 2026) i SAF-T-eksporten. |
| Regnskabsperioder | ✅ Opfyldt | `FiscalPeriod`-model med `PeriodStatus` (OPEN/CLOSED) og låsning (`lockedAt`/`lockedBy`). |
| Fakturering | ✅ Opfyldt | `Invoice`-model med DRAFT/SENT/PAID/CANCELLED. PDF-generering. Kreditnotaer er fuldt implementeret: UI-knap, backend med `creditNotePrefix` (KRE-{år}-{seq}), spejlet bogføring, valgfrit `originalInvoiceId`, PDF og e-faktura som type 381 (kreditnota). OIOUBL-generatoren emitterer korrekt `<CreditNote>`-rodelement med `<cac:CreditNoteLine>`/`<cbc:CreditedQuantity>` og `<cac:BillingReference>` til originalfakturaen; send-pipelineen vælger 381/380 ud fra `documentType === 'CREDIT_NOTE'` (fallback: `creditNotePrefix` "KRE-"), så kreditnotaer understøttes i både NemHandel (OIOUBL 2.1) og Peppol BIS Billing 3.0. **Annullering af en faktura opretter automatisk en kreditnota** (`documentType='CREDIT_NOTE'`, `originalInvoiceId`, `issueDate = original.issueDate`) samt modposteringer (`REVERSAL-{invoiceNumber}`) med korrekt transaktionsdato — jf. afsnit 2.3.1. |
| E-fakturering (NemHandel/Peppol) | ✅ Opfyldt | **Sproom A/S** (dansk selskab, https://sproom.net) er AlphaFlows eneste e-invoicing Access Point og dækker **begge** netværk: Peppol (BIS Billing 3.0/UBL 2.1) og NemHandel (OIOUBL 2.1). Status: integreret — live mod Sproom staging (https://staging.sproom.net), produktionsklar via env-switch (https://sproom.net). Arkitektur: parent-auth (OAuth2 password grant) → child company pr. tenant (pr. CVR) → korttidstoken (impersonation, cachelagret) → registrering i begge netværk (POST /api/registrations/nemhandel + /api/registrations/peppol med Peppol participant verification) → raw XML-upload (POST /api/documents, Content-Type: application/octet-stream, auto-detektion af OIOUBL/BIS 3) → modtagelse via DocumentReceived-webhook (RSA-signaturverifikation, se afsnit 8.5) → safety-net pollers (Sproom-indbakke hver 5. min + Sproom-outbox hver 10. min i `src/instrumentation.ts`) med auto-retry af fejlede afsendelser via GET /api/documents/{id}/state. Idempotens via `X-Request-Id` request header; document-ID returneres i `X-Sproom-DocumentId` response header (201). NemHandel-tilmelding, MitID Erhverv-certifikat, AS4-transport, SMP/NHR-opslag, schema/schematron-validering og MLR/AR håndteres af Sproom som Access Point. Klient: `src/lib/sproom-client.ts`; aktive ruter: `/api/sproom/*` (create-child-company, register-nemhandel, peppol, register-webhook, webhook, webhook-status, participants, status, disconnect). Env: `SPROOM_API_URL` (default https://staging.sproom.net), `SPROOM_API_TOKEN`, `SPROOM_WEBHOOK_PUBLIC_KEY`, `SPROOM_WEBHOOK_REQUIRE_SIGNATURE` (sæt til `true` i produktion). **InvoiceResponse ved bogføring:** Når en modtaget Peppol BIS-faktura bogføres (POST action i `/api/invoices/received/[id]`), genereres en InvoiceResponse XML (UBL 2.1, namespace `InvoiceResponse-2.1`) med per-line OK-respons (`Posted to journal: {accountName}`) via `generateInvoiceResponse` i `src/lib/einvoice-response.ts`. **Vis XML:** `posted-einvoices-list.tsx` har en "Vis XML"-knap der åbner en dialog med både "Rå XML" (modtaget fra Sproom) og "Svar XML" (genereret InvoiceResponse/ApplicationResponse/MLR med badge). **Kanal-validering:** `/api/invoices/[id]/send-einvoice/route.ts` accepterer nu både korte aliases ('PEPPOL', 'OIOUBL') og fulde enum-værdier ('PEPPOL_BIS', 'NEMHANDEL_OIOUBL', 'SPROOM_AUTO'). **Realtime-notifikation:** `mini-services/notification-ws-service/index.ts` har ny `broadcastEInvoiceEvent` der emitter 'einvoice-event' til `company:<companyId>`-rummet (var tidligere forkert emit af 'data-changed', som frontenden ignorerede for e-faktura-toast) — sikrer at toast-notifikationer vises når e-fakturaer modtages. **Storecove-oprydning:** Tidligere `src/lib/storecove-client.ts` ruter under `/api/storecove/*` (webhook, participants, status, connect, create-legal-entity) er **fuldt fjernet** fra kodebasen. Tidligere Storecove-specifikke DB-felter er fjernet fra Prisma-schemaet (Sproom har egne ækvivalenter); e-faktura dokument-ID-felt er omdøbt til `sproomDocumentId`; e-faktura-kanal-enum er omdøbt til `SPROOM_AUTO`. Se `Bilag-16_Peppol-Testbed-Rapport.md`. |
| Momsangivelse til SKAT | ✅ Opfyldt (med begrænsning) | `src/lib/vat-submit.ts` + `src/lib/skat-soap-client.ts` + `src/lib/skat-ws-security.ts` + `src/lib/skat-keystore.ts`. Integrerer med Skattestyrelsens **RSU B2B Web Service Gateway (NemVirksomhed)** via 3 SOAP-services (`VirksomhedKalenderHent`, `ModtagMomsangivelseForeloebig`, `MomsangivelseKvitteringHent`) med **mutual TLS (mTLS)** med VOCES3 System (S1)-certifikat + **WS-Security** XML-DSig signatur over `<wsu:Timestamp>` + `<soap:Body>` + `<wsse:BinarySecurityToken>` (rsa-sha1, exclusive C14N, sha1 digest, DirectReference). Flow: AlphaFlow (RSU) indsender DRAFT → kunden godkender med MitID på TastSelv Erhverv → AlphaFlow henter kvitterings-PDF. **Kun momsangivelse** — ingen årsopgørelse, e-indkomst, AM-bidrag eller løn. Se `docs/SKAT-setup.md` for fuld teknisk dokumentation, og Bilag-12 Udbedringsplan U-8 for aftale-status. |
| Bank-integration | ⚠️ Delvist | `BankConnection`-model med krypterede tokens. **Tink er en reel integration** (PSD2 consent-flow virker); Nordea/Danske Bank/Jyske Bank er stubs (returnerer fejl); Demo-provider leverer syntetiske data. AI-assisteret bankafstemning er implementeret i produktion via OpenRouter i `src/lib/matching-engine.ts`. Tre-niveau matching: (1) regelbaseret eksakt, (2) fuzzy, (3) AI via OpenRouter med konfidens-score. AI-match ≥0,95 autoprogrammeres (MATCHED); 0,80–0,95 = AI_SUGGESTED (manuel godkendelse); <0,80 ignoreres. AI overstyrer aldrig automatisk bogførte posteringer uden godkendelse. |
| Fremmedvaluta | ✅ Opfyldt | Frankfurter API (ECB reference rates) i `src/lib/currency-utils.ts`. 1-times in-memory cache med stale fallback. DKK, EUR, USD, GBP, SEK, NOK. |

### 2.2 § 4 — Uforkortethed og beskyttelse mod uberettiget ændring

§ 4 kræver, at regnskabsmaterialet er uforkortet og beskyttet mod ændringer og svindel.

| Krav | Status | Implementering |
|------|--------|----------------|
| Komplet bogføring | ✅ Opfyldt | Alle erhvervsmæssige transaktioner bogføres via journalposter med linjer, bilagsreference, dato og konti. |
| Beskyttelse mod ændring | ✅ Opfyldt | Se BEK 97 Bilag 1 (bogføringskrav — uforanderlighed) og Lov om bogføring §13 (sikring mod ødelæggelse/forvanskning) nedenfor for 3-niveau immutability på audit-log. **Kryptografisk hash-chain på selve posteringerne** (`JournalEntry` og `Transaction`): se afsnit 2.10 for SHA-256 chain via `recordHash`/`previousHash` + DB-triggers der blokerer UPDATE/DELETE på forseglede rækker. Immutability håndhæves nu på **begge** niveauer: AuditLog + posteringernes egen hash-chain. |
| Sporing af ændringer | ✅ Opfyldt | AuditLog med before/after-changes, IP, User-Agent, tidsstempel. |

### 2.3 BEK 97 Bilag 1 / Lov om bogføring §13 — Uforanderlighed / uforkortethed (5-års opbevaring)

> **Note:** Lovkravet er "5 år" (jf. BEK 97 §3); platformens faktiske retention er **5 år+ (62 måneder = 5 år måneder margin for forskudte regnskabsperioder)** — se §2.4.

BEK 97 Bilag 1 (bogføringskrav — herunder pkt 2.e: "bogførte transaktioner ikke kan ændres, tilbagedateres eller slettes") og Lov om bogføring §13 (sikring mod ødelæggelse/forvanskning) stiller krav om, at regnskabsmaterialet kan dokumenteres som fuldstændigt, ægte og pålideligt, og at det ikke kan ændres eller slettes i opbevaringsperioden (5 år+ — jf. BEK 97 §3; platformens faktiske retention er 62 måneder = 5 år måneder margin for forskudte regnskabsperioder).

AlphaFlow implementerer en **3-niveau immutability-strategi** på AuditLog-tabellen:

| Niveau | Implementering | Fil / database-objekt |
|--------|----------------|------------------------|
| **1. Applikationsniveau** | `src/lib/audit.ts` eksporterer KUN CREATE-funktioner (`auditLog`, `auditCreate`, `auditUpdate`, `auditCancel`, `auditDeleteAttempt`, `auditAuth`). Ingen `update`/`delete`-funktion eksponeres fra modulet. | `src/lib/audit.ts` |
| **2. Databaseniveau** | PostgreSQL `BEFORE UPDATE` og `BEFORE DELETE` triggers på `AuditLog`-tabellen forhindrer mutation direkte i DB — selv af DBA. | `prisma/audit-immutability.sql` (triggere `prevent_audit_update`, `prevent_audit_delete`). Installerer via `scripts/apply-audit-immutability.ts` (idempotent). |
| **3. Cascade-beskyttelse** | Fremmednøgler fra `AuditLog` til `User` og `Company` bruger `onDelete: Restrict` — en bruger/virksomhed kan ikke slettes, så længe der findes AuditLog-poster. | `prisma/schema.prisma` |

**Soft-delete frem for hard-delete (BEK 97 Bilag 1 / Lov om bogføring §13 vs. GDPR art. 17):**

| Entitet | Sletningsmekanisme | Lovlig grund |
|---------|---------------------|--------------|
| **Brugerkonto** | Deaktivering via `/api/auth/delete-account` — sætter `User.deactivatedAt` og blokerer login. Data og audit-logs bevares. | BEK 97 §3 (5-års opbevaring) + Lov om bogføring §13 (sikring mod ødelæggelse/forvanskning) > GDPR art. 17(3)(c) undtagelse (retten til sletning gælder ikke, når behandling er nødvendig for at overholde en retlig forpligtelse). |
| **Konto (Account)** | Deaktivering, ikke sletning. | Kontoen kan refereres fra eksisterende posteringer og kan ikke fjernes. |
| **Journalposter (POSTED)** | Annulleres med modpostering + årsagsangivelse (status `CANCELLED`). Original post bevares. | Soft-delete via modpostering opfylder BEK 97 Bilag 1s princip om uforanderlighed. |
| **Fakturaer** | Annulleres med status `CANCELLED`, slettes ikke. | Samme princip. |

**Hvad der tidligere IKKE fandtes (nu udbedret — se afsnit 2.10):**

- ~~**Ingen kryptografisk hash-chain** på `JournalEntry` eller `Transaction`~~ → **Udbedret:** SHA-256 hash-chain med `recordHash`/`previousHash`/`hashedAt`-felter på begge modeller, sealing ved POSTED-transition, DB-triggers der blokerer UPDATE/DELETE på forseglede rækker, og auditor-endpoint `/api/journal-entries/verify-integrity`. Se afsnit 2.10 for detaljer.
- **Ingen separate `deletedAt`/`retentionUntil`-felter** på regnskabsmodeller — soft-delete markeres via status-felter (`CANCELLED`, `deactivatedAt`).

#### 2.3.1 DELETE-funktion vs. cancel/reverse (svar på Erhvervsstyrelsen kolonne I, række 3)

> **Note:** Erhvervsstyrelsen spurgte i runde 2: *"I dokumentationen har i en delete funktionen, men man får en fejl besked om at man skal lave en cancel eller reverse i stedet for. Hvordan fungerer disse funktioner?"* Nedenstående forklarer begge funktioner og deres forskel. Bilag-20b indeholder 4 skærmbilleder der visualiserer dem.

AlphaFlow har to adskilte funktioner: en `DELETE`-funktion der **kun virker på DRAFT-posteringer**, og en `cancel/reverse`-funktion der håndterer POSTED-posteringer via modpostering. Begge er i overensstemmelse med Bogføringsloven §§ 10-12.

| Funktion | Virker på | Hvad den gør | Fejl ved misbrug |
|----------|-----------|--------------|-------------------|
| **DELETE** (`DELETE /api/journal-entries/[id]`) | KUN `DRAFT` (status='DRAFT', `recordHash IS NULL`) | Sætter `cancelled=true`, `status='CANCELLED'`, `cancelReason=<reason>` — DRAFT-rækker er endnu ikke bogført, så de kan slettes uden at påvirke regnskabet. | Hvis forsøgt på POSTED → HTTP 400: **`"Only DRAFT journal entries can be cancelled"`** (filkilde: `src/app/api/journal-entries/[id]/route.ts`). |
| **cancel/reverse (transaktion)** (`DELETE /api/transactions/[id]` for POSTED transactions) | KUN POSTED (`status='POSTED'`, `recordHash IS NOT NULL`) | Sætter `Transaction.cancelled=true` + `cancelReason` (via `app.immutability_bypass` da rækken er forseglet) **OG** opretter en **ny modpostering** (JournalEntry) med byttet debet/kredit og reference `REVERSAL-TX-<id8>`. Original Transaction + original JournalEntry forbliver POSTED + synlige (markeret `cancelled=true`), modposteringen neutraliserer dem til netto 0 i alle rapporter. | Hvis forsøgt på allerede-annulleret → HTTP 400: `"Transaction is already cancelled"`. |
| **cancel/reverse (faktura)** (`DELETE /api/invoices?id=<id>`) | POSTED fakturaer (alle statuser undtagen CANCELLED) | Sætter `Invoice.cancelled=true` + `status='CANCELLED'` **OG** opretter automatisk en **kreditnota** (`Invoice` med `documentType='CREDIT_NOTE'`, `originalInvoiceId`, `creditNotePrefix`-nummerering `KRE-{år}-{seq}`) med spejlede negative beløb + `issueDate = originalInvoice.issueDate` (samme transaktionsdato — lander i rigtig periode) **OG** opretter reversal-JE'er (`REVERSAL-{invoiceNumber}`) med byttet debet/kredit på korrekt transaktionsdato. Kreditnotaen er det forbrugervendte dokument; reversal-JE'erne er den interne bogføringspostering. | Hvis forsøgt på allerede-annulleret → HTTP 404: `"Invoice not found or already cancelled"`. |

**Hvorfor DELETE-funktionen findes men er låst for POSTED:**

`DELETE`-endpointet eksisterer udelukkende for at tillade sletning af **DRAFT**-kladder (endnu ikke bogførte poster, hvor `voucherNumber = NULL` og `recordHash = NULL`). DRAFT-poster er ikke omfattet af Bogføringsloven §§ 10-12 og kan frit slettes uden at bryde kæden. For POSTED-poster afviser API'et kaldet med HTTP 400 + fejlmeddelelsen `"Only DRAFT journal entries can be cancelled"` — backend'en tjekker `existing.status !== 'DRAFT'` før nogen mutation (filkilde: `src/app/api/journal-entries/[id]/route.ts`). Dette er **API-niveau** beskyttelse; **DB-niveau** beskyttelse tilføjes af PostgreSQL-triggere i `prisma/journal-immutability.sql` (se afsnit 2.10.4) der fysisk blokerer `UPDATE`/`DELETE` på rækker hvor `recordHash IS NOT NULL` — selv af en DBA med direkte DB-adgang.

**Hvordan cancel/reverse fungerer ved transaktioner (modpostering med byttet debet/kredit, reference `REVERSAL-TX-<id8>`):**

Når en bruger annullerer en POSTED Transaction (`DELETE /api/transactions/[id]`), udfører backend'en følgende i en transaktion (`src/app/api/transactions/route.ts`):

1. **Marker original Transaction som annulleret** — `Transaction.cancelled = true` + `cancelReason = <reason>`. Da rækken er forseglet (`recordHash IS NOT NULL`), sættes `SET LOCAL app.immutability_bypass = 'true'` i transaktionen for at tillade den administrative flag-opdatering (beløbsfelter ændres IKKE — kun `cancelled`-flagget).
2. **Find original JournalEntry** — alle JournalEntries med reference `TX-<id8>` (hvor `<id8>` er de første 8 tegn af Transaction-ID'et).
3. **Opret en ny modpostering (REVERSAL)** — en ny JournalEntry med:
   - `date` = originalposteringens dato (IKKE dags dato) — sikrer at original og modpostering falder i samme regnskabsperiode og netto-nulstiller korrekt i alle rapporter
   - `description` = `"Annullering – <originalbeskrivelse>"`
   - `reference` = **`REVERSAL-TX-<id8>`** (f.eks. `REVERSAL-TX-abc12345`) — gør det muligt at parre original og modpostering programmatisk
   - `status = 'POSTED'` — modposteringen er en fuldt bogført post
   - Linjer = originalens linjer, men med **debet og kredit byttet om** (`debit: original.credit, credit: original.debit`) — så de to poster neutraliserer hinanden
   - Samme valuta, samme valutakurs, samme momskode pr. linje, samme projekt-tilknytning
4. **Marker original JournalEntry som annulleret** — `cancelled=true` + `cancelReason` via `immutability_bypass` (samme mønster som trin 1). Original-rækken forbliver fysisk i databasen med alle oprindelige beløb — slettes IKKE.
5. **Audit-log** — begge mutationer logges i AuditLog (`action: CANCEL`) med årsag, bruger, tidsstempel og IP.

**Resultat:** Originalposteringen + modposteringen er begge synlige i `/journal` (med grå baggrund og notice "Denne postering er annulleret — en modpostering har neutraliseret den (bogføringsloven §10-12)"), og i alle finansielle rapporter (hovedbog, P&L, balance, momsrapport, bankafstemning, ældeanalytics) netto-nulstiller de til 0.

**Hvordan cancel/reverse fungerer ved fakturaer (kreditnota + modpostering):**

Når en bruger annullerer en faktura (`DELETE /api/invoices?id=<id>`), udfører backend'en følgende (`src/app/api/invoices/route.ts`):

1. **Opret en kreditnota automatisk** — en ny `Invoice` med:
   - `documentType = 'CREDIT_NOTE'`
   - `originalInvoiceId = <original faktura ID>` — kobler kreditnotaen til den oprindelige faktura
   - `invoiceNumber = KRE-{år}-{seq}` (separat nummerserie via `creditNotePrefix` + `nextCreditNoteSequence`)
   - `issueDate = originalInvoice.issueDate` (samme transaktionsdato — lander i rigtig periode jf. bogføringslovens god praksis)
   - `lineItems` = spejlede negative beløb (quantity negativ, subtotal/vatTotal/total negative)
   - `customerName`, `customerAddress`, `customerCvr` osv. kopieres fra originalen
   - `status = 'SENT'` (kreditnotaen er bogført + aktiv)
   - `notes = "Automatisk kreditnota ved annullering af <original invoiceNumber>. Årsag: <reason>"`
2. **Marker original faktura som annulleret** — `cancelled=true` + `cancelReason=<reason>` + `status='CANCELLED'`.
3. **Find original JournalEntry('er)** — alle JournalEntries med reference `<invoiceNumber>` (accrual) eller `<invoiceNumber>-IND` (kassejournalpost hvis fakturaen var PAID).
4. **Opret reversal-JE'er (modposteringer)** — for hver original JE oprettes en ny JournalEntry med:
   - `date = originalJE.date` (originalens transaktionsdato — IKKE dags dato — sikrer at original og modpostering falder i samme regnskabsperiode)
   - `reference = REVERSAL-{invoiceNumber}` — kobler modposteringen til originalen
   - `status = 'POSTED'` — fuldt bogført post
   - Linjer = originalens linjer med **debet og kredit byttet om** — så de to poster neutraliserer hinanden
5. **Audit-log** — alle mutationer logges i AuditLog.

**Resultat:** Den oprindelige faktura forbliver synlig (markeret annulleret), kreditnotaen optræder som et separat dokument i faktura-listen (med reference til originalen), og reversal-JE'erne netto-nulstiller bogføringen i samme regnskabsperiode. Kreditnotaen kan desuden afsendes som OIOUBL/Peppol BIS e-faktura (type 381) hvis kunden skal have formel besked om annulleringen.

**Datohåndtering (transaktionsdato vs registreringsdato):**

- **Transaktionsdato** (`date`/`issueDate`): altid originalens dato — sikrer at annulleringen lander i samme regnskabsperiode som originalen (god praksis jf. bogføringsloven)
- **Registreringsdato** (`createdAt`): automatisk i dag (Prisma `@default(now())`) — dokumenterer hvornår annulleringen rent faktisk blev foretaget. Det er helt i orden at registreringsdatoen er senere end transaktionsdatoen.

**Filkilder:** `src/app/api/journal-entries/[id]/route.ts` (DELETE handler, — returnerer `"Only DRAFT journal entries can be cancelled"` for POSTED), `src/app/api/transactions/route.ts` (DELETE handler, — opretter `REVERSAL-TX-<id8>` modpostering), `src/lib/cancellation-grouping.ts` (parser `REVERSAL-TX-`-referencer til UI-parering), `src/lib/vat-utils.ts` (udelukker `REVERSAL-TX-`-referencer fra momsrapport).

**Tre-niveau uforanderlighed (API + DB-triggers + hash-chain) — opsummering:**

| Niveau | Hvad den beskytter mod | Filkilde |
|--------|------------------------|----------|
| **1. API-niveau** | Brugere der klikker "Slet" på POSTED-post via UI → HTTP 400 `"Only DRAFT journal entries can be cancelled"`. DRAFT-knappen vises slet ikke i UI for POSTED. | `src/app/api/journal-entries/[id]/route.ts` + `src/components/journal/journal-entries-page.tsx` (viser kun Slet-knap for DRAFT) |
| **2. DB-triggers** | Kompromitteret DB-forbindelse der forsøger `UPDATE`/`DELETE` direkte på POSTED-række → PostgreSQL trigger afviser med `ERROR: JournalEntry immutability violation: DELETE not permitted on POSTED entries (Bogføringsloven §10-12)`. | `prisma/journal-immutability.sql` (`prevent_journal_entry_update_sealed`, `prevent_journal_entry_delete_sealed`, `prevent_transaction_update_sealed`, `prevent_transaction_delete_sealed`) |
| **3. Hash-chain** | Hvis en angriber omgået trigger (f.eks. via `app.immutability_bypass`) og muterede en POSTED-række → ved næste `GET /api/journal-entries/verify-integrity` rekalkuleres hash fra aktuelle felter og sammenlignes med lagret `recordHash` — mismatch detekteres og rapporteres. | `src/lib/journal-hash-chain.ts` + `src/app/api/journal-entries/verify-integrity/route.ts` |

**Tilbagedateringsbeskyttelse (lukkede FiscalPeriods):**

For at forhindre tilbagedatering af POSTED-poster til lukkede perioder, kontrollerer API-ruterne `findClosedFiscalPeriod(companyId, entryDate)` før sealing. Hvis posteringens dato falder inden for en CLOSED `FiscalPeriod`, afvises anmodningen med HTTP 400 + bilingual fejlmeddelelse: *"Kan ikke bogføre i en lukket periode (YYYY-MM). / Cannot post to a closed fiscal period (YYYY-MM)."* DRAFT-journalposter må godt have dato i lukket periode (brugeren komponerer stadig) — kun POSTED blokeres. Se afsnit 2.10.3 for tekniske detaljer.

**Skærmbilleder (Bilag-20b):** 4 skærmbilleder der visualiserer uforanderlighed: (1A) API-fejl `"Only DRAFT journal entries can be cancelled"` fra curl, (1B) DB-trigger-fejl fra direkte `psql DELETE`, (2) modpostering med `REVERSAL-TX-<id8>`-reference i `/journal`, (3) kildekode for hash-chain + DB-triggers. Se `upload/Guide-Bilag-19a-20a-20b-20e.md` afsnit "BILAG 20b" for produktion.

### 2.4 BEK 97 §3 + §7 — Backup og opbevaring (5 år+) (udstedt i medfør af Lov om bogføring §15)

> **Bekræftelse (svar på Erhvervsstyrelsen kolonne I, række 4):** AlphaFlow bekræfter herved at systemet opbevarer **virksomhedens bogførte transaktioner og bilag i 5 år fra udgangen af det regnskabsår materialet vedrører**. Platformens faktiske retention er **5 år+ (62 måneder = 5 år måneder margin for forskudte regnskabsperioder)** via monthly backups. Opbevaringen **fortsætter uanset kundeforholdets ophør** — ved abonnementsophør deaktiveres kunden (ingen hard-delete), og backups opbevares i 5 år fra regnskabsårets udgang jf. Bogføringsloven §§ 10-12 og §15 (som har forrang over GDPR art. 17(3)(c)). Se Bilag-07 §8.1 + §8.6 for den fulde retention-politik og sletning-ved-ophør procedure.

BEK 97 §3 (5-års opbevaring) og §7 (backup) — udstedt i medfør af Lov om bogføring §15 — stiller krav om, at regnskabsmaterialet opbevares i mindst 5 år (platformen bevarer 5 år+ = 62 måneder, med 2 måneders margin for forskudte regnskabsperioder) og kan reproduceres i læsbar form.

| Komponent | Implementering | Fil / objekt |
|-----------|----------------|--------------|
| **Scheduler** | `node-cron` (process-intern, tidszone `Europe/Copenhagen`). **Bemærk:** backup-scheduleren kører i Next.js-processen — der er intet PM2-cron, crontab eller systemd-timer-lag. | `src/lib/backup-scheduler.ts` |
| **Cron-udtryk** | Hourly `5 * * * *`, Daily `15 2 * * *`, Weekly `30 3 * * 1`, Monthly `0 4 1 * *`, Cleanup `0 3 * * *`. | `src/lib/backup-scheduler.ts` |
| **Retention** | Hourly 24/25 timer, Daily 30/31 dage, Weekly 52/53 dage, Monthly 62 måneder (**5 år+ — opfylder BEK 97 §3 med margin for forskudte regnskabsperioder**), Manuel 999/90 dage. | `src/lib/backup-engine.ts` |
| **Backup-indhold** | ZIP pr. tenant + `manifest.json` v2 + SHA-256 checksum + AES-256-GCM `.zip.enc`. JSON-filer for: company, accounts, contacts, transactions, invoices, journal-entries, fiscal-periods, budgets, recurring-entries, bank-statements, bank-connections (uden tokens), received-invoices (inkl. rå XML), vat-submissions, einvoice-sendings, members. | `src/lib/backup-engine.ts` |
| **Integritet** | SHA-256 checksum beregnet streaming via `crypto.createHash('sha256')`, gemmes i `Backup.sha256`, verificeres ved restore. | `src/lib/backup-engine.ts`, `Backup`-model. |
| **Kryptering** | AES-256-GCM (`ENCRYPTION_KEY` 32 byte). Original ZIP slettes sikkert (`rmSync({force: true})`) efter kryptering. | `src/lib/crypto.ts` |
| **Lokation** | `Tenant-Backup/{companyName}/` på IONOS VPS (EU/Tyskland). | `src/lib/backup-engine.ts` |
| **Robusthed** | `CronExecution` DB-log, startup catch-up (kører missede cron-jobs ved genstart), retry 3× eksponentiel backoff, overlap-guard, pre-restore safety backup, atomisk gendannelse via DB-transaktioner. | `src/lib/backup-scheduler.ts`, `src/lib/backup-engine.ts` |
| **Defense-in-depth** | Neon PITR op til 7 dage (managed, ekstra lag). | `docs/Bilag-11_IT-sikkerhed-Neon-og-IONOS.md` |

**Begrænsninger:**

- Scheduleren er **process-intern** (node-cron i Next.js-processen). Hvis PM2-processen er nede, køres ingen backups. Startup catch-up afhjælper delvist dette ved at køre missede jobs ved genstart.
- Backup-lagring er på samme VPS som applikationen. Der er ikke implementeret automatisk off-site-replikering ud over Neon PITR (7 dage).

### 2.5 Fortløbende bilagsnummerering

> **Note:** Erhvervsstyrelsen har i runde 2 (kolonne I, række 2) bedt om uddybning af kravet: *"Når man anvender unikt ID skal man vise hvordan man sikrer fuldstændigheden. Altså hvordan sikre udbyderen at der ikke mangler et ID... transaktionsnummer skal være kontinuerligt løber uendeligt."* Nedenstående dokumenterer de 5 mekanismer der sikrer dette. Bilag-20a indeholder 3 skærmbilleder der visualiserer dem.

| Krav | Status | Implementering |
|------|--------|----------------|
| Fortløbende, unik bilagsnummerering | ✅ Opfyldt | `Company.journalPrefix` (default `"BIL"`) + `Company.nextJournalSequence` (default 1). Sekvensen inkrementeres atomisk ved bogføring. Filkilde: `prisma/schema.prisma`. |
| **(a) Kontinuerlig/uendelig nummerering** | ✅ Opfyldt | `Company.nextJournalSequence` er en monoton stigende `Int`-tæller der **aldrig nulstilles** — hverken ved regnskabsårs-skifte, tenant-restore eller manuelt. Tælleren fortsætter uendeligt (kun begrænset af PostgreSQLs `Int4` max = 2.147.483.647 ≈ 2,1 mia. bilag pr. tenant). Der er **ingen UI-knap** og **intet admin-endpoint** der kan nulstille tælleren — compliance-krav om fortløbende nummerering. Filkilde: `prisma/schema.prisma`, ingen `reset`/`setSequence`-rute findes i `src/app/api/company/*`. |
| **(b) Tælleren kan ikke nulstilles** | ✅ Opfyldt | Inkrementeringen sker atomisk i samme `db.$transaction` der opretter JournalEntry-rækken (`UPDATE "Company" SET "nextJournalSequence" = "nextJournalSequence" + 1 WHERE id = ... RETURNING ...` i `src/app/api/journal-entries/route.ts`). Selv hvis posting-transaktionen ruller tilbage (rollback), forbruger sekvensen nummeret — PostgreSQL's `nextval`-semantik forhindrer genbrug af et "forladt" nummer. Dette er bevidst: huller pga. rollbacks er sikrere end risikoen for nummer-genbrug. Filkilde: `src/app/api/journal-entries/route.ts` (POST) + `src/app/api/journal-entries/[id]/route.ts` (PUT, DRAFT→POSTED). |
| **(c) verify-numbering endpoint (totalGaps: 0)** | ✅ Opfyldt | `GET /api/journal-entries/verify-numbering` — revisor-endpoint der bekræfter fuldstændighed af bilagsnummereringen. Gennemgår alle POSTED JournalEntries pr. tenant og verificerer at nummerserien er **kontinuerlig på tværs af hele tenantens levetid** (ingen per-års gruppering, da sekvensen aldrig genstartes — jf. punkt (a)). Parser voucherNumber (understøtter både legacy `"BIL-2026-0042"` og nyt rent numerisk format `"42"`), uddrager sekvens-tallet og returnerer en global rapport med `minSeq`, `maxSeq`, `expectedCount`, `gaps`, `duplicates`, `outOfOrder` samt de samlede `totalGaps`, `totalDuplicates`, `totalOutOfOrder`. `yearDistribution` medfølger udelukkende informativt. **Forventet resultat ved korrekt drift:** `totalGaps: 0, totalDuplicates: 0, totalOutOfOrder: 0`. Endpointet er RBAC-beskyttet (`DATA_READ` — VIEWER+, ACCOUNTANT, ADMIN, OWNER, AUDITOR), rate-limited 2/min/user og audit-logger hver kørsel (`action: OVERSIGHT`, metadata `source: verify-numbering`). Filkilde: `src/app/api/journal-entries/verify-numbering/route.ts`. |
| **(c.1) Bilagsnummer = transaktionsnummer** | ✅ Opfyldt | Da `voucherNumber` (a) tildeles fuldt automatisk ved POSTED, (b) ikke kan ændres eller slettes af brugere (API + DB-triggere, jf. §2.3.1 + §2.10.4), (c) er entydigt pr. tenant (`@@unique`, punkt (d)), og (d) er kontinuerligt fra 1 og løber uendeligt uden genstart (punkt (a)), opfylder det **alle fire betingelser** i Erhvervsstyrelsens runde 3-spørgsmål (kolonne K, række 2) for at være det samme som transaktionsnummeret. AlphaFlow har derfor **ikke to separate nummerrækker** — bilagsnummeret ER transaktionsnummeret. Det interne `JournalEntry.id` (cuid) bruges udelukkende som primærnøgle/SaF-T `TransactionID` og er ikke menneskelæsbart eller sekventielt. Filkilde: `prisma/schema.prisma` (model JournalEntry), `src/lib/voucher-number.ts`. |
| **(d) @@unique constraint garanterer entydighed** | ✅ Opfyldt | `@@unique([companyId, voucherNumber])` på `JournalEntry`-modellen i `prisma/schema.prisma` — partial unique index der ekskluderer NULL (DRAFT-entries har `voucherNumber = NULL` og er ikke underlagt kravet). PostgreSQL implementerer via partial unique index med WHERE-klausul. To POSTED entries i samme tenant kan aldrig få samme voucherNumber — databasen afviser med `P2002 unique constraint violation` før commit. Filkilde: `prisma/schema.prisma` (kommentar refererer eksplicit til "Bogføringsloven §14 + BEK 97 Bilag 2, række 11"). |
| **(e) Skærmbilleder (Bilag-20a)** | ✅ Vedhæftet separat | Bilag-20a indeholder 3 skærmbilleder der visualiserer kravet: (1) posteringsoversigt i `/journal` med fortløbende voucherNumber ("bilag 1, 2, 3, ..."), (2) verify-numbering JSON-respons med `totalGaps: 0`, (3) DB-schema med `@@unique([companyId, voucherNumber])`-linjen. Se `upload/Guide-Bilag-19a-20a-20b-20e.md` afsnit "BILAG 20a" for produktion. |

> **Forskel på verify-numbering og verify-integrity:** `verify-numbering` (dette endpoint) tjekker **sekvens-integritet** — at der ikke er huller i numrene. `verify-integrity` (se afsnit 2.10.5) tjekker **hash-chain integritet** — at bilag ikke er blevet tamperet med. Begge endpoints er nødvendige for overholdelse af Bogføringsloven §14 + BEK 97 Bilag 2, række 11.

### 2.6 Regnskabsperiode-låsning

| Krav | Status | Implementering |
|------|--------|----------------|
| Periode-låsning forhindrer bogføring i lukkede perioder | ✅ Opfyldt | `FiscalPeriod` med `status: OPEN/CLOSED` og `lockedAt`/`lockedBy`-felter. Lukning kræver `PERIOD_CLOSE`-permission (OWNER, ADMIN, ACCOUNTANT). Genåbning kræver `PERIOD_OPEN` (OWNER, ADMIN). Alle handlinger logges i AuditLog. Filkilde: `prisma/schema.prisma`, `src/lib/rbac.ts`. |

### 2.7 SAF-T eksport

| Komponent | Implementering |
|-----------|----------------|
| API-rute | `GET /api/export-saft` |
| Format | SAF-T Financial DK v2.1 (XML) |
| Indhold | Header (virksomhedsoplysninger), MasterFiles (GeneralLedgerAccounts, TaxCodeTable, Customers), GeneralLedgerEntries (bogførte journalposter), SourceDocuments (salgsfakturaer), Totals. |
| Validering | `src/lib/saft-validator.ts` — 23+ valideringskontroller (obligatoriske felter, CVR-format, balanceverifikation, datoformat, momssatser mv.). |

### 2.8 Årsrapport (CSV/iXBRL)

| Format | Implementering | API-rute |
|--------|----------------|----------|
| Regnskab Basis (CSV) | `src/lib/annual-report-csv.ts` — **Erhvervsstyrelsen-compliant 3-kolonne format**: header `KONTONUMMER_20260101;KONTONAVN_20260101;VAERDI_20260101`, én linje pr. officiel 2026-standardkonto, semikolon-separator, UTF-8 BOM, heltalsbeløb (debet positiv, kredit negativ). FSR-konti mappes til officielle standardkontonumre via `FSR_TO_OFFICIAL_MAPPING`; blokerede klasse A-konti (37 specifikke konti jf. vejledning kap. 5) filtreres fra. Ingen sektionsheadere, sum-linjer eller tekst-intro/footer. | `GET /api/reports/annual-csv` |
| Regnskab Special (iXBRL) | `src/lib/annual-report-xbrl.ts` — Danish FSA taxonomy (DCCA namespace), `ix:nonFraction`-tagging. | `GET /api/reports/annual-xbrl` |

> **Regnskab Basis CSV — formatoverholdelse:** Filen overholder Erhvervsstyrelsens officielle vejledning (Version 3, opdateret 5. marts 2026 — https://erhvervsstyrelsen.dk/vejledning-upload-af-regnskabsfil-i-regnskab-basis): (1) header-række `KONTONUMMER_20260101;KONTONAVN_20260101;VAERDI_20260101`, (2) maksimalt 3 kolonner, (3) semikolon-separator, (4) UTF-8 encoding (med BOM), (5) værdier som heltal (ingen decimaler/tusindtalsseparator), (6) debet = positivt fortegn, kredit = negativt fortegn, (7) ingen sektionsheadere/sum-linjer/totaler/tekst-intro/footer, (8) blokerede klasse A-konti filtreret fra, (9) kontonumre fra den officielle 2026 Standardkontoplan (version 20260101, 603 konti).

> **Præcisering vedr. iXBRL-eksporten (Regnskab Special):** Eksporten er en **basis DCCA-taxonomy-eksport**, ikke en fuld dimensionel DCCA-indberetning. Kilde: `src/lib/annual-report-xbrl.ts` — DCCA namespace `http://xbrl.dcca.dk/dk-gaap/ci/2020-01-01`, 2 kontekster (`c1` instant pr. 31/12, `c2` duration 1/1–31/12), 1 unit (`iso4217:DKK`), og ca. **21 kerne-facts** fordelt på resultatopgørelse og balance. Outputtet indeholder IKKE dimensionelle facts (sektorer/segmenter), footnotes eller supplerende tabeller — filen kan derfor kræve manuel komplettering før endelig indsendelse til Erhvervsstyrelsen. CVR-identifikator med scheme `http://cvr.dk` (paddes til 9 cifre). Endpoint er RBAC-beskyttet (`REPORTS_EXPORT`).

### 2.9 Udbyderskift (eksport og import af bilag)

| Funktion | Implementering |
|----------|----------------|
| Tenant-eksport med filer | `POST /api/export-tenant` — GUID per eksport (`crypto.randomUUID`), format-version `alphaflow-portable-v2`, compliance-metadata (Bogføringsloven BEK 98, 5 år+ retention (62 måneder)), SHA-256 data-integrity checksum. |
| Eksport-historik | `GET /api/company/export-info` — total eksporter, seneste eksport, datavolumen, audit-entries med GUIDs og checksums. |
| SAF-T import (indlæsning af standardfil) | `POST /api/import-saft` — importerer en SAF-T Financial DK v2.1 XML-fil fra et tredjepartssystem (førstegangs overflytning til AlphaFlow). |
| Pre-flight (dry-run) | `POST /api/import-saft/dry-run` — parser filen, identificerer konflikter og umappede momskoder, og returnerer tenantens befolkningstilstand (`populatedTenant`). Ændrer ingen data. |
| §10-12 compliance-guard | `src/lib/tenant-import-guard.ts` — `getTenantPopulation` tæller eksisterende **POSTED** journalposter, forseglete transaktioner (`recordHash IS NOT NULL`) og lukkede regnskabsperioder (`status = 'CLOSED'`). Import **afvises med HTTP 409** (`TENANT_ALREADY_POPULATED`) hvis tenanten allerede indeholder bogførte data — FØR `app.immutability_bypass` aktiveres. |
| Audit-trail | Alle eksporter og import-forsøg logges uforanderligt i AuditLog. Blokerede import-forsøg på en befolket tenant logges som `DELETE_ATTEMPT` (tamper-evident via `prisma/audit-immutability.sql`). |

#### 2.9.1 §10-12-beskyttelse ved import (Bogføringsloven)

Import af en SAF-T-standardfil sletter al eksisterende tenant-data og genskaber dem fra filen. Fordi bogførte posteringer er uforanderlige per Bogføringsloven §10-12 ("bogførte transaktioner ikke kan ændres, tilbagedateres eller slettes"), er denne operation **kun tilladt som en førstegangs overflytning** i en tenant, der endnu ikke indeholder bogførte data.

`src/lib/tenant-import-guard.ts` håndhæver dette på applikationsniveauet: før `SET LOCAL app.immutability_bypass = 'true'` aktiveres i import-transaktionen, undersøger `getTenantPopulation` tenanten. Findes der blot én POSTED journalpost, én forseglet transaktion eller én lukket regnskabsperiode, afvises importen med HTTP 409, og database-triggerene i `prisma/journal-immutability.sql` forbliver fuldt aktive. Derved overholdes §10-12 på både applikations- og databaseniveau — eksisterende bogført data kan ikke overskrives.

DRAFT-journalposter (uden `recordHash`) er ikke omfattet af §10-12 og må slettes; en tenant, der kun indeholder kladder, kan derfor godt importere.

**Filkilder:** `src/lib/tenant-import-guard.ts`, `src/app/api/import-saft/route.ts`, `src/app/api/import-saft/dry-run/route.ts`, `src/components/exports/saft-import-section.tsx`.

### 2.10 Kryptografisk hash-chain på bogførte posteringer

**Opfylder:** Bilag 1, 2, e + Bilag 1, 4, a (Rows 11, 15 — BEK 97 Bilag 1: "bogførte transaktioner ikke kan ændres, tilbagedateres eller slettes").

Tidligere (se afsnit 2.2 og 2.3) blev immutability alene håndhævet via AuditLog + PostgreSQL-triggers på `AuditLog`-tabellen — ikke på selve posteringerne. Erhvervsstyrelsen bemærkede, at en kompromitteret DB-forbindelse teknisk set kunne mutere bogførte posteringer direkte i DB'en uden hash-detektion. Dette er nu udbedret med en fuld kryptografisk SHA-256 hash-chain på `JournalEntry` og `Transaction`.

#### 2.10.1 Design — SHA-256 chain via `previousHash`

Hver `JournalEntry` (med `status = 'POSTED'`) og hver `Transaction` bærer nu tre felter:

| Felt | Type | Beskrivelse |
|------|------|-------------|
| `recordHash` | `String?` | SHA-256 hash af posteringens kanoniske repræsentation (dato, beskrivelse, reference, bilagsnr, linjer) konkateneret med `previousHash`. NULL indtil posteringen bogføres. |
| `previousHash` | `String?` | Den forrige bogførte postering's `recordHash` — kædemarkør. NULL for den første postering i kæden. |
| `hashedAt` | `DateTime?` | Tidsstempel for hvornår hash'en blev beregnet (audit-spor). |

Kæden er per-tenant: hver virksomhed har sin egen uafhængige kæde. At gå kæden igjen lader en revisor detektere **enhver** mutation af en bogført postering (fordi rekalkulation af hash'en fra aktuelle DB-felter ikke matcher den lagrede `recordHash`) eller **omsortering/indsættelse** (fordi `previousHash` ikke matcher den forrige postering's `recordHash`).

Den kanoniske hash-input er deterministisk:

```
canonical = previousHash + '|' + ISO(date) + '|' + description + '|' + reference + '|' + voucherNumber + '|' +
            sorted(lines by accountId+debit+credit).map(l => accountId+':'+debit.toFixed(2)+':'+credit.toFixed(2)+':'+vatCode).join('||')
recordHash = SHA-256(canonical, UTF-8) → hex string
```

Beløb normaliseres til 2 decimaler (`100` og `100.00` hasher identisk). Linjer sorteres efter (accountId, debit, credit) så rækkefølge-omrokering ikke ændrer hash'en.

**Filkilder:** `src/lib/journal-hash-chain.ts` (computeEntryHash, computeTransactionHash, sealJournalEntry, sealTransaction, verifyJournalEntryIntegrity, verifyTenantChainIntegrity, findClosedFiscalPeriod). `prisma/schema.prisma` (Transaction) og 834-836 (JournalEntry).

#### 2.10.2 Sealing — når posteringen bogføres

Sealing (beregn + lagre hash) sker **inde i den samme `db.$transaction`** der sætter status til POSTED. Det betyder, at en ekstern DB-forbindelse aldrig kan observere en "POSTED men uforseglet" række — COMMIT gør begge synlige atomisk.

| Flow | Hvor sealing kaldes |
|------|---------------------|
| POST `/api/journal-entries` (status=POSTED direkte) | `sealJournalEntry` i `src/app/api/journal-entries/route.ts` |
| PUT `/api/journal-entries/[id]` (DRAFT→POSTED) | `sealJournalEntry` i `src/app/api/journal-entries/[id]/route.ts` |
| POST `/api/transactions` (PURCHASE → opretter parret JournalEntry POSTED) | `sealJournalEntry` i `src/app/api/transactions/route.ts` + `sealTransaction` |

**Filkilder:** `src/app/api/journal-entries/route.ts` (POST), `src/app/api/journal-entries/[id]/route.ts` (PUT), `src/app/api/transactions/route.ts` (POST).

#### 2.10.3 Tilbagedaterings-beskyttelse (lukkede perioder)

Før sealing kontrollerer API-ruterne, om posteringens dato falder inden for en **CLOSED** `FiscalPeriod`. Hvis ja, afvises anmodningen med HTTP 400 og en bilingual fejlmeddelelse:

> "Kan ikke bogføre i en lukket periode (YYYY-MM). / Cannot post to a closed fiscal period (YYYY-MM)."

| Rute | Hvor checken udføres |
|------|---------------------|
| POST `/api/journal-entries` (kun når `entryStatus === 'POSTED'`) | `findClosedFiscalPeriod` før `db.$transaction` |
| PUT `/api/journal-entries/[id]` (kun ved DRAFT→POSTED) | `findClosedFiscalPeriod` med ny dato eller eksisterende dato |
| POST `/api/transactions` (alle typer — Transaction oprettes altid final, og PURCHASE opretter POSTED JournalEntry) | `findClosedFiscalPeriod` før `db.$transaction` |

DRAFT-journalposter må godt have en dato i en lukket periode (brugeren komponerer stadig) — kun POSTED blokeres, fordi bogføring finaliserer posteringen i regnskabet.

**Filkilde:** `src/lib/journal-hash-chain.ts` — `findClosedFiscalPeriod(companyId, entryDate)`.

#### 2.10.4 Database-level immutability triggers

Selvom hash-chain'en detekterer mutation efter fact, forhindrer PostgreSQL-triggers direkte mutation af forseglede rækker. Trigger-designet:

| Trigger | Tabel | Betingelse for block | Undtagelse (allow) |
|---------|-------|----------------------|---------------------|
| `prevent_journal_entry_update_sealed` | `JournalEntry` | `OLD.status = 'POSTED' AND OLD.recordHash IS NOT NULL` | UPDATE hvor `OLD.status != 'POSTED'` (DRAFT-redigering) eller `OLD.recordHash IS NULL` (sealing-update i samme transaction) |
| `prevent_journal_entry_delete_sealed` | `JournalEntry` | `OLD.status = 'POSTED'` | DELETE af DRAFT-rækker tillades |
| `prevent_transaction_update_sealed` | `Transaction` | `OLD.recordHash IS NOT NULL` | Før sealing (kun i oprettelses-transaction) |
| `prevent_transaction_delete_sealed` | `Transaction` | `OLD.recordHash IS NOT NULL` | Unsealed transactions (sjældent — kun ved oprettelsesfejl) |

**Design-beslutning:** Triggeren tillader UPDATE på POSTED-rækker **mens** `recordHash IS NULL`. Dette vindue eksisterer kun inde i posting-transactionen (CREATE → assignVoucherNumber → sealJournalEntry → COMMIT). Udefra ses aldrig en "POSTED men uforseglet" række, fordi isolation-level READ COMMITTED (default) skjuler uforanskede transaktioner. Når først `recordHash` er sat (efter sealing-UPDATE), blokeres alle yderligere UPDATEs og DELETEs — selv af en DBA eller kompromitteret forbindelse.

**Undtagelse — `app.immutability_bypass`:** Triggerne har en enkelt dokumenteret undtagelse (se `prisma/journal-immutability.sql` + funktionen `_immutability_bypass_active`): en session kan sætte `SET LOCAL app.immutability_bypass = 'true'` for administrative operationer (demo-reset, tenant-restore, SAF-T-import). Denne session-variabel nulstilles automatisk ved COMMIT. For SAF-T-importen er bypassen **bevogtet af `src/lib/tenant-import-guard.ts`** (`getTenantPopulation`): importen afvises med HTTP 409 (`TENANT_ALREADY_POPULATED`), hvis tenanten allerede indeholder POSTED journalposter, forsegilede transaktioner eller lukkede regnskabsperioder — dvs. bypassen kan kun aktiveres i en tenant uden bogførte data, og §10-12 overholdes. Se afsnit 2.9.1.

**Deployment:** `psql $DATABASE_URL -f prisma/journal-immutability.sql` (idempotent — `CREATE OR REPLACE FUNCTION` + `DROP TRIGGER IF EXISTS`).

**Verifikation:**
```sql
SELECT tgname, tgrelid::regclass, tgtype
FROM pg_trigger
WHERE tgname IN ('prevent_journal_entry_update_sealed',
  'prevent_journal_entry_delete_sealed',
  'prevent_transaction_update_sealed',
  'prevent_transaction_delete_sealed');
-- Forventet: 4 rækker
```

**Filkilde:** `prisma/journal-immutability.sql`.

#### 2.10.5 Verifikations-endpoint for revisorer

Revisorer og brugere med `DATA_READ`-permission kan køre en fuld kæde-verifikation via:

```
GET /api/journal-entries/verify-integrity
```

Endpointet:
- Gennemgår alle POSTED journalposter for den aktive tenant, sorteret efter `hashedAt ASC`.
- For hver postering: (1) re-kalkulerer hash fra aktuelle DB-felter + forrige postering's `recordHash`, (2) sammenligner med den lagrede `recordHash`, (3) verificerer at `previousHash`-feltet matcher den forrige postering's `recordHash`.
- Returnerer en rapport: `{ totalChecked, valid, broken, brokenEntries: [{ entryId, voucherNumber, date, reason }] }`.
- Rate-limited 2/min/user (tung forespørgsel).
- Audit-logger selve verifikations-kørslen (action: `OVERSIGHT`, metadata: `type=hash_chain_verification` + resultater) — så der er et tamper-evident spor af HVIS kørte revisionen og HVORNÅR.

**Filkilde:** `src/app/api/journal-entries/verify-integrity/route.ts`.

#### 2.10.6 Compliance-opfyldelse

| Krav (Bilag 1, Row) | Opfyldt gennem |
|----------------------|----------------|
| Bilag 1, 2, e — "bogførte transaktioner ikke kan ændres" | SHA-256 hash-chain (recordHash/previousHash) + DB-triggers (prevent_*_update_sealed) |
| Bilag 1, 2, e — "tilbagedateres" | `findClosedFiscalPeriod` check i alle POSTED-ruter |
| Bilag 1, 2, e — "slettes" | DB-triggers (prevent_*_delete_sealed) + soft-delete via modpostering (status=CANCELLED) |
| Bilag 1, 4, a — detektering af mutation | `verifyTenantChainIntegrity` + `/api/journal-entries/verify-integrity` endpoint |

**Status:** ✅ Opfyldt (krav 11, 15 — Bogføringsloven §10-12, BEK 97 Bilag 1, 2, e).

---

## 3. GDPR-overholdelse

### 3.1 Persondata — overblik

AlphaFlow behandler persondata for følgende kategorier af registrerede: brugere (lejerens medarbejdere og revisorer), virksomheders kontaktpersoner (kunde-/leverandørkartotek) og modtagere af fakturaer.

**Modeller der indeholder persondata** (14 identificeret):

`User`, `Company`, `Contact`, `Invoice`, `ReceivedInvoice`, `EInvoiceSending`, `BankConnection`, `Backup`, `EmailLog`, `Invitation`, `ContactMessage`, `Session`, `AuditLog`, `KnowledgeDocument`/`AgentMessage`.

**Datakategorier:**

- Identitetsdata (navn, e-mail, telefon, adresse).
- Finansielle data (posteringer, fakturaer, momsangivelser).
- Adgangskoder (bcrypt-hashed).
- 2FA-secrets (AES-256-GCM-krypteret i DB).
- Bank-tokens (AES-256-GCM-krypteret i DB).
- IP-adresse og User-Agent (i AuditLog og Session).

### 3.2 Art. 5 — Principper for behandling

| Princip | Status | Implementering |
|---------|--------|----------------|
| Lovlighed, rimelighed, åbenhed | ✅ Opfyldt | Se art. 6 nedenfor. |
| Formålsbegrænsning | ✅ Opfyldt | Data behandles alene til bogførings-/regnskabsformål (kontrakt) og AI-assistance (særskilt samtykke). |
| **Data minimization** | ✅ Opfyldt (med særlig implementering) | `HermesAgent.dataAccessEnabled` er per-tenant opt-in (default `false`). Uden opt-in sendes KUN brugerens spørgsmål + statisk system-prompt til LLM — **ikke** tenant-specifikke finansielle data. |
| Nøjagtighed | ✅ Opfyldt | Brugerne kan rette egne data via app; CVR-data kan valideres mod CVR-registeret. |
| Opbevaringsbegrænsning | ⚠️ Delvist | Bogføringsdata: 5 år+ retention (62 måneder) via backup. E-mail/Session/AuditLog: ingen automatisk sletning efter fastsat periode — oprydning af udløbne sessions via `cleanupExpiredSessions`. |
| Integritet og fortrolighed | ✅ Opfyldt (med begrænsninger) | Se art. 32 nedenfor. |

### 3.3 Art. 6 — Lovgrundlag

| Behandling | Lovgrundlag | Dokumentation |
|------------|-------------|---------------|
| Bogføring af lejerens regnskab | **Art. 6(1)(b)** — kontrakt | Lejer indgår SaaS-aftale med AlphaAi Consult ApS. |
| Momsangivelse til SKAT | **Art. 6(1)(c)** — retlig forpligtelse | Bogføringsloven og momsloven. |
| Audit-logning og sikkerhed | **Art. 6(1)(f)** — legitime interesser | AlphaAis berettigede interesse i at sikre systemets integritet og opdage misbrug. |
| AI-assistent (Hermes) — chat med LLM | **Art. 6(1)(a)** — samtykke | Per-tenant opt-in via tenant-administrator-samtykke (se afsnit 3.10). Samtykket dækker (a) selve AI-brugen, (b) GDPR-risici ved USA-overførsel via OpenRouter, (c) non-deterministiske processer. `HermesAgent.dataAccessEnabled` er et særskilt per-tenant opt-in (default `false`) for data-adgang ud over selve AI-brugssamtykket. |
| AI-scanning af kvitteringer (OCR/VLM) | **Art. 6(1)(b)** — kontrakt (nødvendig for at levere tjenesten) | Billeder af kvitteringer sendes via OpenRouter til VLM (vision-language model) for struktureret udtræk. VLM-output er non-deterministisk og efterprøves af brugeren før bogføring (jf. Bilag-06_Brugsvejledning.md §11.3). |

### 3.4 Art. 9 — Særlige kategorier

| Krav | Status | Implementering |
|------|--------|----------------|
| Ingen behandling af særlige kategorier (CPR, sundhed, race, religion mv.) | ✅ Opfyldt | **Platformen har ingen CPR-felter** — kun CVR-numre. Bekræftet via grep i `prisma/schema.prisma` og `src/` (ingen `cpr`, `ssn`-felter). |

### 3.5 Art. 17 — Ret til sletning

| Krav | Status | Implementering |
|------|--------|----------------|
| Ret til sletning | ⚠️ Delvist opfyldt | Sletning af brugerkonto implementeret som **deaktivering** (`User.deactivatedAt`) — ikke hard-delete. |
| Undtagelse art. 17(3)(c) (retlig forpligtelse) | ✅ Aktiveret | BEK 97 §3 (5-års opbevaring) + Lov om bogføring §13 (sikring mod ødelæggelse) har forrang over GDPR art. 17. AlphaFlow har derfor valgt deaktivering frem for sletning. |
| Soft-delete af regnskabsposter | ✅ Opfyldt | Via modpostering (`JournalEntry.status = CANCELLED`). Original post bevares. |

### 3.6 Art. 25 — Privacy by design

| Krav | Status | Implementering |
|------|--------|----------------|
| Data minimization som standard | ✅ Opfyldt | `HermesAgent.dataAccessEnabled = false` som default. |
| Tenant-isolation | ✅ Opfyldt | `tenantFilter(ctx)` på alle databasekald; `companyId` per række på 32 modeller. |
| Role-based access control (min-tilgang) | ✅ Opfyldt | 5 roller permissions. Se afsnit 4. |
| Pseudonymisering hvor muligt | ⚠️ Delvist | Bank-tokens krypteret (ikke pseudonymiserede), bruger-ID bruges internt. |

### 3.7 Art. 30 — Behandlingsregister

| Krav | Status | Implementering |
|------|--------|----------------|
| Behandlingsaktivitetsoversigt | ✅ Henviser til eksternt dokument | Se `docs/Bilag-07_Databehandleraftale.md` for fuld fortegnelse over behandlingsaktiviteter, underbehandlere og datakategorier. |

### 3.8 Art. 32 — Sikkerhed for behandling

| Krav | Status | Implementering |
|------|--------|----------------|
| Kryptering i transit | ✅ Opfyldt | TLS 1.2/1.3 via Caddy, HSTS preload. `sslmode=require` til PostgreSQL (Neon). |
| Kryptering i hvile (følsomme data) | ✅ Opfyldt | AES-256-GCM for: bank-tokens, TOTP-secrets, backup-koder, backup-filer, `.tbkey`-proofs. Se afsnit 5. |
| Kryptering i hvile (øvrige persondata) | ⚠️ Delvist | **Advarsel:** Følgende persondata-felter opbevares **UKRYPTERET** i databasen og afhænger af DB-level sikkerhed (Neon TLS + eventuel disk-encryption hos udbyder): `Contact.email`, `Contact.phone`, `BankConnection.accountNumber`, `BankConnection.iban`, `Company.bankAccount`, `Company.bankRegistration`, `Company.address`, `Company.email`, `Company.phone`, `User.email`, `User.name`, modtagne fakturaers leverandør-data. |
| Adgangskontrol | ✅ Opfyldt | RBAC + multi-tenant isolation. Se afsnit 4 og 7. |
| Audit-trail | ✅ Opfyldt | Uforanderlig audit-log. Se afsnit 6. |
| Evaluering og effektivitet | ⚠️ Ikke formaliseret | Ingen regelmæssig sikkerhedsvurdering dokumenteret i platformen — afhænger af AlphaAis interne processer. |
| Pseudonymisering | ⚠️ Delvist | Se art. 25 ovenfor. |

**Sikkerhedsarkitektur — bemærkninger:**

| Foranstaltning | Beskrivelse |
|---------------|-------------|
| Content-Security-Policy (CSP) | CSP-Report-Only aktiv via `buildCspPolicy` i `next.config.ts`; enforce-mode klar. |
| Antivirus-scanning af uploads | ClamAV INSTREAM integreret i 3 upload-ruter med AuditLog-logging. |
| Key rotation / versioning | Keyring med version-prefixed ciphertext (`v{N}:iv:authTag:ciphertext`); `ENCRYPTION_KEY_PREVIOUS` + `CURRENT_KEY_VERSION`; migration/rollback-scripts. |
| Password minimum 6 tegn | |
| CSRF-beskyttelse | SameSite=Lax cookie + Bearer-token. |

### 3.9 Art. 33–34 — Notifikation ved persondataforstyrrelser

| Krav | Status | Implementering |
|------|--------|----------------|
| Notifikation til Datatilsynet inden 72 timer | ✅ Henviser til eksternt dokument | Se `docs/Bilag-09_Beredskabsplan.md` for beredskabsprocedure, 72-timers frist og kommunikationsplan. |
| Underretning af berørte registrerede | ✅ Henviser til eksternt dokument | Se `docs/Bilag-09_Beredskabsplan.md`. |
| Teknisk detektionsgrundlag | ⚠️ Delvist | AuditLog Logger auth-fejl (`LOGIN_FAILED`) og oversight-handlinger. Ingen dedikeret SIEM/IDS. |

### 3.10 Art. 35 — DPIA (Databeskyttelseskonsekvensvurdering)

| Krav | Status | Implementering |
|------|--------|----------------|
| DPIA for højrisikobehandling | ✅ Henviser til eksternt dokument | Se `docs/Bilag-08_Risikovurdering-DPIA.md` for DPIA inkl. AI-behandling (Hermes/OCR/VLM) og internationale dataoverførsler. |

**AI-specifikke risici i DPIA:**

AlphaFlows AI-funktioner (Hermes chat-LLM, knowledge-RAG embeddings, scanner VLM) udgør en højrisikobehandling jf. GDPR Art. 35(3)(b) (systematisk omfattende evaluering af personlige aspekter) og Art. 35(3)(d) (kombination af datasæt). Følgende AI-specifikke risici er identificeret og håndteres:

1. **GDPR-risici ved USA-overførsel** — Persondata sendes til OpenRouter, Inc. (USA) per GDPR kapitel V. Håndteres via DPA + SCC (Modul 2) + TIA (Bilag 14; TIA i Bilag 10 afsnit 5.1). Restrisiko: Mellem (amerikanske myndigheder kan kræve adgang per FISA 702/EO 12333/CLOUD Act).
2. **Non-deterministiske processer** — AI-output (chat-svar, kontoforslag, VLM-udtræk) er ikke deterministisk og kan indeholde fejl, unøjagtigheder eller "hallucinationer". Håndteres via: (a) bruger-advarsel og samtykke før Hermes-aktivering (Bilag 6 Bilag-06_Brugsvejledning.md §13.0), (b) VLM-output markeres "Kræver gennemsyn" ved lav konfidens (Bilag 6 §11.3), (c) AI-output overstyrer aldrig automatisk bogførte posteringer — brugeren confirmerer altid.
3. **Uautoriseret rådgivning** — AI kan give rådgivning der overskrider AlphaFlows formål (bogføringsassistent). Håndteres via system-prompt der begrænser Hermes til dansk bogføring/moms/skat, og advarsel om at Hermes ikke er professionel revisor (Bilag 6 §13.0 Advarsel 3).
4. **Samtykke-krav** — Hermes aktiveres per tenant af Owner/Admin (eller SuperDev) via en enable/disable-toggle. En separat dataadgang-toggle (`HermesAgent.dataAccessEnabled`, default false) styrer om tenant-specifikke finansielle data sendes til OpenRouter-LLM. Uden dataadgang sendes kun brugerspørgsmål + statisk system-prompt. Aktivering og dataadgang audit-logges (`action: UPDATE`).

Se også `docs/Bilag-08_Risikovurdering-DPIA.md` R-21 (AI non-determinisme) og R-13 (USA-dataoverførsel).

### 3.11 Kapitel V — Overførsel til tredjelande

AlphaFlow anvender én USA-baseret AI-underbehandler, der potentielt flytter persondata ud af EU:

| Underbehandler | Land | Formål | Data sendt | Lovgrundlag for overførsel |
|----------------|------|--------|------------|---------------------------|
| **OpenRouter, Inc.** | USA | Konsolideret AI-underbehandler — Hermes chat LLM, knowledge-service RAG-embeddings og scanner-service VLM (vision-language model) via én API-aftale. OpenRouter videresender anmodninger til relevante model-udbydere (f.eks. Anthropic, Meta, OpenAI) per GDPR Art. 28(4) — disse er OpenRouter's underbehandlere, ikke AlphaAi Consult ApS'. | (a) Brugerens spørgsmål + (ved opt-in) tenant-specifikke finansielle data (Hermes chat); (b) tekstuddrag fra lejeres dokumenter (kun hvis `HermesAgent.dataAccessEnabled = true` — embeddings); (c) billeder af kvitteringer/fakturaer uploadet af brugeren (scanner VLM). | Standardkontraktbestemmelser (SCC) + Transfer Impact Assessment (TIA). |

**Dokumentation:** Se `docs/Bilag-07_Databehandleraftale.md` for indgåede databehandleraftaler, SCC og TIA (Bilag 14 — konsolideret AI-DPA).

**Data minimization:** `HermesAgent.dataAccessEnabled` er per-tenant opt-in (default `false`). Uden opt-in sendes KUN brugerens spørgsmål + statisk system-prompt til LLM, **ikke** tenant-specifikke finansielle data.

**EU/EØS-baserede underbehandlere** (ingen dataoverførsel til tredjelande):

- **Neon, Inc.** — PostgreSQL-database. (US-virksomhed, men datacentre i Frankfurt + Amsterdam — EU/EEA). SOC 2 Type II-certificeret.
- **Sproom A/S** (Danmark) — e-faktura Access Point for både Peppol (BIS Billing 3.0) og NemHandel (OIOUBL 2.1). Dansk selskab — dataforarbejdning sker i Danmark/EU; ingen SCC nødvendig.
- **Frisbii/Flatpay** (Tyskland) — abonnementsbetaling.
- **IONOS** (Tyskland) — VPS-hosting og backup-lagring. C5 + IT-Grundschutz-certificeret.
- **SMTP-udbyder** (Simply/Brevo — EU).

---

## 4. Adgangskontrol & identitet

### 4.1 Autentificering

| Komponent | Implementering |
|-----------|----------------|
| Login-metode | E-mail + password (eneste login-metode). **Ingen MitID, ingen OAuth/SSO/SAML, ingen NextAuth** — egenudviklet session-system. |
| Password-hashing | `bcryptjs` med 12 salt-runder. `verifyPassword` understøtter legacy `simpleHash` med automatisk re-hash ved succesfuldt login (`needsRehash`). |
| Password-minimum | **6 tegn** (validering i `register` og `reset-password`). |
| Session | 256-bit token (`crypto.randomBytes(32).toString('hex')`). Cookie: `session`, `httpOnly: true`, `secure: isHttps` (auto-detected), `sameSite: 'lax'`, `path: /`, `maxAge: 7 dage`, sliding expiry (forlænges ved brug). IP + User-Agent logges på sesionsoprettelse. Bærer-token Authorization header understøttes for API-kald. |
| Session-invalidering | Ved logout (`destroySession`) og password-reset (`destroyAllUserSessions`). Udløbne sesioner ryddes op via `cleanupExpiredSessions`. |
| E-mail-verifikation | Påkrævet før login (undtagen SuperDev der auto-verificeres). Verification-token = `crypto.randomBytes(32).toString('hex')`. |
| Password-reset flow | `/api/auth/forgot-password`: rate-limit 1 pr. e-mail pr. 5 min, anti-enumeration (returnerer altid success), token = `crypto.randomBytes(32).toString('hex')`, 1 times udløb. `/api/auth/reset-password`: validerer token + udløb, hasher nyt password med bcrypt, invaliderer alle eksisterende sesioner. |
| 2FA / TOTP | RFC 6238 via `otplib` (SHA-1, 30 sek, 6 cifre, ±1 step tolerance). QR-kode via `qrcode`-biblioteket. 10 backup-koder (8 tegn, unambiguous chars), SHA-256+salt hashed, derefter AES-256-GCM krypteret som JSON-array. TOTP-secret: 160 bit (20 byte) base32, AES-256-GCM krypteret i DB (`twoFactorSecret`-felt). Per-user aktivering, tenant-wide krav via `/api/company/toggle-2fa` (`Company.twoFactorRequired`). SuperDev bypass. |

**2FA API-ruter:**

| Rute | Metode | Beskrivelse |
|------|--------|-------------|
| `/api/auth/2fa/setup` | POST | Genererer TOTP-secret + QR-kode, krypterer og lagrer (aktiverer IKKE endnu). |
| `/api/auth/2fa/activate` | POST | Verificerer TOTP-kode, aktiverer 2FA, returnerer backup-koder (vises én gang). |
| `/api/auth/2fa/disable` | POST | Verificerer TOTP-kode, rydder alle 2FA-felter. Blokeres hvis firma kræver 2FA. |
| `/api/auth/2fa/verify-login` | POST | Verificerer TOTP eller backup-kode (forbruger backup), opretter session. |
| `/api/auth/2fa/backup-codes` | GET/POST | Status / regenerering (med TOTP-verifikation). |
| `/api/auth/2fa/status` | GET | Status. |
| `/api/company/toggle-2fa` | POST | Tenant-niveau 2FA-krav med compliance-check. |

### 4.2 Rate-limiting (IP-throttling)

Implementeret i applikationslaget (`src/lib/rate-limit.ts`) — in-memory sliding window pr. key.

| Endpoint | Begrænsning | Key |
|----------|-------------|-----|
| Login | 5/min | IP |
| Register | 3/min | IP |
| Forgot-password | 1/5min | e-mail |
| 2FA setup | 5/min | user+IP |
| 2FA activate | 10/min | user+IP |
| 2FA verify-login | 10/min | IP |
| 2FA disable | 5/min | user+IP |
| Tenant toggle-2fa | 5/min | user+IP |

**Begrænsninger (vigtig åbenhed):**

- **In-memory rate-limiting** — tælere nulstilles ved server-restart. Ingen cross-instance koordinering.
- **Ingen account-lockout** — kun IP-baseret throttling. Et botnet med roterende IP'er kunne teoretisk set fortsætte brute-force.
- **Caddy `rate_limit` plugin er IKKE installeret** — konfigurationen i `Caddyfile` er udkommenteret.

### 4.3 Autorisation — RBAC

**5 roller** defineret i `prisma/schema.prisma` (enum `CompanyRole`) og `src/lib/rbac.ts`:

| Rolle | Niveau | Beskrivelse |
|-------|--------|-------------|
| **OWNER** | 5 | Fuld adgang inkl. virksomhedsoverdragelse, konto-sletning, rolleredigering. |
| **ADMIN** | 4 | Team-administration, bank-forbindelser, indstillinger. |
| **ACCOUNTANT** | 3 | Opret/rediger/annuller finans- og fakturaposter. |
| **VIEWER** | 2 | Skrivebeskyttet læseadgang. |
| **AUDITOR** | 1 | Rapport-eksport og SAF-T. |

**Særlige brugertyper:**

| Type | Implementering |
|------|----------------|
| **SuperDev (App Owner)** | `isSuperDev = true` for brugere med aktivt firma navn "AlphaAi". Promoteres via `/api/auth/promote-superdev`. Får alle features, bypasser 2FA og TokenPay, kan oversee andre tenants **read-only** (mutationer blokeres via `blockOversightMutation`). SuperDev-administrative endpoints (`/api/oversight/subscription`, `/api/oversight/trial`) forbliver kaldbare for abonnements- og trial-styring på tværs af tenants — dette er en bevidst App Owner-funktion, ikke en data-isolation. |
| **Demo-firma** | Delt demo-firma (CVR 41250313) med read-only for non-SuperDev. Mutationer blokeres via `requireNotDemoCompany`. |

**23 permissions** i 7 kategorier (`src/lib/rbac.ts`):

| Kategori | Permissions |
|----------|-------------|
| Company (4) | `COMPANY_VIEW_SETTINGS`, `COMPANY_EDIT_SETTINGS`, `COMPANY_TRANSFER_OWNERSHIP`, `COMPANY_DELETE` |
| Members (4) | `MEMBERS_VIEW`, `MEMBERS_INVITE`, `MEMBERS_REMOVE`, `MEMBERS_CHANGE_ROLE` |
| Data (5) | `DATA_READ`, `DATA_CREATE`, `DATA_EDIT`, `DATA_CANCEL`, `DATA_DELETE` |
| Reports (3) | `REPORTS_VIEW`, `REPORTS_EXPORT`, `REPORTS_SAFT` |
| Period (3) | `PERIOD_CLOSE`, `PERIOD_OPEN`, `YEAR_END_CLOSE` |
| Bank (2) | `BANK_CONNECT`, `BANK_SYNC` |
| Backup (2) | `BACKUP_CREATE`, `BACKUP_RESTORE` |

**Håndhævelse:** `withGuard` wrapper (`src/lib/route-guard.ts`) gennemtvinger auth → company → oversight → demo → TokenPay → permissions → features. `requirePermission(ctx, perm)` returnerer 401/400/403 ved afvisning. **Ingen `requireRole`/`requireAdmin`-hjælpere** — alt går gennem `requirePermission`.

### 4.4 TokenPay-adgangskontrol

| Komponent | Implementering |
|-----------|----------------|
| Adgangstokens | `.tbkey` proof-filer (AES-256-GCM via `PROOF_ENCRYPTION_KEY`). Upload via `/api/proof-upload`, aktiver via `/api/proof-activate`. |
| Trial | 60 dage. |
| Free tier | Omsætning < 50.000 kr. |
| Owner-bypass | SuperDev og lejer-OWNER har altid adgang. |
| Abonnement | Via Frisbii/Flatpay (Tyskland) — HMAC-SHA256-verifiede webhooks. |

---

## 5. Kryptering

### 5.1 Krypteringsmodul og algoritme

**Modul:** `src/lib/crypto.ts` — server-side kun.

**Algoritme:** AES-256-GCM (authenticated encryption).

| Parameter | Værdi |
|-----------|-------|
| Nøglestørrelse | 256 bit (32 byte) |
| IV (Initialization Vector) | 96 bit (12 byte) — NIST SP 800-38D anbefalet; ny pr. encryption via `crypto.randomBytes` |
| Authentication Tag | 128 bit (16 byte) |
| Lagringsformat (string) | `iv_base64:authTag_base64:ciphertext_base64` |
| Lagringsformat (fil) | `[12 byte IV][16 byte authTag][N byte ciphertext]` (rå binary, `.enc`-suffix) |

### 5.2 To separate miljøvariabler

| Nøgle | Formål | Modul |
|------|--------|-------|
| `ENCRYPTION_KEY` (64 hex chars = 32 byte) | Bank access/refresh tokens (`BankConnection.accessToken`, `refreshToken`), TOTP-secrets (`User.twoFactorSecret`), krypterede backup-koder (`User.twoFactorBackupCodes`), backup ZIP-filer (`.zip.enc`). | `src/lib/crypto.ts`, `src/lib/backup-engine.ts` |
| `PROOF_ENCRYPTION_KEY` (64 hex chars = 32 byte) | Dekryptering af `.tbkey` proof-filer uploadet af brugere. | `mini-services/tokenpay-access-service/src/tbkey-decryption.ts` |

### 5.3 Hvad krypteres (AES-256-GCM i DB)

| Datafelt | Tabel | Status |
|----------|-------|--------|
| `BankConnection.accessToken` | BankConnection | ✅ AES-256-GCM |
| `BankConnection.refreshToken` | BankConnection | ✅ AES-256-GCM |
| `User.twoFactorSecret` | User | ✅ AES-256-GCM |
| `User.twoFactorBackupCodes` | User | ✅ SHA-256+salt hashed, derefter AES-256-GCM krypteret som JSON-array |
| Backup-filer (`.zip.enc`) | Fil-disk (IONOS VPS) | ✅ AES-256-GCM (original ZIP slettes sikkert) |
| `.tbkey` proof-filer | Uploades til TokenPay-service | ✅ AES-256-GCM |

### 5.4 Hvad der IKKE krypteres i DB (vigtig åbenhed)

Følgende persondata-felter opbevares **ukrypteret** i PostgreSQL og afhænger af DB-level sikkerhed (Neon TLS i transit + eventuel disk-encryption hos udbyder):

| Model | Felt |
|-------|------|
| `Contact` | `email`, `phone`, `address`, `name` |
| `BankConnection` | `accountNumber`, `iban`, `registrationNumber` |
| `Company` | `bankAccount`, `bankRegistration`, `bankIban`, `email`, `phone`, `address`, `cvrNumber` |
| `User` | `email`, `name` |
| `Invoice`, `ReceivedInvoice` | Modtager-/leverandør-oplysninger (navn, CVR, adresse, kontakt) |
| `EmailLog` | Modtager-e-mail, emne |
| `AuditLog`, `Session` | IP-adresse, User-Agent |

**Begrundelse:** AES-kryptering af alle persondata-felter ville kræve applikationslag-kryptering med betydelig performance-omkostning og kompleks key management. AlphaFlow har i stedet valgt at lade DB-level sikkerhed (Neon TLS, adgangskontrol, PITR) beskytte disse data. **Dette er en bevidst risikoafvejning**, som Erhvervsstyrelsen bør være opmærksom på.

### 5.5 Key management

| Regel | Implementering |
|-------|----------------|
| Kun miljøvariabel | Nøgler læses fra `process.env.ENCRYPTION_KEY` / `PROOF_ENCRYPTION_KEY`. |
| Aldrig i database | Bekræftet via grep. |
| Aldrig i git | Ekskluderet via `.gitignore`. |
| Kun server-side | Tilgængelig kun i server-side kode. |
| Validering | `loadKeyring` i `src/lib/keyring.ts:99-131` kaster hvis `ENCRYPTION_KEY` mangler eller har forkert længde; `getCurrentKeyVersion` returnerer aktiv version. |
| Caching | Parses én gang og caches i hukommelsen. |
| Key rotation | Keyring med `ENCRYPTION_KEY_PREVIOUS` + `CURRENT_KEY_VERSION`; version-prefixed ciphertext `v{N}:iv:authTag:ciphertext`; `encryptionKeyVersion` kolonner på User/BankConnection/Backup; migration-script `scripts/rotate-encryption-keys.ts`. Se Bilag 5 §2.4. |

### 5.6 Begrænsninger (vigtig åbenhed)

| Begrænsning | Konsekvens |
|-------------|------------|
| Key rotation / versioning implementeret (U-1) | Keyring-system med `ENCRYPTION_KEY_PREVIOUS` + `CURRENT_KEY_VERSION`; `encryptionKeyVersion` kolonner på User/BankConnection/Backup; automatiseret migration og rollback. Resterende begrænsning: ingen HSM/KMS-integration. |
| **Ingen envelope encryption / KMS-integration** | Nøgler ligger som plain hex-strings i env-filer (PM2 ecosystem). |

### 5.7 Hash-funktioner

| Funktion | Anvendelse |
|----------|-----------|
| bcrypt (12 rounds) | Adgangskode-hashing (`src/lib/password.ts`). |
| SHA-256 | Backup-koder (hashBackupCode), backup-fil-checksum (`Backup.sha256`), tenant-export-manifest, webhook-signaturer (HMAC-SHA256). |
| HMAC-SHA256 | Webhook-signaturverifikation (Frisbii, TokenPay, Flatpay). |
| RSA (SHA256withRSA) | Webhook-signaturverifikation (Sproom — `X-Signature`-header; offentlig nøgle hentes fra GET /api/webhooks/key og cachelagres, verificeres med `crypto.createVerify('RSA-SHA256')`). |

---

## 6. Audit & logning

### 6.1 AuditLog — 3-niveau immutability

Se afsnit 2.3 for fuld beskrivelse af 3-niveau immutability-strategien (applikation CREATE-only + PostgreSQL BEFORE UPDATE/DELETE triggers + `onDelete: Restrict` cascade).

### 6.2 AuditLog-skema

| Felt | Beskrivelse |
|------|-------------|
| `userId` | ID på brugeren, hvis kontekst handlingen udførtes i. |
| `companyId` | Virksomhedskontekst. |
| `performedByUserId` | Den faktiske udførende bruger (ved oversight). |
| `action` | AuditAction-type (se 6.3). |
| `entityType` | EntityType-type (se 6.4). |
| `entityId` | ID på berørt entitet. |
| `changes` | JSON: `{field: {old, new}}`. |
| `metadata` | JSON: IP, User-Agent, tidsstempel, årsag. |
| `createdAt` | Tidsstempel. |

### 6.3 AuditAction-typer (22)

`CREATE`, `UPDATE`, `CANCEL`, `DELETE_ATTEMPT`, `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `REGISTER`, `BACKUP_CREATE`, `BACKUP_RESTORE`, `BACKUP_DELETE`, `SESSION_INVALIDATE`, `DATA_RESET`, `OVERSIGHT`, `TWO_FACTOR_SETUP_STARTED`, `TWO_FACTOR_ACTIVATED`, `TWO_FACTOR_DISABLED`, `TWO_FACTOR_BACKUP_CODES_REGENERATED`, `TWO_FACTOR_TENANT_TOGGLE`, `LOGIN_2FA_VERIFIED`, `ACCOUNT_DEACTIVATED`, `USER_HARD_DELETED`.

### 6.4 EntityType-typer (25)

`User`, `Transaction`, `Invoice`, `Company`, `CompanyInfo`, `Session`, `Backup`, `Account`, `JournalEntry`, `Contact`, `FiscalPeriod`, `BankStatement`, `BankConnection`, `Document`, `RecurringEntry`, `Budget`, `YearEndClosing`, `Invitation`, `UserCompany`, `System`, `EInvoiceSending`, `ReceivedInvoice`, `VATSubmission`, `Project`, `Payment`.

### 6.5 Dækning

| Funktion | Status |
|----------|--------|
| Antal API-ruter der kalder audit-funktioner | 88 ruter (bekræftet via grep på `auditCreate`/`auditLog`/`auditUpdate`/`auditCancel`/`auditAuth`/`auditDeleteAttempt` i `src/app/api`). |
| Auth-events | `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `REGISTER`, `SESSION_INVALIDATE`, `LOGIN_2FA_VERIFIED` — alle med IP + User-Agent. |
| Mutationer | Alle POST/PUT/PATCH/DELETE-handlinger logges med before/after-changes. |
| Oversight | Alle oversight-handlinger logges som `OVERSIGHT`-action. |
| 2FA-events | `TWO_FACTOR_SETUP_STARTED`, `TWO_FACTOR_ACTIVATED`, `TWO_FACTOR_DISABLED`, `TWO_FACTOR_BACKUP_CODES_REGENERATED`, `TWO_FACTOR_TENANT_TOGGLE`. |
| Backup-operationer | `BACKUP_CREATE`, `BACKUP_RESTORE`, `BACKUP_DELETE`. |
| Konto-deaktivering | `ACCOUNT_DEACTIVATED`. |

### 6.6 Audit-log API

| Rute | Metode | Bemærkning |
|------|--------|------------|
| `/api/audit-logs` | GET (kun) | Ingen POST/PUT/DELETE. Pagination + filtrering på `action` og `entityType`. Company-scoped via `companyScope(ctx)`. Kræver `Permission.DATA_READ`. |

### 6.7 Øvrige logningstabeller

| Tabel | Formål |
|-------|--------|
| `EmailLog` | Udsendte e-mails (modtager, emne, body-hash, status). |
| `CronExecution` | Backup-cron udførelser (start, slut, status, fejlmeddelelse). |
| `BankConnectionSync` | Bank-synkroniseringshistorik pr. BankConnection. |

### 6.8 Log-overvågning og incident response

Erhvervsstyrelsen anmodede (række 18) om en præcisering af fire forhold vedrørende logningen: **hvem** der står for logning, **hvor ofte** loggene gennemgås, om der udløses **advarsler**, og hvilket **beredskab** der er ved brud. Nedenstående dokumenterer AlphaFlow Consult ApS' proces.

#### 6.8.1 Ansvar for logning (Hvem)

| Rolle | Ansvar |
|-------|--------|
| **AlphaAI Consult ApS (SuperDev / systemadministrator)** | Overordnet ansvar for overvågning og gennemgang af AuditLoggen. SuperDev har read-only adgang på tværs af tenants via oversight-tilstand og har fuldt ejerskab i egen virksomhed. |
| **Virksomhedsadministrator (ADMIN-rolle)** | Kan se sin egen virksomheds AuditLog via `/revisionslog` og `/api/audit-logs`. Kan se sikkerhedsadvarsler via `/api/audit-logs/alerts` (ADMIN+). Kan ikke slette eller ændre logposter (immutability enforced på database-niveau). |
| **Automatiseret log-monitor (`src/lib/log-monitor.ts`)** | Kører daglig scanning og genererer `LogAlert`-objekter. Uafhængig af menneskelig indsats. |

AuditLoggen er uforanderlig (se afsnit 2.3 og 6.1) — PostgreSQL BEFORE UPDATE/DELETE triggers forhindrer enhver ændring eller sletning, selv af en databaseadministrator eller en kompromitteret forbindelse. Dette garanterer at loggen altid er tilgængelig til gennemgang, uanset hvilken hændelse der undersøges.

#### 6.8.2 Gennemgangshyppighed (Hvor ofte)

| Aktivitet | Hyppighed | Udføres af |
|-----------|-----------|------------|
| **Automatisk scanning** | Daglig kl. 06:00 Europe/Copenhagen via node-cron (`src/lib/log-monitor-scheduler.ts`, startet fra `src/instrumentation.ts`). Scanner de seneste 24 timer og genererer aggregatede `LogAlert`-objekter. | Cron-job (automatisk) |
| **Manuel gennemgang** | Ugentlig (hver mandag) — SuperDev gennemgår alert-panelet (`/revisionslog` → "Sikkerhedsadvarsler") og rå AuditLog for mistænkelige mønstre som ikke udløste en automatisk alert. | SuperDev |
| **Ad-hoc gennemgang** | Straks ved mistænkelig aktivitet (f.eks. brugerrapporteret uregelmæssighed, mislykket backup, sikkerhedshændelse beskrevet i Bilag-09). | SuperDev / ADMIN |
| **Oversight-gennemgang** | Efter hver oversight-session gennemgår SuperDev de genererede `OVERSIGHT` AuditLog-rækker og krydstjekker mod den relevante support-sag. | SuperDev |

#### 6.8.3 Advarsler (Alerts)

Den automatiske log-monitor (`scanAuditLogForAlerts`) klassificerer hændelser i fire severitetsniveauer og genererer aggregatede `LogAlert`-objekter med `category`, `title`, `description`, `count`, `firstSeen`, `lastSeen`, `affectedUsers`, `affectedCompanies` og `recommendedAction`:

| Severitet | Detektionskategorier | Reaktion |
|-----------|----------------------|----------|
| **Kritisk (red)** | `immutability_violation_attempt` — `DELETE_ATTEMPT` på bogført `JournalEntry` eller `Transaction` (overtrædelse af Bogføringsloven §10-12 immutability). | **Straks**: e-mail til `ALERT_EMAIL_RECIPIENT` (typisk SuperDev/ejer). Trigger Beredskabsplan trin 1 (inddæmmelse, isolering) — se Bilag-09. |
| **Høj (orange)** | `brute_force_login` (>5 `LOGIN_FAILED` pr. IP i vinduet), `virus_upload_attempt` (`DELETE_ATTEMPT` med `metadata.virusName`), `backup_failure` (`BACKUP_*` med fejl-metadata — overtrædelse af Bogføringsloven §15). | **Sammme dag**: e-mail til `ALERT_EMAIL_RECIPIENT` (hvis sat). Gennemgås af SuperDev inden udgangen af dagen. |
| **Medium (yellow)** | `oversight_access` (`OVERSIGHT`-hændelser), `account_deactivated` (`ACCOUNT_DEACTIVATED`), `session_invalidation_spike` (>10 `SESSION_INVALIDATE` — muligt brud-svar), `two_factor_disabled` (`TWO_FACTOR_DISABLED`). | **Ugentlig gennemgang**: manualt af SuperDev hver mandag. |
| **Lav (blue)** | `rate_limit_hit` (metadata indikerer rate-limit 429). | **Ugentlig gennemgang**: indikator på mulig misbrug — krydstjekkes med `brute_force_login`. |

**E-mail-notifikationer**: Hvis miljøvariablen `ALERT_EMAIL_RECIPIENT` er sat, sender log-monitor cron-jobbet automatisk en e-mail med alle kritiske og høje advarsler via `notifyAlertsViaEmail` (bruger den eksisterende `sendEmail`-infrastruktur, som logger til `EmailLog`-tabellen). E-mail-notifikationen er **optional** — den er sikker (try/catch, fejl logges, cron krasjer aldrig) og er deaktiveret som standard.

**UI-adgang**: Advarsler vises i `/revisionslog`-siden via `SecurityAlertsPanel`-komponenten (`src/components/audit-log/security-alerts-panel.tsx`), der henter data fra `/api/audit-logs/alerts` (rate-limited 5/min/bruger, ADMIN+ kun).

#### 6.8.4 Beredskab ved brud (Incident response)

Ved en sikkerhedshændelse (f.eks. en kritisk alert om forsøg på at slette en bogført postering, eller en bekræftet virus-upload der har nået disken) henvises til **Bilag-09_Beredskabsplan.md** for den fulde incident response-plan. Kort oversigt:

1. **Inddæmmelse og isolering** — Beredskabsplan trin 1. Deaktiver den berørte brugerkonto (`ACCOUNT_DEACTIVATED` bevare alle AuditLog-rækker, da `onDelete: Restrict` forhindrer sletning). Afbryd berørte sessioner (`SESSION_INVALIDATE`). Bloker IP på Caddy/WAF-niveau.
2. **Undersøgelse** — Brug AuditLoggen (uforanderlig) som bevismateriale. AuditLog-rækker kan **ikke** slettes eller ændres — hverken af en admin, en kompromitteret konto eller en DBA — fordi PostgreSQL-triggers fysisk blokerer `UPDATE` og `DELETE`.
3. **Notifikation** — GDPR Art. 33-34 notifikation til Datatilsynet inden 72 timer ved persondataforstyrrelse (se afsnit 3.9). Erhvervsstyrelsen underrettes ved bogføringslovs-overtrædelser.
4. **Genoprettelse** — Gendan fra seneste backup hvis data blev påvirket (`BACKUP_RESTORE` logges selv i AuditLoggen).
5. **Evaluering** — Post-mortem og opdatering af Beredskabsplanen hvis nødvendigt.

AuditLoggens uforanderlighed er fundamentet for hele beredskabet: beviserne kan ikke tilintetgøres, hvilket opfylder Bogføringsloven §10-12 og GDPR Art. 32(1)(b) (evnen til at opdage og dokumentere persondataforstyrrelser).

#### 6.8.5 Kildekode-referencer

| Fil | Formål |
|-----|--------|
| `src/lib/log-monitor.ts` | `scanAuditLogForAlerts` + `notifyAlertsViaEmail`. Defensiv (try/catch, kaster aldrig). |
| `src/lib/log-monitor-scheduler.ts` | node-cron wrapper. Kører daglig kl. 06:00 Europe/Copenhagen. Idempotent (følger backup/billing/recurring-scheduler-mønsteret). |
| `src/instrumentation.ts` | Starter log-monitor scheduleren sammen med backup/recurring/billing-schedulerne. |
| `src/app/api/audit-logs/alerts/route.ts` | GET-endpoint. ADMIN+ kun (`Permission.COMPANY_EDIT_SETTINGS`). Rate-limited 5/min/bruger. |
| `src/components/audit-log/security-alerts-panel.tsx` | 'use client' UI-komponent. Bilingual. Indlejret øverst i `/revisionslog`-siden. |
| `prisma/audit-immutability.sql` | PostgreSQL-triggers der fysisk forhindrer UPDATE/DELETE på AuditLog-tabellen (eksisterende, se afsnit 2.3). |

---

## 7. Multi-tenant isolation

### 7.1 Implementeringsprincip

AlphaFlow anvender virksomhedsbaseret tenant-isolering: `Company`-entiteten er tenant-grænsen. `companyId` er foreign key på 32 modeller, og alle databaseforespørgsler filtreres via `tenantFilter(ctx)` / `companyScope(ctx)`.

| Funktion | Implementering |
|----------|----------------|
| Tenant-grænse | `Company`-model. `companyId` på 32 datamodeller. |
| Prisma-where-filter | `tenantFilter(ctx)` / `companyScope(ctx)` returnerer `{ companyId: <user's active company> }`. |
| Oversight-mode | Scope sættes til `oversightCompanyId` — read-only, mutationer blokeres via `blockOversightMutation`. |
| Ingen aktivt firma | `{ companyId: '__none__' }` (brugeren ser intet). |
| Fil-serving isolation | `/api/receipts/[...path]` og `/api/documents/serve/[...path]` tjekker eksplicit medlemskab via `userCompany.findUnique({userId_companyId})` og `isPathWithin` path-traversal guard. |
| Demo-firma | `Company.isDemo = true` → read-only for non-SuperDev via `requireNotDemoCompany`. |

### 7.2 Bekræftet isolation

Bruger A kan **ikke** se firma B's data uden medlemskab i `UserCompany`-tabellen. Bekræftet i routes for receipts, documents, members, audit-logs, transactions, journal-entries, invoices m.fl.

---

## 8. Netværkssikkerhed

### 8.1 TLS / HSTS

| Komponent | Konfiguration |
|-----------|---------------|
| Reverse proxy | Caddy v2 med automatiske Let's Encrypt-certifikater. |
| TLS-version | 1.2 / 1.3 (1.3 standard). |
| HTTP→HTTPS | Automatisk omdirigering. |
| HSTS | `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload` (Caddyfile). |

### 8.2 Sikkerhedshoveder

Konfigureret både i `next.config.ts` (`headers`) og i `Caddyfile`:

| Header | Værdi | Formål |
|--------|-------|--------|
| `X-Frame-Options` | `SAMEORIGIN` (globalt), `DENY` (API) | Clickjacking-beskyttelse. |
| `X-Content-Type-Options` | `nosniff` | MIME-sniffing-beskyttelse. |
| `X-XSS-Protection` | `1; mode=block` | Browser-XSS-filter. |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Begrænser referrer-information. |
| `Permissions-Policy` | `camera=(self), microphone=, geolocation=, payment=, usb=, magnetometer=, gyroscope=, accelerometer=` | Begrænser browser-API-adgang. |
| `Cache-Control` | `no-store, no-cache, must-revalidate, proxy-revalidate` (HTML + API) | Forhindrer caching af følsomt indhold. |

**Sikkerhedshoveder (inkl. CSP):**

| Header | Status |
|--------|--------|
| Content-Security-Policy | ✅ Implementeret (U-3) — CSP-Report-Only aktiv; enforce-mode klar. |

### 8.3 CORS

Ingen konfigureret CORS-policy i `next.config.ts` eller `Caddyfile`. API-routes har ingen CORS-headers → same-origin only. Undtagelse: `Access-Control-Allow-Origin: *` på statiske `.json`-filer til SEO structured data.

### 8.4 Databaseforbindelse

| Parameter | Værdi |
|-----------|-------|
| Database | PostgreSQL (Neon managed). |
| Forbindelsessikkerhed | `sslmode=require` (TLS). |
| DB-klient | Singleton `PrismaClient` med to query-udvidelser: `decimalSerializer` (Decimal→number) og `neonConnectionRetry` (op til 3 retry ved P1001/P1002/P1008/P1017, ECONNRESET/EPIPE/ETIMEDOUT). |

### 8.5 Webhooks

| Underbehandler | Header | Algoritme |
|----------------|--------|-----------|
| Sproom | `X-Signature` | RSA-SHA256 (`crypto.createVerify('RSA-SHA256')`) — offentlig nøgle hentes fra GET /api/webhooks/key og cachelagres (eller pins via `SPROOM_WEBHOOK_PUBLIC_KEY`). |
| Frisbii / Flatpay | `Reepay-Signature` / `frisbii-signature` | HMAC-SHA256 + `timingSafeEqual` (Buffer). |
| TokenPay | `x-tokenpay-signature` | HMAC-SHA256 + `crypto.timingSafeEqual`. ✅ Udbedret (U-14). |

**✅ Opdateret (U-6/U-14):** Dev-fallback "accept all" er fjernet fra webhook-ruterne — HMAC-webhooks (Frisbii/Flatpay, TokenPay) afvises nu når `WEBHOOK_SECRET` mangler (fail-closed). TokenPay string-XOR er erstattet med `crypto.timingSafeEqual` i 3 filer. Efter Sproom-migreringen (september 2026) verificeres Sproom-webhooks asymmetrisk med RSA-offentlig nøgle (`X-Signature`, se ovenfor), og `SPROOM_WEBHOOK_REQUIRE_SIGNATURE` håndhæver fail-closed adfærd i produktion (`true`). Se `Bilag-12_Udbedringsplan.md` U-6 + U-14.

---

## 9. Fil-upload sikkerhed

### 9.1 Receipt uploads (`/api/transactions/upload`)

| Kontrol | Implementering |
|---------|----------------|
| MIME-whitelist | `ALLOWED_RECEIPT_TYPES`: JPEG, PNG, WebP, GIF, BMP, TIFF, PDF. |
| MIME ↔ extension cross-check | `.jpg` matcher `image/jpeg`. |
| Max størrelse | 25 MB (`MAX_RECEIPT_SIZE`). |
| Filnavn | Unikt med timestamp + `crypto.randomBytes(3)`-suffix. |
| Lokationer | `uploads/receipts/{companyId}/` (API-serving) + `Tenant-Backup/{companyName}/Receipts/{YYYY}/{MM}/{DD}/` (per-tenant backup). |
| Path-injection | `sanitizeCompanyName` forhindrer path-injection i tenant-mappe-navn. |
| Path-traversal | `isPathWithin(resolvedPath, baseDir)` i `src/lib/file-service.ts`. |
| Adgangskontrol | Full guard: auth + company + `blockOversight` + `blockDemo` + `requireTokenPay` + `Permission.DATA_CREATE`. |

### 9.2 Document uploads (`/api/documents`)

| Kontrol | Implementering |
|---------|----------------|
| Whitelist | Billeder, PDF, Office-formater (.doc/.docx/.xls/.xlsx), CSV, text, ZIP, XML. |
| Max størrelse | 25 MB. |
| Lokation | `uploads/documents/{userId}/`. |
| Tilknytning | Specifik `journalEntryId` med ownership-tjek. |

### 9.3 Proof upload (`/api/proof-upload`)

| Kontrol | Implementering |
|---------|----------------|
| Filendelse | `.tbkey` kun. |
| Videre-stilning | Til TokenPay mini-service til AES-256-GCM-dekryptering. |

### 9.4 Backup upload-restore (`/api/backups/upload-restore`)

| Kontrol | Implementering |
|---------|----------------|
| Filendelse | `.zip` kun. |
| Max størrelse | 2 GB. |
| Validering | JSZip-validering af `manifest.json`. |

### 9.5 Antivirus-scanning (✅ implementeret — U-4)

| Kontrol | Implementering |
|---------|----------------|
| Motor | ClamAV (`clamd` daemon) via INSTREAM TCP-protokol |
| Integration | `src/lib/clamav.ts` — chunked scanning (16 KB) med backpressure |
| Konfiguration | `CLAMAV_ENABLED`, `CLAMAV_HOST`, `CLAMAV_PORT`, `CLAMAV_TIMEOUT` |
| Berørte ruter | `/api/transactions/upload`, `/api/documents`, `/api/backups/upload-restore` |
| Blokering | 403 Forbidden ved positiv detection |
| Logging | AuditLog-post med virus-navn, filnavn, bruger, virksomhed |
| Fejlhåndtering | ClamAV-fejl logges men blokerer IKKE upload (MIME-whitelist gælder stadig) |
| Nye afhængigheder | Ingen (bruger Node.js indbyggede `net`-modul) |

**VPS setup:** `sudo apt install clamav-daemon && sudo systemctl enable --now clamav-daemon`
**Test:** Upload EICAR-testfil — skal blokeres med 403.

---

## 10. Sikkerhedsmæssige bemærkninger

| # | Beskrivelse | Alvor |
|---|-------------|-------|
| 1 | Auth og rate-limiting håndteres pr. route via `withGuard`-wrapper. | Lav |
| 2 | CSRF-beskyttelse via `SameSite=Lax` cookie + Bearer-token. | Lav |
| 3 | Immutability håndhæves via AuditLog 3-niveau + PostgreSQL-triggers. | Middel |
| 4 | Rate-limiting på auth-endpoints (IP-baseret, in-memory). | Middel |
| 5 | Caddy `rate_limit`-modul ikke installeret; rate-limiting er in-memory. | Middel |
| 6 | Autentificering via email + password + TOTP 2FA. | Lav |
| 7 | Password minimum 6 tegn. | Middel |

### 10.1 Fordeling

| Alvor | Antal |
|-------|-------|
| Middel | 4 (#3, #4, #5, #7) |
| Lav | 3 (#1, #2, #6) |

---

## 11. Konklusion

### 11.1 Samlet vurdering

AlphaFlow opfylder Bogføringslovens krav til et digitalt regnskabssystem: dobbelt bogføring, FSR-baseret kontoplan, fortløbende bilagsnummerering, periode-låsning, SAF-T-eksport, årsrapport-eksport (CSV/iXBRL), 5 år+ backup-retention (62 måneder) med AES-256-GCM-kryptering, og en 3-niveau immutability-strategi på audit-loggen (applikation CREATE-only + PostgreSQL-triggers + cascade-Restrict).

Platformen opfylder GDPR's sikkerhedskrav (art. 32): kryptering i transit (TLS 1.2/1.3), kryptering i hvile for følsomme data (bank-tokens, TOTP-secrets, backup-filer via AES-256-GCM), adgangskontrol (RBAC + multi-tenant isolation), TOTP 2FA, og uforanderlig audit-trail.

### 11.2 Valgte arkitektoniske beslutninger

| Område | Beskrivelse |
|--------|-------------|
| **Immutability (BEK 97 Bilag 1 / Lov om bogføring §13)** | Immutability håndhæves via AuditLog 3-niveau (applikation CREATE-only + PostgreSQL-triggers + cascade-Restrict). |
| **Persondata-kryptering i hvile (GDPR art. 32)** | Følsomme data (bank-tokens, 2FA-secrets) er AES-256-GCM-krypteret. Øvrige persondata (email, telefon, adresser) opbevares ukrypteret og beskyttes af Neon TLS + DB-adgangskontrol + RBAC. |
| **Bank-integration** | Tink er en reel integration (PSD2 consent-flow); Nordea/Danske Bank/Jyske Bank er stubs; Demo-provider leverer syntetiske data. AI-assisteret bankafstemning er implementeret i produktion via OpenRouter (`src/lib/matching-engine.ts`): tre-niveau matching (regelbaseret/fuzzy/AI) med konfidens-tærskler ≥0,95 autoprogrammeres, 0,80–0,95 kræver manuel godkendelse. |
| **E-fakturering (Access Point)** | Sproom A/S (Danmark) er AlphaFlows eneste e-invoicing Access Point og dækker både Peppol (BIS Billing 3.0/UBL 2.1) og NemHandel (OIOUBL 2.1). Status: integreret — staging aktiv (https://staging.sproom.net), produktion via env-switch (https://sproom.net). NemHandel-tilmelding, MitID Erhverv-certifikat, AS4-transport, SMP/NHR-opslag, schema/schematron-validering og MLR/AR håndteres af Sproom som Access Point. Modtagne Peppol BIS-fakturaer genererer InvoiceResponse XML (UBL 2.1, `InvoiceResponse-2.1`) ved bogføring med per-line OK-respons (`generateInvoiceResponse` i `src/lib/einvoice-response.ts`). Tidligere Access Point (Storecove) er **fuldt fjernet** fra kodebasen — Sproom er eneste Access Point. |
| **Kreditnota-oprettelse** | Kreditnotaer er fuldt implementeret: UI-knap, backend med `creditNotePrefix` (KRE-{år}-{seq}), spejlet bogføring, valgfrit `originalInvoiceId`, PDF og e-faktura som type 381 (`<CreditNote>`-rodelement med `<cac:CreditNoteLine>`/`<cbc:CreditedQuantity>` og `<cac:BillingReference>`; 381/380 vælges ud fra `documentType === 'CREDIT_NOTE'`, fallback `creditNotePrefix` "KRE-"). **Annullering af en faktura opretter automatisk en kreditnota** (`documentType='CREDIT_NOTE'`, `originalInvoiceId`, `issueDate = original.issueDate`) samt modposteringer (`REVERSAL-{invoiceNumber}`) med korrekt transaktionsdato — jf. afsnit 2.3.1. |
| **Moms-API** | Momsangivelse til SKAT via **RSU B2B Web Service Gateway (NemVirksomhed)** — 3 SOAP-services + mTLS med VOCES3 System (S1)-certifikat + WS-Security XML-DSig signatur. Kun momsangivelse (ingen årsopgørelse). Se `docs/SKAT-setup.md`. |

### 11.3 Supplerende sikkerhedsforanstaltninger (planlagt)

| Område | Beskrivelse |
|--------|-------------|
| **Password min. 6 tegn** | Aktuel politik. |
| **Ingen account-lockout** | Rate-limiting anvendes i stedet. |

### 11.4 Afhjælpning

Planlagte sikkerhedsforbedringer er beskrevet i `docs/Bilag-12_Udbedringsplan.md`.

### 11.5 Erklæring

AlphaAi Consult ApS erklærer herved, at nærværende rapport dokumenterer platformens faktiske compliance-tilstand, som den kan verificeres i kildekoden pr. versionsdato. Ved tvivl om en bestemt foranstaltning henvises til kildekoden.

AlphaAi Consult ApS forpligter sig til løbende at vedligeholde og udvikle platformens sikkerhedsniveau.

---

## Bilag A — Referencer til kildekode

| Komponent | Sti |
|-----------|-----|
| Krypteringsmodul | `src/lib/crypto.ts` |
| Adgangskodemodul | `src/lib/password.ts` |
| Sessionsmodul | `src/lib/session.ts` |
| RBAC-modul | `src/lib/rbac.ts` |
| Route-guard | `src/lib/route-guard.ts` |
| Audit-modul | `src/lib/audit.ts` |
| Audit-immutability SQL | `prisma/audit-immutability.sql` |
| Audit-trigger installation | `scripts/apply-audit-immutability.ts` |
| Bank-token migration | `scripts/migrate-bank-tokens.ts` |
| 2FA-modul | `src/lib/two-factor.ts` |
| Rate-limit | `src/lib/rate-limit.ts` |
| File-service | `src/lib/file-service.ts` |
| TokenPay adgang | `src/lib/tokenpay.ts` |
| Access-guard | `src/lib/access-guard.ts` |
| Backup-engine | `src/lib/backup-engine.ts` |
| Backup-scheduler | `src/lib/backup-scheduler.ts` |
| Prisma-skema | `prisma/schema.prisma` |
| Next.js-konfiguration | `next.config.ts` |
| Caddy-konfiguration | `Caddyfile` |
| Standardkontoplan + mapping | `src/lib/standard-chart-of-accounts.ts` |
| SAF-T-validator | `src/lib/saft-validator.ts` |
| SAF-T-eksport | `src/app/api/export-saft/route.ts` |
| Årsrapport CSV | `src/lib/annual-report-csv.ts` |
| Årsrapport iXBRL | `src/lib/annual-report-xbrl.ts` |
| Moms-API | `src/lib/vat-submit.ts` |
| CVR-klient | `src/lib/cvr-client.ts` |
| Sproom-klient + webhook | `src/lib/sproom-client.ts`, `src/app/api/sproom/webhook/route.ts` |
| Storecove-klient (fuldt fjernet) | Tidligere `src/lib/storecove-client.ts` ruter under `/api/storecove/*` (webhook, participants, status, connect, create-legal-entity) — **helt slettet** fra kodebasen. Tidligere Storecove-specifikke DB-felter er fjernet fra Prisma-schemaet (Sproom har egne ækvivalenter); e-faktura dokument-ID-felt er omdøbt til `sproomDocumentId`; e-faktura-kanal-enum er omdøbt til `SPROOM_AUTO`. Sproom er eneste Access Point. |
| Tink-klient | `src/lib/tink-client.ts` |
| Flatpay-klient + webhook | `src/lib/flatpay-client.ts`, `src/app/api/subscription/payment-webhook/route.ts` |
| TokenPay callback | `src/app/api/tokenpay/callback/route.ts` |
| Hermes-agent | `mini-services/hermes-agent/` |
| Knowledge-service | `mini-services/knowledge-service/` |
| Scanner-service | `mini-services/scanner-service/` |
| TokenPay-access-service | `mini-services/tokenpay-access-service/` |
| Notification-ws | `mini-services/notification-ws/` |
| Tenant-eksport | `src/app/api/export-tenant/route.ts` |
| Eksport-info | `src/app/api/company/export-info/route.ts` |
| Bank-providers | `src/lib/bank-providers.ts` |
| Matching-engine | `src/lib/matching-engine.ts` |
| Currency-utils | `src/lib/currency-utils.ts` |
| E-faktura parser | `src/lib/einvoice-parser.ts` |
| E-faktura response | `src/lib/einvoice-response.ts` |
| E-faktura sender | `src/lib/einvoice-sender.ts` |
| NemHandel-klient | `src/lib/nemhandel-client.ts` |

## Bilag B — Referencer til relaterede dokumenter

| Dokument | Formål |
|----------|--------|
| `docs/Bilag-07_Databehandleraftale.md` | Underbehandlere, SCC, TIA, behandlingsregister (GDPR art. 28, 30, 46). |
| `docs/Bilag-09_Beredskabsplan.md` | Beredskab ved persondataforstyrrelser (GDPR art. 33–34). |
| `docs/Bilag-08_Risikovurdering-DPIA.md` | DPIA og risikovurdering (GDPR art. 35). |
| `docs/Bilag-12_Udbedringsplan.md` | Planlagte sikkerhedsforbedringer. |
| `docs/Bilag-05_Krypteringsrapport.md` | Detaljeret teknisk dokumentation af krypteringsimplementering. |
| `docs/Bilag-11_IT-sikkerhed-Neon-og-IONOS.md` | Hosting-udbydernes sikkerhedscertificeringer. |

---

*Version 3.4 — udarbejdet af AlphaAi Consult ApS.*

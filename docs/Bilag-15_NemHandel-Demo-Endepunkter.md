# Bilag 15 — NemHandel Demo-Endepunkter for alle fire endepunkts-ID-typer

**Fremsendt som bilag til anmodning om oplysninger — Hovedkrav nr. 3 (Bilag 2, 1, a, afsnit 10.1)**

**Fremsendt af:** AlphaAi Consult ApS (CVR 46312058)
**Version:** 1.0
**Dato:** Oktober 2026
**Kilde:** https://www.digitaliser.dk/nemhandel/vejledninger-nemhandel/vejledning-til-nemhandel-demo-miljoe
**Senest opdateret af Digitaliseringsstyrelsen:** 07-03-2025

---

## Formål

Dette bilag dokumenterer de fire NemHandel demo-endepunkter for alle fire
endepunkts-ID-typer, der er tilgængelige i NemHandels demo/test-miljø. Dette
opfylder kravet fra Erhvervsstyrelsen om at fremsende "Nemhandel demo-endepunkter
for alle fire typer endepunkts-ID'er" som bilag til anmodningen.

AlphaFlow afsender OIOUBL 2.1 (type 380 — og kreditnotaer, type 381) via Sproom
som adgangspunkt til NemHandel eDelivery-netværket. Se Bilag 4 (Compliance-rapport)
afsnit 2.1 og Bilag 6 (Brugsvejledning) afsnit 6.4 for dokumentation af
afsendelsesflowet.

---

## De fire NemHandel demo-endepunkter

Følgende eDelivery endepunkter er registreret i demo-miljøet med TEST-certifikat
som valide modtagere:

### 1. GLN-nummer demo-endepunkt

| Felts | Værdi |
|---|---|
| **Modtagernummer** | 5798009811639 |
| **Beskrivelse** | Benyttes som valid offentligt Nemhandel GLN-nummer demo-endepunkt |
| **Kan modtage** | Alt (registreret med alle profiler/dokumenttyper) |
| **Sletter dokument efter modtagelse** | Ja (MitID FOCES3) |
| **Nummerformat** | GLN |
| **Endpoint URL** | https://edel-demo.nemhandel.dk/as4 |

### 2. P-nummer demo-endepunkt

| Felt | Værdi |
|---|---|
| **Modtagernummer** | 9999999999 |
| **Beskrivelse** | Benyttes som valid offentligt Nemhandel P-nummer demo-endepunkt |
| **Kan modtage** | Faktura, Kreditnota, Rykker, Ordrer, Katalog og Forsyningspecifikationer |
| **Sletter dokument efter modtagelse** | Ja (MitID FOCES3) |
| **Nummerformat** | DK:P |
| **Endpoint URL** | https://edel-demo.nemhandel.dk/as4 |

### 3. CVR-nummer demo-endepunkt

| Felt | Værdi |
|---|---|
| **Modtagernummer** | 10150817 |
| **Beskrivelse** | Benyttes som valid offentligt Nemhandel CVR-nummer demo-endepunkt |
| **Kan modtage** | Faktura, Kreditnota, Rykker, Ordrer, Katalog og Forsyningspecifikationer |
| **Sletter dokument efter modtagelse** | Ja (MitID FOCES3) |
| **Nummerformat** | DK:CVR |
| **Endpoint URL** | https://edel-demo.nemhandel.dk/as4 |

### 4. SE-nummer demo-endepunkt

| Felt | Værdi |
|---|---|
| **Modtagernummer** | 99999999 |
| **Beskrivelse** | Benyttes som valid offentligt Nemhandel SE-nummer demo-endepunkt |
| **Kan modtage** | Faktura, Kreditnota, Rykker, Ordrer, Katalog og Forsyningspecifikationer |
| **Sletter dokument efter modtagelse** | Ja (MitID FOCES3) |
| **Nummerformat** | DK:SE |
| **Endpoint URL** | https://edel-demo.nemhandel.dk/as4 |

---

## Oversigtstabel — fire endepunkts-ID-typer

| # | Endepunkts-ID-type | Nummerformat | Demo-nummer | Endpoint URL | Kan modtage |
|---|---|---|---|---|---|
| 1 | GLN | GLN | 5798009811639 | https://edel-demo.nemhandel.dk/as4 | Alt (alle profiler) |
| 2 | P-nummer | DK:P | 9999999999 | https://edel-demo.nemhandel.dk/as4 | Faktura, Kreditnota, Rykker, Ordrer, Katalog, Forsyningspecifikationer |
| 3 | CVR-nummer | DK:CVR | 10150817 | https://edel-demo.nemhandel.dk/as4 | Faktura, Kreditnota, Rykker, Ordrer, Katalog, Forsyningsspecifikationer |
| 4 | SE-nummer | DK:SE | 99999999 | https://edel-demo.nemhandel.dk/as4 | Faktura, Kreditnota, Rykker, Ordrer, Katalog, Forsyningspecifikationer |

Alle fire demo-endepunkter:
- Er registreret i NemHandels demo-miljø med TEST-certifikat
- Modtager og sletter dokumenter efter modtagelse (MitID FOCES3)
- Bruger samme AS4 endpoint URL: https://edel-demo.nemhandel.dk/as4
- Kan bruges til at teste afsendelse af OIOUBL 2.1 fakturaer (type 380) og kreditnotaer (type 381)

---

## AlphaFlow's integration

AlphaFlow sender elektroniske fakturaer i OIOUBL 2.1 format via Sproom som
certificeret Peppol/NemHandel adgangspunkt. Sproom (dansk selskab —
https://sproom.net) er AlphaFlows eneste e-invoicing Access Point og dækker
både Peppol (BIS Billing 3.0/UBL 2.1) og NemHandel (OIOUBL 2.1). Sproom
håndterer:

- AS4 transport til modtagende adgangspunkt
- MitID Erhverv-certifikatsignering (på vegne af AlphaFlow)
- SMP/NHR opslag for modtager-routing
- Schema- og schematron-validering
- MLR/AR-svar ved valideringsfejl

Integrationen er færdig og live mod Sproom staging
(https://staging.sproom.net); produktion aktiveres via env-switch
(`SPROOM_API_URL=https://sproom.net` + `SPROOM_API_TOKEN` +
`SPROOM_WEBHOOK_REQUIRE_SIGNATURE=true`).

Ved afsendelse til demo-miljøet rutes dokumentet gennem Sproom (Access Point),
som varetager AS4-transport, SMP/NHR-opslag og levering til modtagerens
adgangspunkt. AlphaFlow understøtter alle 4 endpoint-typer som
routing-endepunkt for både afsender og modtager — **CVR** (`DK:CVR` / `0184`),
**GLN/EAN** (`DK:GLN` / `0088`), **SE-nummer** (`DK:SE` / `9901`) og
**P-nummer** (`DK:P` / `9904`) — i overensstemmelse med Erhvervsstyrelsens
krav. Den valgte endpoint-type bestemmes af kontaktens foretrukne scheme
(`Contact.einvoiceEndpointScheme`) og kan overskrives pr. forsendelse i
send-e-faktura-dialogen. For CVR-adressering bruges `0184:<CVR>`; de fire
demo-endepunkter ovenfor er de officielle test-modtagere i NemHandels
demo-miljø, som kan anvendes som modtagere ved test-afsendelse via Sproom
staging. Se Bilag 4 (Compliance-rapport) afsnit 2.1 og Bilag 6
(Brugsvejledning) afsnit 6.4 for den fulde tekniske dokumentation.

---

## Kilde og verifikation

- **Kilde:** Digitaliseringsstyrelsen, digitaliser.dk
- **URL:** https://www.digitaliser.dk/nemhandel/vejledninger-nemhandel/vejledning-til-nemhandel-demo-miljoe
- **Senest opdateret:** 07-03-2025
- **Verifikation:** Endepunkterne kan bekræftes via NemHandel demo NHR participant lookup:
  https://registration-demo.nemhandel.dk/v3-nhr-web/public/participant/info?key=5798009811639&keytype=GLN

---

*Udarbejdet af AlphaAi Consult ApS (CVR 46312058) som bilag til anmodning om
oplysninger fra Erhvervsstyrelsen.*

import { create } from 'xmlbuilder2';
import { createHash } from 'node:crypto';

/**
 * OIOUBL 2.1 / Peppol BIS Billing 3.0 XML Generator
 *
 * Generates valid UBL 2.1 Invoice XML for Danish e-invoicing via:
 *   - NemHandel eDelivery (OIOUBL 2.1 format — Danish-to-Danish)
 *   - Peppol network (Peppol BIS Billing 3.0 — cross-border)
 *
 * The OIOUBL 2.1 format follows the official Erhvervsstyrelsen example at
 *   docs/SBD-OIOUBL-Invoice-valid.xml
 * It uses NES Profile 5 Basic Billing (Invoice + CreditNote only) for
 * maximum compatibility — Procurement-BilSim requires ApplicationResponse
 * support which AlphaFlow doesn't currently have.
 */

export interface OIOUBLInvoiceData {
  // Invoice identification
  invoiceId: string;
  issueDate: string; // YYYY-MM-DD
  dueDate?: string; // YYYY-MM-DD
  invoiceTypeCode?: '380' | '381' | '384' | '389'; // Invoice type: 380=Commercial, 381=Credit note, 384=Corrected, 389=Self-billed
  // For credit notes (381): the original invoice number being credited.
  // Surfaced in cac:BillingReference. Falls back to the credit note's own ID.
  originalInvoiceNumber?: string;

  /**
   * Output format — controls the CustomizationID/ProfileID pair and all
   * downstream OIOUBL-specific attributes:
   *
   *   'OIOUBL'    (default) — Danish NemHandel eDelivery format.
   *     CustomizationID = 'OIOUBL-2.1'      (literal string per the official
   *                                          Erhvervsstyrelsen example)
   *     ProfileID      = { @schemeID: 'urn:oioubl:id:profileid-1.2',
   *                        @schemeAgencyID: '320',
   *                        #: 'urn:www.nesubl.eu:profiles:profile5:ver2.0' }
   *                       (NES Profile 5 Basic Billing — Invoice + CreditNote only)
   *     InvoiceTypeCode = { @listAgencyID: '320',
   *                        @listID: 'urn:oioubl:codelist:invoicetypecode-1.1',
   *                        #: '380' | '381' | ... }
   *     AddressFormatCode = StructuredDK (cbc:AddressFormatCode in PostalAddress)
   *     PaymentChannelCode = DK:BANK (cbc:PaymentChannelCode in PaymentMeans)
   *     EndpointID       = @schemeID="DK:CVR" + DK-prefixed CVR value
   *     PartyTaxScheme/CompanyID = @schemeID="DK:SE" + DK-prefixed CVR
   *     TaxScheme/ID     = { @schemeAgencyID: '320',
   *                          @schemeID: 'urn:oioubl:id:taxschemeid-1.1',
   *                          #: '63' }  (Danish VAT code)
   *     TaxCategory/ID   = { @schemeAgencyID: '320',
   *                          @schemeID: 'urn:oioubl:id:taxcategoryid-1.1',
   *                          #: 'StandardRated' | 'ZeroRated' | ... }
   *     SellersItemIdentification/ID = @schemeAgencyID="9" @schemeID="GTIN"
   *                                     + GTIN value (when line.gtin is set)
   *     InvoiceLine      = includes cac:OrderLineReference, line-level
   *                        cac:TaxTotal, Price with BaseQuantity +
   *                        OrderableUnitFactorRate
   *
   *   'PEPPOL_BIS' — Peppol BIS Billing 3.0 (EN 16931 + Peppol extension).
   *     CustomizationID = 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0'
   *     ProfileID      = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0'  (plain string)
   *     InvoiceTypeCode = plain string ('380' | '381' | ...)
   *     (No AddressFormatCode, no PaymentChannelCode)
   *     EndpointID = @schemeID="0184" + bare CVR
   *     PartyTaxScheme/CompanyID = plain DK-prefixed VAT (e.g., "DK30518330")
   *     TaxScheme/ID = plain string 'VAT'
   *     TaxCategory/ID = plain string 'S' | 'Z' | ...
   *     (No SellersItemIdentification, no line-level TaxTotal)
   *
   * IMPORTANT — the OIOUBL CustomizationID is the LITERAL string
   * "OIOUBL-2.1" (NOT a URN, NOT "OIOUBL-2.02"). Sproom uses this to
   * identify the document as OIOUBL format. Using a URN like
   * "urn:oioubl:invoice:1.0" causes Sproom to return
   * "cannot find format for document".
   *
   * The OIOUBL format requires STRICTER attributes than Peppol BIS 3 —
   * each codelist/ID element needs @listID/@listAgencyID or
   * @schemeID/@schemeAgencyID attributes. Omitting them causes Sproom
   * schematron errors:
   *   - Missing @schemeID on ProfileID → "[W-LIB003] Invalid schemeID"
   *   - Missing @listID on InvoiceTypeCode → "[W-INV010] Invalid listID"
   *   - ... (many more)
   *
   * The choice must match the receiving network: NemHandel expects OIOUBL,
   * Peppol expects Peppol BIS 3. Setting the wrong format will cause the
   * receiving AP to reject the document.
   */
  format?: 'OIOUBL' | 'PEPPOL_BIS';

  /**
   * Buyer reference (cbc:BuyerReference). Peppol BIS 3 / EN 16931 rule
   * R003 requires a buyer reference OR a purchase order reference
   * (cac:OrderReference). If unset, the generator falls back to the
   * customer's identifier (CVR) so the document is always R003-compliant.
   * Wire a real value here once the Invoice model has a PO/buyer-reference field.
   */
  buyerReference?: string;
  
  // Supplier/Seller information
  supplier: {
    id: string;
    name: string;
    streetAddress?: string;
    city?: string;
    postalCode?: string;
    country?: string; // ISO country code, e.g., 'DK'
    vatNumber?: string; // Without country prefix
    contactEmail?: string;
    contactPhone?: string;
  };
  
  // Customer/Buyer information
  customer: {
    id: string;
    /**
     * Peppol endpoint scheme for the customer (e.g. '0184' for Danish
     * CVR, 'DK:DIGST' for Digitalstyrelsen B2G test receiver).
     * Defaults to '0184' (Danish CVR) if not set. Used in
     * <cbc:EndpointID schemeID="..."> and <cac:PartyIdentification>.
     * NOTE: For OIOUBL format, this is honored when set; otherwise
     * 'DK:CVR' (the OIOUBL-standard scheme ID for Danish CVR).
     */
    endpointScheme?: string;
    /**
     * Optional explicit endpoint identifier value to use for the
     * customer's EndpointID/PartyIdentification. When the endpoint
     * scheme is NOT 'DK:CVR'/'0184' (e.g. GLN, SE, P-nummer), this
     * should be set to the GLN/SE/P value — NOT the CVR. When unset,
     * falls back to `id` (which is normally the CVR).
     */
    endpointId?: string;
    name: string;
    streetAddress?: string;
    city?: string;
    postalCode?: string;
    country?: string;
    vatNumber?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  
  // Invoice line items
  lines: Array<{
    id: string;
    description: string;
    quantity: number;
    unitCode: string; // e.g., 'EA' (Each), 'HUR' (Hour), 'KGM' (Kilogram)
    unitPrice: number; // Price per unit excluding VAT
    vatPercent: number;
    vatCategoryCode: string; // 'S' = Standard rate, 'Z' = Zero rate, 'E' = Exempt
    /**
     * Optional GTIN/EAN item identifier. When set on the OIOUBL branch,
     * emitted as cac:SellersItemIdentification/cbc:ID with
     * @schemeAgencyID="9" @schemeID="GTIN" per the official example.
     * AlphaFlow's Invoice model has no GTIN field yet, so this is
     * currently undefined in practice.
     */
    gtin?: string;
  }>;
  
  // Totals
  //
  // CRITICAL OIOUBL vs Peppol BIS 3 SEMANTIC DIFFERENCE (Task 41):
  //
  //   In UBL 2.1, `cbc:LineExtensionAmount` and `cbc:TaxExclusiveAmount` are
  //   DIFFERENT elements with DIFFERENT semantics in OIOUBL 2.1 vs Peppol BIS 3:
  //
  //   • LineExtensionAmount = sum of line net amounts (pre-tax subtotal).
  //     This is the SAME in both formats — it's the sum of all
  //     cac:InvoiceLine/cbc:LineExtensionAmount values.
  //
  //   • TaxExclusiveAmount (OIOUBL) = TOTAL TAX (= sum of TaxSubtotal/TaxAmount).
  //     The OIOUBL 2.1 schematron rule F-INV127 requires:
  //       "Sum of TaxTotal/TaxSubtotal/TaxAmount elements MUST equal
  //        TaxExclusiveAmount"
  //     So in OIOUBL, TaxExclusiveAmount = taxTotal (NOT the pre-tax subtotal!).
  //     Official example: LineExtensionAmount=5050.00, TaxExclusiveAmount=1262.50,
  //                       TaxInclusiveAmount=6312.50 (= 5050 + 1262.5), PayableAmount=6312.50.
  //
  //   • TaxExclusiveAmount (Peppol BIS 3) = pre-tax subtotal (= LineExtensionAmount).
  //     Peppol BIS 3 / EN 16931 has the conventional European semantics where
  //     TaxExclusiveAmount = the amount EXCLUSIVE of tax (pre-tax).
  //
  //   To handle both semantics with one generator, the caller (buildOIOUBLData)
  //   populates:
  //     lineExtensionAmount  = subtotal (= sum of line amounts) — BOTH formats
  //     taxExclusiveAmount   = vatTotal (OIOUBL)  | subtotal (Peppol BIS 3)
  //     taxInclusiveAmount   = total (incl. tax) — BOTH formats
  //     payableAmount        = total (incl. tax) — BOTH formats
  //
  //   The generator then emits:
  //     cbc:LineExtensionAmount = data.lineExtensionAmount
  //     cbc:TaxExclusiveAmount  = data.taxExclusiveAmount  (vatTotal for OIOUBL ✓ F-INV127)
  //     cbc:TaxInclusiveAmount  = data.taxInclusiveAmount
  //     cbc:PayableAmount       = data.payableAmount
  //
  taxTotal: number; // Total VAT amount (= cbc:TaxAmount in cac:TaxTotal)
  payableAmount: number; // Total including VAT (= cbc:PayableAmount)
  lineExtensionAmount: number; // Sum of line net amounts (pre-tax subtotal). UBL 2.1 cbc:LineExtensionAmount. SAME for both formats.
  taxExclusiveAmount: number; // OIOUBL: total tax (= taxTotal, satisfies F-INV127). Peppol BIS 3: pre-tax subtotal (= lineExtensionAmount).
  taxInclusiveAmount: number; // Total including VAT (= payableAmount in practice)
  
  // Payment information
  paymentMeansCode?: string; // e.g., '42' = Payment to bank account (DK-R-005)
  paymentAccountId?: string; // Bank account number (IBAN or local)
  // Danish bank registration number (registreringsnummer, 4-digit bank code).
  // DK-R-006: mandatory for Danish suppliers when PaymentMeansCode is 31 or 42.
  // Emitted in cac:PayeeFinancialAccount/cac:FinancialInstitutionBranch/cbc:ID.
  bankRegistration?: string;
  paymentReference?: string; // Payment reference/KID
  
  // Currency
  currencyCode: string; // e.g., 'DKK'
}

// Default supplier information for testing
export const DEFAULT_SUPPLIER: OIOUBLInvoiceData['supplier'] = {
  id: 'DK12345678',
  name: 'Dansk Bogholderi ApS',
  streetAddress: 'Hovedgaden 123',
  city: 'København',
  postalCode: '1000',
  country: 'DK',
  vatNumber: 'DK12345678',
  contactEmail: 'info@danskbogholderi.dk',
  contactPhone: '+45 12 34 56 78',
};

// Default customer information for testing
export const DEFAULT_CUSTOMER: OIOUBLInvoiceData['customer'] = {
  id: 'CUST001',
  name: 'Kunde ApS',
  streetAddress: 'Strøget 45',
  city: 'Aarhus',
  postalCode: '8000',
  country: 'DK',
  vatNumber: 'DK87654321',
  contactEmail: 'kunde@example.dk',
};

// ─── OIOUBL HELPER FUNCTIONS ─────────────────────────────────────

/**
 * Generate a deterministic UUID v5-format string from a seed.
 *
 * Used to populate cbc:UUID elements in OIOUBL 2.1 (Invoice/UUID and
 * OrderReference/UUID). The same seed always produces the same UUID —
 * important so that re-generating the XML for the same invoice (e.g.,
 * on retry) produces the same UUID and the receiving AP treats it as
 * a retransmission of the same instance rather than a brand-new invoice.
 *
 * Returns a UUID-formatted string (8-4-4-4-12 hex) derived from the SHA-1
 * of the seed, with version 5 (name-based with SHA-1) and RFC 4122 variant
 * bits set, matching the format of the official Erhvervsstyrelsen example
 * (e.g., "9756b4d0-8815-1029-857a-e388fe63f399").
 */
function deterministicUuid(seed: string): string {
  const hash = createHash('sha1').update(seed).digest();
  // Per RFC 4122 §4.3 (UUID v5 layout):
  //   - byte 6 high nibble = version (5 = name-based with SHA-1)
  //   - byte 8 high bits   = variant (10 = RFC 4122)
  hash[6] = (hash[6] & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8] & 0x3f) | 0x80; // variant RFC 4122
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Ensure a CVR/VAT value has the "DK" country prefix.
 *
 * For OIOUBL schemeID="DK:CVR" and schemeID="DK:SE", the value MUST
 * start with "DK" (e.g., "DK16356706"). AlphaFlow stores the bare CVR
 * (e.g., "16356706") — this helper adds the prefix when missing.
 *
 * If the value already starts with "DK" (case-insensitive), it's returned
 * unchanged (no double-prefix). If the value is empty/undefined, returns undefined.
 */
function ensureDkPrefix(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.toUpperCase().startsWith('DK')) return trimmed;
  return `DK${trimmed}`;
}

/**
 * Map Peppol BIS / UN/ECE 5301 VAT category codes to OIOUBL 2.1 tax
 * category IDs (codelist urn:oioubl:codelist:taxcategoryid-1.1).
 *
 * OIOUBL uses full names instead of single letters:
 *   S  → StandardRated (standard rate, e.g., 25% Danish VAT)
 *   Z  → ZeroRated (zero rate)
 *   E  → ExemptFromTax (exempt from VAT)
 *   AE → ReverseCharge (VAT reverse charge)
 *   K  → ConditionalExemptFromTax (intra-community supply)
 *   G  → FreeExportItemTax (export outside EU)
 *   O  → OutsideScopeTax (not subject to VAT)
 *
 * Default: StandardRated (safest for non-zero VAT).
 */
function toOIOUBLTaxCategoryId(code: string | undefined): string {
  switch (code) {
    case 'S':  return 'StandardRated';
    case 'Z':  return 'ZeroRated';
    case 'E':  return 'ExemptFromTax';
    case 'AE': return 'ReverseCharge';
    case 'K':  return 'ConditionalExemptFromTax';
    case 'G':  return 'FreeExportItemTax';
    case 'O':  return 'OutsideScopeTax';
    default:   return 'StandardRated';
  }
}

// ─── OIOUBL BUILDING BLOCKS (structured attribute objects) ────────

/**
 * OIOUBL TaxScheme/ID structured object — Danish VAT (code "63").
 *   <cbc:ID schemeAgencyID="320" schemeID="urn:oioubl:id:taxschemeid-1.1">63</cbc:ID>
 */
const OIOUBL_TAX_SCHEME_ID = {
  '@schemeAgencyID': '320',
  '@schemeID': 'urn:oioubl:id:taxschemeid-1.1',
  '#': '63',
};

/**
 * OIOUBL AddressFormatCode structured object — StructuredDK address format.
 *   <cbc:AddressFormatCode listAgencyID="320" listID="urn:oioubl:codelist:addressformatcode-1.1">StructuredDK</cbc:AddressFormatCode>
 */
const OIOUBL_ADDRESS_FORMAT_CODE = {
  '@listAgencyID': '320',
  '@listID': 'urn:oioubl:codelist:addressformatcode-1.1',
  '#': 'StructuredDK',
};

/**
 * OIOUBL PaymentChannelCode structured object — Danish bank payment channel.
 *   <cbc:PaymentChannelCode listAgencyID="320" listID="urn:oioubl:codelist:paymentchannelcode-1.1">DK:BANK</cbc:PaymentChannelCode>
 */
const OIOUBL_PAYMENT_CHANNEL_CODE = {
  '@listAgencyID': '320',
  '@listID': 'urn:oioubl:codelist:paymentchannelcode-1.1',
  '#': 'DK:BANK',
};

/**
 * Build the OIOUBL InvoiceTypeCode structured object.
 *   <cbc:InvoiceTypeCode listAgencyID="320" listID="urn:oioubl:codelist:invoicetypecode-1.1">380</cbc:InvoiceTypeCode>
 */
function buildOioiublInvoiceTypeCode(typeCode: string) {
  return {
    '@listAgencyID': '320',
    '@listID': 'urn:oioubl:codelist:invoicetypecode-1.1',
    '#': typeCode,
  };
}

/**
 * Build the OIOUBL TaxCategory/ID structured object.
 *   <cbc:ID schemeAgencyID="320" schemeID="urn:oioubl:id:taxcategoryid-1.1">StandardRated</cbc:ID>
 */
function buildOioiublTaxCategoryId(peppolCode: string) {
  return {
    '@schemeAgencyID': '320',
    '@schemeID': 'urn:oioubl:id:taxcategoryid-1.1',
    '#': toOIOUBLTaxCategoryId(peppolCode),
  };
}

/**
 * Build the OIOUBL SellersItemIdentification/ID structured object.
 *   <cbc:ID schemeAgencyID="9" schemeID="GTIN">5712345780121</cbc:ID>
 */
function buildOioiublSellersItemId(gtin: string) {
  return {
    '@schemeAgencyID': '9',
    '@schemeID': 'GTIN',
    '#': gtin,
  };
}

// ─── POSTAL ADDRESS (OIOUBL vs Peppol BIS 3) ──────────────────────

/**
 * Parse a Danish street address string into street name + building number.
 *
 * AlphaFlow stores addresses as a single string (e.g., "Vildvej 234, st."
 * or "Leverandørvej 11"). OIOUBL's StructuredDK format requires separate
 * `cbc:StreetName` and `cbc:BuildingNumber` elements. Sproom's F-LIB035
 * schematron rule rejects StructuredDK addresses that have neither.
 *
 * Danish address formats handled:
 *   "Street 123"             → street="Street", number="123"
 *   "Street 123, 3."         → street="Street", number="123" (floor dropped)
 *   "Street 123A"            → street="Street", number="123A"
 *   "Street 12 A"            → street="Street", number="12 A"
 *   "Street-name 123, st."   → street="Street-name", number="123"
 *
 * If no building number can be parsed, returns the full address as the
 * street name and `buildingNumber: undefined`. The caller should then
 * OMIT the AddressFormatCode element (so the F-LIB035 rule doesn't fire)
 * OR switch to "UnstructuredDK" format.
 */
function parseDanishStreetAddress(address: string | undefined): {
  streetName: string;
  buildingNumber?: string;
} {
  if (!address || !address.trim()) {
    return { streetName: 'Unknown' };
  }
  // Strip floor/apartment info — everything after the first comma.
  // "Vildvej 234, st." → "Vildvej 234"
  const mainAddress = address.split(',')[0].trim();

  // Match pattern: "Street Name 123" or "Street Name 123A" — the
  // building number is the LAST whitespace-separated token that
  // starts with a digit (followed by an optional letter).
  const trailingMatch = mainAddress.match(/^(.+?)\s+(\d+[A-Za-z]?)\s*$/);
  if (trailingMatch) {
    return {
      streetName: trailingMatch[1].trim(),
      buildingNumber: trailingMatch[2],
    };
  }

  // Fallback: try to find a building number anywhere in the address.
  // Useful for formats like "123 Street Name" (rare in DK but defensive).
  const anywhereMatch = mainAddress.match(/\b(\d+[A-Za-z]?)\b/);
  if (anywhereMatch) {
    const num = anywhereMatch[0];
    const idx = mainAddress.indexOf(num);
    const street = mainAddress.substring(0, idx).trim();
    return {
      streetName: street || 'Unknown',
      buildingNumber: num,
    };
  }

  // No building number found — return the full address as street name.
  return { streetName: mainAddress };
}

/**
 * Build the cac:PostalAddress block. For OIOUBL, includes the
 * AddressFormatCode element (StructuredDK) and emits it FIRST per the
 * UBL 2.1 schema sequence. For Peppol BIS 3, omits AddressFormatCode.
 *
 * F-LIB035 schematron rule (Sproom): if AddressFormatCode = StructuredDK,
 * the address MUST have either a BuildingNumber or a Postbox element.
 * To comply:
 *   - Parse the building number from the street address.
 *   - If parsing succeeds → emit StructuredDK + StreetName + BuildingNumber.
 *   - If parsing fails → OMIT AddressFormatCode entirely (so the rule
 *     doesn't fire). The address is still valid OIOUBL, just unstructured.
 */
function buildPostalAddress(
  data: { streetAddress?: string; city?: string; postalCode?: string; country?: string },
  currencyCode: string,
  isPeppolBis: boolean,
): Record<string, unknown> {
  void currencyCode; // reserved for future use (no currency in PostalAddress)
  const parsed = parseDanishStreetAddress(data.streetAddress);
  const hasBuildingNumber = !!parsed.buildingNumber;

  return {
    // Only emit AddressFormatCode=StructuredDK when we have a BuildingNumber
    // to satisfy F-LIB035. If parsing failed, OMIT AddressFormatCode so
    // the rule doesn't fire (the address is still valid OIOUBL).
    ...(!isPeppolBis && hasBuildingNumber
      ? { 'cbc:AddressFormatCode': OIOUBL_ADDRESS_FORMAT_CODE }
      : {}),
    'cbc:StreetName': parsed.streetName,
    // Emit BuildingNumber only when we successfully parsed one.
    ...(!isPeppolBis && parsed.buildingNumber
      ? { 'cbc:BuildingNumber': parsed.buildingNumber }
      : {}),
    'cbc:CityName': data.city || 'Unknown',
    'cbc:PostalZone': data.postalCode || '0000',
    'cac:Country': {
      'cbc:IdentificationCode': data.country || 'DK',
    },
  };
}

// ─── TAX SUBTOTALS ───────────────────────────────────────────────

/**
 * Generate tax subtotals grouped by VAT rate. For OIOUBL, the TaxCategory/ID
 * is a structured object with @schemeAgencyID + @schemeID + value (StandardRated/
 * ZeroRated/etc.). For Peppol BIS 3, it's a plain string ('S', 'Z', etc.).
 *
 * The TaxScheme/ID for OIOUBL uses the structured object form (Danish VAT code 63
 * with schemeID/schemeAgencyID attributes). For Peppol BIS 3, plain 'VAT'.
 */
function generateTaxSubtotals(
  data: OIOUBLInvoiceData,
  isPeppolBis: boolean,
): Record<string, unknown>[] | Record<string, unknown> {
  // Group lines by VAT rate + category code
  const vatGroups = new Map<string, { taxable: number; tax: number; percent: number; code: string }>();
  for (const line of data.lines) {
    const key = `${line.vatPercent}-${line.vatCategoryCode}`;
    const lineAmount = Number(line.quantity) * Number(line.unitPrice);
    const vatAmount = lineAmount * Number(line.vatPercent) / 100;
    const group = vatGroups.get(key) || {
      taxable: 0,
      tax: 0,
      percent: line.vatPercent,
      code: line.vatCategoryCode,
    };
    group.taxable += lineAmount;
    group.tax += vatAmount;
    vatGroups.set(key, group);
  }

  const subtotals = Array.from(vatGroups.values()).map(group => ({
    'cbc:TaxableAmount': {
      '@currencyID': data.currencyCode,
      '#': group.taxable.toFixed(2),
    },
    'cbc:TaxAmount': {
      '@currencyID': data.currencyCode,
      '#': group.tax.toFixed(2),
    },
    'cac:TaxCategory': {
      'cbc:ID': isPeppolBis ? group.code : buildOioiublTaxCategoryId(group.code),
      'cbc:Percent': group.percent.toString(),
      'cac:TaxScheme': {
        'cbc:ID': isPeppolBis ? 'VAT' : OIOUBL_TAX_SCHEME_ID,
        ...(isPeppolBis ? {} : { 'cbc:Name': 'Moms' }),
      },
    },
  }));

  // If only one group, return it directly (not as array)
  return subtotals.length === 1 ? subtotals[0] : subtotals;
}

// ─── MAIN GENERATOR ───────────────────────────────────────────────

/**
 * Generate OIOUBL Invoice XML string.
 *
 * The format field on `data` selects between the OIOUBL 2.1 format
 * (Danish NemHandel, default) and the Peppol BIS 3 format (cross-border).
 * Defaults to OIOUBL when unset.
 */
export function generateOIOUBL(data: OIOUBLInvoiceData): string {
  // ── Resolve format → (CustomizationID, ProfileID, InvoiceTypeCode) ──
  //
  // Default to OIOUBL — the function name says so, and Danish-to-Danish
  // sends via NemHandel expect OIOUBL format. Callers that need to send
  // cross-border via Peppol should pass `format: 'PEPPOL_BIS'` explicitly.
  //
  // IMPORTANT — the OIOUBL CustomizationID is a LITERAL STRING, not a URN:
  //   "OIOUBL-2.1" (per the official Erhvervsstyrelsen example — Task 37
  //   changed from the older "OIOUBL-2.02" guess to the actual value
  //   used by Erhvervsstyrelsen's reference test file).
  // Sproom uses the CustomizationID to identify the document format. If
  // the value doesn't match the OIOUBL standard's literal string, Sproom
  // returns "cannot find format for document".
  //
  // The ProfileID structure differs between the two formats:
  //   OIOUBL: ProfileID element has @schemeID + @schemeAgencyID attributes
  //           AND a text value (NES Profile 5 URN). Sproom's W-LIB003
  //           schematron rule rejects ProfileID elements that lack the
  //           schemeID attribute.
  //   PEPPOL_BIS: ProfileID is a plain string URN (no attributes).
  const fmt = data.format ?? 'OIOUBL';
  const isPeppolBis = fmt === 'PEPPOL_BIS';

  // ── Credit note detection (Task 43 root-cause fix for F-INV011) ──
  //
  // In OIOUBL 2.1, credit notes are a SEPARATE document type — they use
  // the <CreditNote> root element (in namespace ...CreditNote-2) and
  // <cac:CreditNoteLine> line items with <cbc:CreditedQuantity>, and
  // they OMIT the <cbc:InvoiceTypeCode> element entirely (the document
  // IS the type — no code needed). The official Erhvervsstyrelsen
  // reference example is at docs/SBD-OIOUBL-CreditNote-valid.xml.
  //
  // Before Task 43, the generator emitted a credit note as an <Invoice>
  // document with InvoiceTypeCode=381. Sproom rejects this with
  // "[F-INV011] Invalid InvoiceTypeCode: '381'" because in the OIOUBL
  // codelist urn:oioubl:codelist:invoicetypecode-1.1, 381 is NOT a valid
  // value — credit notes have their own document type.
  //
  // In Peppol BIS 3, credit notes ARE expressed as <Invoice> with
  // InvoiceTypeCode=381 (Peppol BIS 3 uses the Invoice document type
  // for both invoices and credit notes, distinguished only by the code).
  // So the CreditNote root element substitution applies ONLY to the
  // OIOUBL branch.
  //
  // isCreditNote:        data.invoiceTypeCode === '381' (both formats).
  // useCreditNoteRoot:   only on the OIOUBL branch — switches the root
  //                      element, omits InvoiceTypeCode, switches line
  //                      item element + quantity element names.
  const isCreditNote = data.invoiceTypeCode === '381';
  const useCreditNoteRoot = !isPeppolBis && isCreditNote;
  const rootElementName = useCreditNoteRoot ? 'CreditNote' : 'Invoice';
  const rootNamespace = useCreditNoteRoot
    ? 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2'
    : 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
  // Line item element name — OIOUBL CreditNote uses cac:CreditNoteLine
  // with cbc:CreditedQuantity; everything else (Invoice OIOUBL, Invoice
  // Peppol BIS 3, CreditNote Peppol BIS 3) uses cac:InvoiceLine with
  // cbc:InvoicedQuantity.
  const lineItemElementName = useCreditNoteRoot
    ? 'cac:CreditNoteLine'
    : 'cac:InvoiceLine';
  const quantityElementName = useCreditNoteRoot
    ? 'cbc:CreditedQuantity'
    : 'cbc:InvoicedQuantity';

  // CustomizationID — literal string for OIOUBL ('OIOUBL-2.1' per the
  // official Erhvervsstyrelsen example), URN for Peppol BIS 3. Same value
  // is used for both Invoice and CreditNote root elements — the document
  // type is distinguished by the root element, not by the CustomizationID.
  const customizationId = isPeppolBis
    ? 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0'
    : 'OIOUBL-2.1';
  // ProfileID is an object for OIOUBL (with @schemeID + @schemeAgencyID
  // attributes) and a plain string for Peppol BIS 3 (no attributes).
  // xmlbuilder2 handles both shapes — the `#` key denotes element text
  // when attributes are also present.
  const profileId: string | { '@schemeID': string; '@schemeAgencyID': string; '#': string } =
    isPeppolBis
      ? 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0'
      : {
          // OIOUBL 2.1 — Danish NemHandel eDelivery format.
          // schemeID = the profile naming scheme (1.2 = NES profiles)
          // schemeAgencyID = 320 (Danish Business Authority, ERST)
          // # = the actual profile URN (NES Profile 5 Basic Billing)
          '@schemeID': 'urn:oioubl:id:profileid-1.2',
          '@schemeAgencyID': '320',
          '#': 'urn:www.nesubl.eu:profiles:profile5:ver2.0',
        };

  // InvoiceTypeCode: OIOUBL needs @listAgencyID + @listID attrs (W-INV010),
  // Peppol BIS 3 accepts a plain string.
  const invoiceTypeCode = isPeppolBis
    ? (data.invoiceTypeCode || '380')
    : buildOioiublInvoiceTypeCode(data.invoiceTypeCode || '380');

  // ── DK-prefixed CVR values for OIOUBL scheme IDs ──
  //
  // OIOUBL schemeID="DK:CVR" and schemeID="DK:SE" require the value to
  // start with "DK" (e.g., "DK16356706"). AlphaFlow stores the bare CVR
  // (e.g., "16356706") in `data.supplier.id` / `data.customer.id` and
  // the DK-prefixed VAT (e.g., "DK16356706") in `vatNumber`. We ensure
  // the DK prefix is always present for OIOUBL.
  const supplierIdDk = isPeppolBis
    ? data.supplier.id
    : (ensureDkPrefix(data.supplier.id) || data.supplier.id);
  const supplierVatDk = isPeppolBis
    ? (data.supplier.vatNumber || '')
    : (ensureDkPrefix(data.supplier.vatNumber) || ensureDkPrefix(data.supplier.id) || '');

  // Customer endpoint identifier — derive from the scheme:
  //   • DK:CVR / 0184  → use the CVR (DK-prefixed for OIOUBL, bare for Peppol)
  //   • DK:GLN / 0088  → use the GLN/EAN value (endpointId)
  //   • DK:SE / 9901   → use the SE number (endpointId)
  //   • DK:P  / 9904   → use the P-nummer (endpointId)
  // The caller passes the non-CVR identifier via `data.customer.endpointId`.
  // When unset, we fall back to `data.customer.id` (CVR) with DK-prefixing
  // applied for OIOUBL.
  const customerIsCvrScheme = !data.customer.endpointScheme
    || data.customer.endpointScheme === 'DK:CVR'
    || data.customer.endpointScheme === '0184';
  const customerRawId = customerIsCvrScheme
    ? (data.customer.id || '')
    : (data.customer.endpointId || data.customer.id || '');
  const customerIdDk = isPeppolBis
    ? customerRawId
    : (customerIsCvrScheme
        ? (ensureDkPrefix(customerRawId) || customerRawId)
        : customerRawId);

  // EndpointID + PartyIdentification scheme IDs:
  //   OIOUBL   → DK:* scheme (DK:CVR, DK:GLN, DK:SE, DK:P)
  //   PEPPOL_BIS → ISO 6523 ICD code (0184, 0088, 9901, 9904)
  // The caller may pass either form (DK:* or ICD); we normalize to the
  // format-appropriate value below.
  const supplierEndpointScheme = isPeppolBis ? '0184' : 'DK:CVR';
  const normalizeCustomerScheme = (scheme: string | undefined): string => {
    if (!scheme) return isPeppolBis ? '0184' : 'DK:CVR';
    // Map DK:* ↔ ICD codes based on the output format.
    const dkToIcd: Record<string, string> = {
      'DK:CVR': '0184',
      'DK:GLN': '0088',
      'DK:SE': '9901',
      'DK:P': '9904',
    };
    const icdToDk: Record<string, string> = {
      '0184': 'DK:CVR',
      '0088': 'DK:GLN',
      '9901': 'DK:SE',
      '9904': 'DK:P',
    };
    if (isPeppolBis) {
      return dkToIcd[scheme] ?? scheme; // already an ICD code, or unknown → pass through
    } else {
      return icdToDk[scheme] ?? scheme; // already a DK:* scheme, or unknown → pass through
    }
  };
  const customerEndpointScheme = normalizeCustomerScheme(data.customer.endpointScheme);

  // PartyTaxScheme CompanyID scheme ID:
  //   OIOUBL → 'DK:SE'  (Danish SE/VAT identifier scheme)
  //   PEPPOL_BIS → plain DK-prefixed string (no @schemeID)
  //   Value: DK-prefixed VAT (e.g., "DK16356706")
  // PartyLegalEntity CompanyID scheme ID:
  //   OIOUBL → 'DK:CVR'  (Danish CVR scheme)
  //   PEPPOL_BIS → '0184'  (ISO 6523 ICD for Danish CVR)
  //   Value: DK-prefixed CVR (OIOUBL) or bare CVR (PEPPOL_BIS — DK-R-014)

  // ── BUILD ROOT DOCUMENT OBJECT ──
  //
  // The OIOUBL branch produces XML matching the official Erhvervsstyrelsen
  // reference examples at:
  //   docs/SBD-OIOUBL-Invoice-valid.xml     (for invoices)
  //   docs/SBD-OIOUBL-CreditNote-valid.xml  (for credit notes — Task 43)
  // The Peppol BIS branch preserves the original EN 16931 / Peppol BIS 3
  // structure unchanged.
  //
  // OIOUBL-specific structural elements added in Task 41 (matching the
  // official example) — ALL emitted ONLY on the OIOUBL branch:
  //   • cbc:CopyIndicator=false  (after cbc:ID, before cbc:UUID)
  //   • cbc:UUID                 (deterministic, derived from invoiceId)
  //   • cbc:AccountingCost       (synthetic, derived from invoiceId)
  //   • cac:OrderReference       (with cbc:ID + cbc:UUID + cbc:IssueDate)
  //   • cac:Delivery             (with cbc:ActualDeliveryDate=issueDate)
  //   • cbc:ID="1" in PaymentMeans (first child)
  //   • cac:PaymentTerms        (with cbc:ID + cbc:PaymentMeansID + cbc:Amount)
  // OIOUBL also OMITS cbc:BuyerReference (the OrderReference above serves
  // the same purpose and matches the official example).
  //
  // OIOUBL CreditNote-specific changes added in Task 43:
  //   • Root element name switches from <Invoice> to <CreditNote> with the
  //     CreditNote-2 namespace. xmlbuilder2 supports computed object keys
  //     ({ [rootElementName]: { ... } }) so the same body builds both.
  //   • cbc:InvoiceTypeCode is OMITTED entirely (the document IS the type,
  //     no code needed — Sproom would otherwise reject with [F-INV011]
  //     "Invalid InvoiceTypeCode: '381'" because 381 is not in the
  //     urn:oioubl:codelist:invoicetypecode-1.1 codelist).
  //   • Line items use <cac:CreditNoteLine> with <cbc:CreditedQuantity>
  //     instead of <cac:InvoiceLine> with <cbc:InvoicedQuantity>.
  //   • All other elements (CustomizationID, ProfileID, parties, totals,
  //     payment means, BillingReference) are unchanged.
  //
  // The PRIMARY semantic fix (Task 41) is in LegalMonetaryTotal:
  //   cbc:LineExtensionAmount = data.lineExtensionAmount (sum of line amounts)
  //   cbc:TaxExclusiveAmount  = data.taxExclusiveAmount  (= vatTotal for OIOUBL!)
  // For OIOUBL, F-INV127 requires: Sum(TaxSubtotal/TaxAmount) = TaxExclusiveAmount.
  // buildOIOUBLData sets taxExclusiveAmount=vatTotal for OIOUBL → F-INV127 satisfied.
  const doc = {
    [rootElementName]: {
      '@xmlns': rootNamespace,
      '@xmlns:cac': 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
      '@xmlns:cbc': 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',

      // ── Document identification ───────────────────────────────
      // UBL 2.1 InvoiceType sequence: UBLVersionID, CustomizationID,
      // ProfileID, ID, CopyIndicator, UUID, IssueDate, IssueTime,
      // InvoiceTypeCode, Note, DocumentCurrencyCode, AccountingCostCode,
      // AccountingCost, LineCountNumeric, OrderReference, BillingReference, ...
      'cbc:UBLVersionID': '2.1',
      'cbc:CustomizationID': customizationId,
      'cbc:ProfileID': profileId,
      'cbc:ID': data.invoiceId,
      // OIOUBL only — CopyIndicator=false matches the official example.
      ...(isPeppolBis ? {} : { 'cbc:CopyIndicator': 'false' }),
      // OIOUBL only — UUID is a deterministic instance identifier derived
      // from the invoiceId (deterministicUuid helper). Stable across
      // re-generations so retries produce the same UUID.
      ...(isPeppolBis ? {} : { 'cbc:UUID': deterministicUuid(`invoice:${data.invoiceId}`) }),
      'cbc:IssueDate': data.issueDate,

      // DueDate MUST come right after IssueDate per the UBL 2.1 schema
      // sequence (position 8, before DocumentCurrencyCode at position 10).
      // Emitting it AFTER DocumentCurrencyCode causes Sproom's XSD validation
      // to reject the document: "invalid child element 'DueDate' ... expected:
      // TaxCurrencyCode, PricingCurrencyCode, ...". Not emitted for credit
      // notes (381) — they have no due date.
      ...(data.dueDate && data.invoiceTypeCode !== '381' && { 'cbc:DueDate': data.dueDate }),

      // InvoiceTypeCode — OIOUBL needs @listAgencyID + @listID attrs
      // (W-INV010 schematron rule), Peppol BIS 3 accepts a plain string.
      // The UBL 2.1 / Peppol BIS 3 XSD lax-allows it — sequence-validated
      // known elements skip past it, so its position relative to DueDate
      // is not sequence-critical.
      //
      // OMITTED for OIOUBL credit notes (Task 43) — OIOUBL credit notes
      // are a separate <CreditNote> document type with NO InvoiceTypeCode
      // element. Emitting InvoiceTypeCode=381 on a CreditNote causes
      // Sproom to reject with [F-INV011] because 381 is not a valid
      // value in urn:oioubl:codelist:invoicetypecode-1.1.
      //
      // Peppol BIS 3 still uses InvoiceTypeCode=381 on the <Invoice>
      // root element (Peppol BIS 3 has no separate CreditNote document
      // type — invoices and credit notes are both <Invoice> documents
      // distinguished only by the InvoiceTypeCode).
      ...(useCreditNoteRoot
        ? {}
        : { 'cbc:InvoiceTypeCode': invoiceTypeCode }),
      'cbc:DocumentCurrencyCode': data.currencyCode,

      // OIOUBL only — AccountingCost (synthetic value derived from the
      // invoiceId, matching the official example's structure). AlphaFlow
      // has no separate accounting cost-center field; we use the invoiceId
      // as a routing reference. The element is optional in UBL 2.1.
      ...(isPeppolBis ? {} : { 'cbc:AccountingCost': data.invoiceId }),

      // OIOUBL only — OrderReference (with ID, UUID, IssueDate). Matches
      // the official example's structure. The ID uses the invoiceId as a
      // synthetic PO reference (AlphaFlow has no separate PO field).
      // For Peppol BIS 3, R003 requires BuyerReference OR OrderReference —
      // the Peppol branch keeps using BuyerReference (below) since we have
      // no real PO data.
      ...(isPeppolBis ? {} : {
        'cac:OrderReference': {
          'cbc:ID': data.invoiceId,
          'cbc:UUID': deterministicUuid(`order:${data.invoiceId}`),
          'cbc:IssueDate': data.issueDate,
        },
      }),

      // PEPPOL_BIS only — BuyerReference. Peppol BIS 3 R003 requires
      // BuyerReference OR OrderReference. AlphaFlow has no PO/buyer-reference
      // field, so we emit BuyerReference using the customer's identifier (CVR).
      // OIOUBL: omitted (the OrderReference above serves the same purpose
      // and matches the official example which has no BuyerReference).
      ...(isPeppolBis ? { 'cbc:BuyerReference': data.buyerReference || data.customer.id } : {}),

      // ── Credit note: BillingReference ────────────────────────
      // cac:BillingReference contains cac:InvoiceDocumentReference (an
      // AGGREGATE component — CommonAggregateComponents-2, NOT basic).
      // Using 'cbc:InvoiceDocumentReference' emits it in the wrong
      // namespace → Sproom XSD rejects with "has invalid child element
      // 'InvoiceDocumentReference' in namespace '...CommonBasicComponents-2'".
      ...(data.invoiceTypeCode === '381' && {
        'cac:BillingReference': {
          'cac:InvoiceDocumentReference': {
            'cbc:ID': data.originalInvoiceNumber || data.invoiceId,
          },
        },
      }),
      
      // ── Supplier/Seller Party ────────────────────────────────
      'cac:AccountingSupplierParty': {
        'cac:Party': {
          // EndpointID — OIOUBL: @schemeID="DK:CVR" + DK-prefixed value
          //                PEPPOL_BIS: @schemeID="0184" + bare CVR
          'cbc:EndpointID': {
            '@schemeID': supplierEndpointScheme,
            '#': supplierIdDk,
          },
          'cac:PartyIdentification': {
            'cbc:ID': {
              '@schemeID': supplierEndpointScheme,
              '#': supplierIdDk,
            },
          },
          'cac:PartyName': {
            'cbc:Name': data.supplier.name,
          },
          // PostalAddress — OIOUBL includes AddressFormatCode (StructuredDK)
          'cac:PostalAddress': buildPostalAddress(data.supplier, data.currencyCode, isPeppolBis),
          // PartyTaxScheme — OIOUBL: @schemeID="DK:SE" on CompanyID,
          //                          TaxScheme/ID = structured { schemeID, 63 }
          //                        PEPPOL_BIS: plain CompanyID + plain 'VAT'
          'cac:PartyTaxScheme': {
            'cbc:CompanyID': isPeppolBis
              ? supplierVatDk
              : {
                  '@schemeID': 'DK:SE',
                  '#': supplierVatDk,
                },
            'cac:TaxScheme': {
              'cbc:ID': isPeppolBis ? 'VAT' : OIOUBL_TAX_SCHEME_ID,
              ...(isPeppolBis ? {} : { 'cbc:Name': 'Moms' }),
            },
          },
          'cac:PartyLegalEntity': {
            'cbc:RegistrationName': data.supplier.name,
            // DK-R-014 (Peppol BIS 3): PartyLegalEntity/CompanyID must
            // specify schemeID="0184" (DK CVR). The value is the bare
            // 8-digit CVR (data.supplier.id).
            // OIOUBL: @schemeID="DK:CVR" + DK-prefixed CVR value.
            'cbc:CompanyID': {
              '@schemeID': isPeppolBis ? '0184' : 'DK:CVR',
              '#': isPeppolBis ? data.supplier.id : supplierIdDk,
            },
          },
          ...(data.supplier.contactEmail || data.supplier.contactPhone
            ? {
                // UBL 2.1 Contact sequence: ID, Name, Telephone, Telefax,
                // ElectronicMail, Note, OtherCommunication. Telephone MUST
                // come before ElectronicMail — emitting ElectronicMail first
                // caused Sproom's XSD to reject with "invalid child element
                // 'Telephone' ... expected: Note / OtherCommunication".
                //
                // OIOUBL F-INV051 (Sproom): AccountingSupplierParty/Contact/ID
                // must contain a value when the Contact element is present.
                // We use the supplier's CVR (data.supplier.id) as a synthetic
                // contact identifier — AlphaFlow doesn't track individual
                // contact persons, just the company.
                'cac:Contact': {
                  'cbc:ID': data.supplier.id || '1',
                  'cbc:Name': data.supplier.name,
                  ...(data.supplier.contactPhone && {
                    'cbc:Telephone': data.supplier.contactPhone,
                  }),
                  ...(data.supplier.contactEmail && {
                    'cbc:ElectronicMail': data.supplier.contactEmail,
                  }),
                },
              }
            : {}),
        },
      },
      
      // ── Customer/Buyer Party ────────────────────────────────
      //
      // The official OIOUBL 2.1 example at docs/SBD-OIOUBL-Invoice-valid.xml
      // shows the customer party with ONLY: EndpointID, PartyIdentification,
      // PartyName, PostalAddress, Contact — NO PartyTaxScheme, NO
      // PartyLegalEntity. Both are optional in UBL 2.1 / OIOUBL 2.1.
      //
      // For OIOUBL we match the example (omit PartyTaxScheme + PartyLegalEntity
      // for the customer). For Peppol BIS 3 we keep the previous behavior
      // (PartyLegalEntity always, PartyTaxScheme when customer has VAT).
      'cac:AccountingCustomerParty': {
        'cac:Party': {
          'cbc:EndpointID': {
            '@schemeID': customerEndpointScheme,
            '#': customerIdDk,
          },
          'cac:PartyIdentification': {
            'cbc:ID': {
              '@schemeID': customerEndpointScheme,
              '#': customerIdDk,
            },
          },
          'cac:PartyName': {
            'cbc:Name': data.customer.name,
          },
          'cac:PostalAddress': buildPostalAddress(data.customer, data.currencyCode, isPeppolBis),
          // Peppol BIS 3 only: optional PartyTaxScheme when customer has VAT.
          ...(isPeppolBis && data.customer.vatNumber
            ? {
                'cac:PartyTaxScheme': {
                  'cbc:CompanyID': data.customer.vatNumber,
                  'cac:TaxScheme': {
                    'cbc:ID': 'VAT',
                  },
                },
              }
            : {}),
          // Peppol BIS 3 only: PartyLegalEntity (with CompanyID when CVR present).
          // OIOUBL: omit entirely (matches the official example).
          ...(isPeppolBis
            ? {
                'cac:PartyLegalEntity': {
                  'cbc:RegistrationName': data.customer.name,
                  ...(data.customer.vatNumber && {
                    'cbc:CompanyID': {
                      '@schemeID': '0184',
                      '#': data.customer.id,
                    },
                  }),
                },
              }
            : {}),
          ...(data.customer.contactEmail || data.customer.contactPhone
            ? {
                // OIOUBL F-INV051 (Sproom): AccountingCustomerParty/Contact/ID
                // must contain a value when the Contact element is present.
                // We use the customer's CVR (data.customer.id) as a synthetic
                // contact identifier — AlphaFlow doesn't track individual
                // contact persons, just the company.
                //
                // UBL 2.1 Contact sequence: ID, Name, Telephone, Telefax,
                // ElectronicMail, Note, OtherCommunication.
                'cac:Contact': {
                  'cbc:ID': data.customer.id || '1',
                  'cbc:Name': data.customer.name,
                  ...(data.customer.contactPhone && {
                    'cbc:Telephone': data.customer.contactPhone,
                  }),
                  ...(data.customer.contactEmail && {
                    'cbc:ElectronicMail': data.customer.contactEmail,
                  }),
                },
              }
            : {}),
        },
      },
      
      // ── Delivery ─────────────────────────────────────────────
      //
      // OIOUBL only — cac:Delivery with cbc:ActualDeliveryDate, matching
      // the official example. AlphaFlow doesn't have a separate delivery
      // date field; we use the invoice issueDate as a synthetic delivery
      // date (the delivery is implied to have happened on or before the
      // invoice date). The element is optional in UBL 2.1.
      //
      // UBL 2.1 Invoice sequence: AccountingCustomerParty, ...,
      // Delivery, ..., PaymentMeans, PaymentTerms, TaxTotal, ...
      ...(isPeppolBis ? {} : {
        'cac:Delivery': {
          'cbc:ActualDeliveryDate': data.issueDate,
        },
      }),

      // ── Payment Means ────────────────────────────────────────
      //
      // OIOUBL adds PaymentChannelCode (DK:BANK) and cbc:ID="1" per the
      // official example. The element sequence per UBL 2.1 PaymentMeans schema:
      //   ID, PaymentMeansCode, PaymentDueDate, PaymentChannelCode,
      //   InstructionNote, PaymentID, ... PayeeFinancialAccount
      //
      // OIOUBL's PaymentNote (= invoice ID, like the official example's
      // <cbc:PaymentNote>A00095678</cbc:PaymentNote>) is always emitted
      // (defaults to data.invoiceId when data.paymentReference is unset).
      ...(data.paymentAccountId
        ? {
            'cac:PaymentMeans': {
              // OIOUBL only — cbc:ID="1" matches the official example.
              ...(isPeppolBis ? {} : { 'cbc:ID': '1' }),
              // DK-R-005: Danish-allowed PaymentMeansCode set is
              // 1, 10, 31, 42, 48, 49, 50, 58, 59, 93, 97. '30' (Credit
              // transfer, the UN/ECE default) is NOT allowed for Danish
              // suppliers. '42' = "Payment to bank account" (buyer pays
              // into the supplier's bank account) — semantically correct
              // for a standard invoice + DK-R-005 compliant.
              'cbc:PaymentMeansCode': data.paymentMeansCode || '42',
              // OIOUBL only — PaymentChannelCode comes AFTER PaymentDueDate
              // in the UBL 2.1 schema. We emit PaymentDueDate (when present)
              // first, then PaymentChannelCode for OIOUBL.
              ...(data.dueDate && data.invoiceTypeCode !== '381' && {
                'cbc:PaymentDueDate': data.dueDate,
              }),
              ...(isPeppolBis ? {} : { 'cbc:PaymentChannelCode': OIOUBL_PAYMENT_CHANNEL_CODE }),
              'cac:PayeeFinancialAccount': {
                'cbc:ID': data.paymentAccountId,
                // OIOUBL: always emit PaymentNote (= invoice ID) to match
                // the official example structure. Peppol BIS 3: only emit
                // when paymentReference is explicitly set.
                ...(!isPeppolBis || data.paymentReference
                  ? { 'cbc:PaymentNote': data.paymentReference || data.invoiceId }
                  : {}),
                // DK-R-006: for Danish suppliers with PaymentMeansCode 31/42,
                // the registration account (registreringsnummer, 4-digit bank
                // code) is mandatory. Emitted in FinancialInstitutionBranch/cbc:ID.
                // UBL 2.1 FinancialAccount sequence: ID, ..., PaymentNote,
                // FinancialInstitutionBranch, Country — so it comes AFTER PaymentNote.
                ...(data.bankRegistration && {
                  'cac:FinancialInstitutionBranch': {
                    'cbc:ID': data.bankRegistration,
                  },
                }),
              },
            },
          }
        : {}),

      // ── Payment Terms ────────────────────────────────────────
      //
      // OIOUBL only — cac:PaymentTerms with cbc:ID="1", cbc:PaymentMeansID="1",
      // and cbc:Amount=total. Matches the official example structure:
      //   <cac:PaymentTerms>
      //     <cbc:ID>1</cbc:ID>
      //     <cbc:PaymentMeansID>1</cbc:PaymentMeansID>
      //     <cbc:Amount currencyID="DKK">6312.50</cbc:Amount>
      //   </cac:PaymentTerms>
      // UBL 2.1 PaymentTermsType sequence: ID, PaymentMeansID,
      // PrepaidPaymentReferenceID, ReferenceID, ..., Amount, ...
      ...(isPeppolBis ? {} : {
        'cac:PaymentTerms': {
          'cbc:ID': '1',
          'cbc:PaymentMeansID': '1',
          'cbc:Amount': {
            '@currencyID': data.currencyCode,
            '#': data.payableAmount.toFixed(2),
          },
        },
      }),

      // ── Tax Total ────────────────────────────────────────────
      'cac:TaxTotal': {
        'cbc:TaxAmount': {
          '@currencyID': data.currencyCode,
          '#': data.taxTotal.toFixed(2),
        },
        // Generate TaxSubtotal for each unique VAT rate
        'cac:TaxSubtotal': generateTaxSubtotals(data, isPeppolBis),
      },
      
      // ── Legal Monetary Total ─────────────────────────────────
      //
      // CRITICAL OIOUBL SEMANTIC (Task 41, root-cause fix for F-INV127):
      //
      //   In OIOUBL 2.1:
      //     cbc:LineExtensionAmount = data.lineExtensionAmount  (= sum of line amounts)
      //     cbc:TaxExclusiveAmount  = data.taxExclusiveAmount  (= TOTAL TAX = vatTotal!)
      //     cbc:TaxInclusiveAmount  = data.taxInclusiveAmount  (= total incl. tax)
      //     cbc:PayableAmount       = data.payableAmount        (= total incl. tax)
      //
      //   F-INV127 (Sproom schematron): "Sum of TaxTotal/TaxSubtotal/TaxAmount
      //   elements MUST equal TaxExclusiveAmount" → in OIOUBL, TaxExclusiveAmount
      //   is the TOTAL TAX, not the pre-tax amount!
      //
      //   buildOIOUBLData sets:
      //     lineExtensionAmount = subtotal (= sum of line amounts) — BOTH formats
      //     taxExclusiveAmount  = vatTotal (OIOUBL) | subtotal (Peppol BIS 3)
      //
      //   So in Peppol BIS 3, LineExtensionAmount == TaxExclusiveAmount == subtotal
      //   (Peppol BIS 3 / EN 16931 conventional European semantics — pre-tax amount).
      //   In OIOUBL, LineExtensionAmount=subtotal, TaxExclusiveAmount=vatTotal
      //   (OIOUBL-specific semantics — TaxExclusiveAmount = "exclusive amount of
      //   the TaxTotal" = the tax itself).
      'cac:LegalMonetaryTotal': {
        'cbc:LineExtensionAmount': {
          '@currencyID': data.currencyCode,
          '#': data.lineExtensionAmount.toFixed(2),
        },
        'cbc:TaxExclusiveAmount': {
          '@currencyID': data.currencyCode,
          '#': data.taxExclusiveAmount.toFixed(2),
        },
        'cbc:TaxInclusiveAmount': {
          '@currencyID': data.currencyCode,
          '#': data.taxInclusiveAmount.toFixed(2),
        },
        'cbc:PayableAmount': {
          '@currencyID': data.currencyCode,
          '#': data.payableAmount.toFixed(2),
        },
      },
      
      // ── Invoice/CreditNote Lines ────────────────────────────────
      //
      // For OIOUBL credit notes, the line item element is <cac:CreditNoteLine>
      // with <cbc:CreditedQuantity> (Task 43 — the official example at
      // docs/SBD-OIOUBL-CreditNote-valid.xml shows this structure). For
      // everything else (OIOUBL Invoice, Peppol BIS 3 Invoice, Peppol BIS 3
      // credit note) it's <cac:InvoiceLine> with <cbc:InvoicedQuantity>.
      // The dynamic keys are computed once at the top of generateOIOUBL
      // (lineItemElementName + quantityElementName).
      //
      // OIOUBL InvoiceLine/CreditNoteLine includes (per the official example):
      //   ID, [InvoicedQuantity|CreditedQuantity], LineExtensionAmount,
      //   OrderLineReference, TaxTotal (with TaxSubtotal + TaxCategory),
      //   Item (Description, Name, SellersItemIdentification when GTIN
      //   available), Price (PriceAmount, BaseQuantity,
      //   OrderableUnitFactorRate)
      //
      // Peppol BIS 3 InvoiceLine is simpler:
      //   ID, InvoicedQuantity, LineExtensionAmount, Item (Description, Name,
      //   ClassifiedTaxCategory), Price (PriceAmount only)
      [lineItemElementName]: data.lines.map((line) => {
        const lineNetAmount = Number(line.quantity) * Number(line.unitPrice);
        const lineTaxAmount = lineNetAmount * Number(line.vatPercent) / 100;

        return {
          'cbc:ID': line.id,
          [quantityElementName]: {
            '@unitCode': line.unitCode,
            '#': line.quantity.toString(),
          },
          'cbc:LineExtensionAmount': {
            '@currencyID': data.currencyCode,
            '#': lineNetAmount.toFixed(2),
          },
          // OIOUBL only: OrderLineReference with cbc:LineID = line ID.
          ...(isPeppolBis ? {} : {
            'cac:OrderLineReference': {
              'cbc:LineID': line.id,
            },
          }),
          // OIOUBL only: line-level cac:TaxTotal with TaxSubtotal + TaxCategory.
          // The OIOUBL spec requires this; Peppol BIS 3 omits it (uses
          // Item/ClassifiedTaxCategory instead).
          ...(isPeppolBis ? {} : {
            'cac:TaxTotal': {
              'cbc:TaxAmount': {
                '@currencyID': data.currencyCode,
                '#': lineTaxAmount.toFixed(2),
              },
              'cac:TaxSubtotal': {
                'cbc:TaxableAmount': {
                  '@currencyID': data.currencyCode,
                  '#': lineNetAmount.toFixed(2),
                },
                'cbc:TaxAmount': {
                  '@currencyID': data.currencyCode,
                  '#': lineTaxAmount.toFixed(2),
                },
                'cac:TaxCategory': {
                  'cbc:ID': buildOioiublTaxCategoryId(line.vatCategoryCode),
                  'cbc:Percent': line.vatPercent.toString(),
                  'cac:TaxScheme': {
                    'cbc:ID': OIOUBL_TAX_SCHEME_ID,
                    'cbc:Name': 'Moms',
                  },
                },
              },
            },
          }),
          'cac:Item': {
            'cbc:Description': line.description,
            'cbc:Name': line.description,
            // OIOUBL only: SellersItemIdentification with @schemeAgencyID="9"
            // and @schemeID="GTIN" when line.gtin is set. AlphaFlow has no GTIN
            // data currently, so this is skipped in practice — the element is
            // optional in UBL 2.1 / OIOUBL 2.1.
            ...(isPeppolBis ? {} : (line.gtin ? {
              'cac:SellersItemIdentification': {
                'cbc:ID': buildOioiublSellersItemId(line.gtin),
              },
            } : {})),
            // Peppol BIS 3 only: ClassifiedTaxCategory inside Item.
            // OIOUBL uses line-level TaxTotal instead (see above).
            ...(isPeppolBis ? {
              'cac:ClassifiedTaxCategory': {
                'cbc:ID': line.vatCategoryCode,
                'cbc:Percent': line.vatPercent.toString(),
                'cac:TaxScheme': {
                  'cbc:ID': 'VAT',
                },
              },
            } : {}),
          },
          'cac:Price': {
            'cbc:PriceAmount': {
              '@currencyID': data.currencyCode,
              '#': line.unitPrice.toFixed(2),
            },
            // OIOUBL only: BaseQuantity + OrderableUnitFactorRate.
            // UBL 2.1 Price sequence: PriceAmount, BaseQuantity,
            // PricingExchangeRate, OrderableUnitFactorRate, ...
            ...(isPeppolBis ? {} : {
              'cbc:BaseQuantity': {
                '@unitCode': line.unitCode,
                '#': '1',
              },
              'cbc:OrderableUnitFactorRate': '1',
            }),
          },
        };
      }),
    },
  };

  // Generate XML
  const xmlDoc = create(doc);
  return xmlDoc.end({ prettyPrint: true });
}

/**
 * Get VAT category code based on percentage
 */
export function getVATCategoryCode(vatPercent: number): string {
  if (vatPercent === 0) return 'Z'; // Zero rate
  if (vatPercent === 25) return 'S'; // Standard rate (Danish standard)
  return 'S'; // Standard rate for other percentages
}

/**
 * Generate a unique invoice ID
 */
export function generateInvoiceId(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `INV-${timestamp}-${random}`;
}

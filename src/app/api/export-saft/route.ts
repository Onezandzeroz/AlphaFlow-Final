import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tenantFilter } from '@/lib/rbac';
import { create } from 'xmlbuilder2';
import { logger } from '@/lib/logger';
import {
  validateSAFT,
  logValidationResults,
} from '@/lib/saft-validator';
import { Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';

// Danish SAF-T Financial DK v2.1 export endpoint
// Based on Danish_SAF-T_Financial_Schema_v_2_1.xsd (Erhvervsstyrelsen, 2026-07-03)
// Repo: https://git.erst.dk/standard-filformater/standard-filformater
//
// v2.1 compliance:
// - Namespace: urn:StandardAuditFile-Taxation-Financial:DK
// - AuditFileVersion: "2.1"
// - AccountType: Asset | Liability | Sale | Expense | Other (XSD enum)
// - TaxTable > TaxCodeDetails with TaxCode + StandardTaxCode
// - MasterFiles includes GeneralLedgerAccounts, TaxTable, Customers, Suppliers
// - GeneralLedgerEntries contains NumberOfEntries/TotalDebit/TotalCredit directly
//   (NO separate <Totals> element — it doesn't exist in the XSD)

import { VAT_RATE_MAP, OUTPUT_VAT_CODES, INPUT_VAT_CODES } from '@/lib/vat-utils';
import { getMappedSaftVatCodes, getSaftVatCode } from '@/lib/saft-vat-codes';
import { STANDARDKONTOPLAN_VERSION } from '@/lib/official-standard-chart';
import { generateVoucherNumber } from '@/lib/voucher-number';

// ─── SAF-T v2.1 Constants ────────────────────────────────────────────

const SAFT_NAMESPACE = 'urn:StandardAuditFile-Taxation-Financial:DK';
const SAFT_VERSION = '2.1';
const SAFT_XSD_FILENAME = 'Danish_SAF-T_Financial_Schema_v_2_1.xsd';

// AccountType enum per XSD v2.1 (closed list)
// AlphaFlow AccountType → SAF-T AccountType
const ACCOUNT_TYPE_MAP: Record<string, string> = {
  ASSET: 'Asset',
  LIABILITY: 'Liability',
  EQUITY: 'Other',      // EQUITY is not in the XSD enum; "Other" is the closest
  REVENUE: 'Sale',
  EXPENSE: 'Expense',
};

// ─── Helpers ────────────────────────────────────────────────────────

const r = (n: number) => Math.round(n * 100) / 100;
const formatDate = (date: Date) => date.toISOString().substring(0, 10);
const formatDateTime = (date: Date) => date.toISOString();
const formatNumber = (num: number) => num.toFixed(2);

/**
 * Normalize a country value to ISO 3166-1 alpha-2 (2-letter code).
 * SAF-T XSD requires exactly 2 characters (e.g. "DK", "DE", "SE").
 * Contacts may store full country names ("Danmark", "Germany") — we map
 * the common Danish ones and default to "DK" for anything unrecognized.
 */
const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  'danmark': 'DK', 'denmark': 'DK',
  'tyskland': 'DE', 'germany': 'DE',
  'sverige': 'SE', 'sweden': 'SE',
  'norge': 'NO', 'norway': 'NO',
  'finland': 'FI',
  'england': 'GB', 'uk': 'GB', 'united kingdom': 'GB',
  'usa': 'US', 'united states': 'US',
};

function normalizeCountry(country: string | null | undefined): string {
  if (!country) return 'DK';
  const trimmed = country.trim();
  // Already a 2-letter code?
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  // Try mapping from full name
  const code = COUNTRY_NAME_TO_CODE[trimmed.toLowerCase()];
  return code || 'DK';
}

// ─── GET Handler ────────────────────────────────────────────────────

export const GET = withGuard(
  { auth: true, requireCompany: true, requireTokenPay: true, permissions: [Permission.REPORTS_SAFT] },
  async (request, ctx) => {
    try {
      // ── Period parsing ──
      const { searchParams } = new URL(request.url);
      const month = searchParams.get('month');
      const startDate = searchParams.get('startDate');
      const endDate = searchParams.get('endDate');

      let periodStart: Date;
      let periodEnd: Date;

      if (month) {
        const [year, monthNum] = month.split('-').map(Number);
        periodStart = new Date(year, monthNum - 1, 1);
        periodEnd = new Date(year, monthNum, 0, 23, 59, 59, 999);
      } else if (startDate && endDate) {
        periodStart = new Date(startDate);
        periodEnd = new Date(endDate);
        periodEnd.setHours(23, 59, 59, 999);
      } else {
        const now = new Date();
        periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
        periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      }

      // ── Company info ──
      const companyData = ctx.activeCompanyId
        ? await db.company.findUnique({
            where: { id: ctx.activeCompanyId },
            select: {
              name: true,
              cvrNumber: true,
              address: true,
              city: true,
              postalCode: true,
              email: true,
              phone: true,
              bankName: true,
              bankAccount: true,
              bankRegistration: true,
            },
          })
        : null;

      const companyName = companyData?.name || ctx.businessName || ctx.email.split('@')[0];
      const companyCVR = companyData?.cvrNumber || 'DK' + ctx.id.substring(0, 8).toUpperCase();
      const companyAddress = companyData?.address || '';
      const companyEmail = companyData?.email || ctx.email;
      const companyPhone = companyData?.phone || '';

      // ── Fetch journal entries (POSTED, non-cancelled) ──
      const filter = tenantFilter(ctx);

      const journalEntries = await db.journalEntry.findMany({
        where: {
          ...filter,
          status: 'POSTED',
          cancelled: false,
          date: { gte: periodStart, lte: periodEnd },
        },
        include: {
          lines: {
            include: { account: true },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { date: 'asc' },
      });

      logger.info(
        `[SAF-T Export] Fetched ${journalEntries.length} journal entries for period ${month || 'custom'}`,
      );

      // ── H9 fix (Erhvervsstyrelsen kolonne H, Bilag 2, 6, a) ─────────────
      // "Alle registreringer skal have et bilagsnummer" (bogføringsloven §9)
      // — SAF-T-eksporten må ALDRIG springe poster uden bilagsnummer over.
      //
      // Tidligere blev POSTED poster uden voucherNumber stille skippet i
      // transaktions-løkken. Nu håndhæves garantien i stedet:
      //   (a) POSTED poster uden voucherNumber og uden hash-sealing (legacy
      //       data) er mutable — de får tildelt et fortløbende bilagsnummer
      //       her, før filen genereres. Eksporten indeholder dermed alle
      //       registreringer.
      //   (b) POSTED + sealed poster uden voucherNumber er en hash-chain
      //       anomali (voucherNumber indgår i den kanoniske hash) — da en
      //       reparation ville bryde kæden, afbrydes eksporten med en
      //       tydelig fejl i stedet for at producere en ufuldstændig fil.
      const missingVoucherEntries = journalEntries.filter((e) => !e.voucherNumber);
      if (missingVoucherEntries.length > 0) {
        const sealedWithoutVoucher = missingVoucherEntries.filter((e) => e.recordHash);
        if (sealedWithoutVoucher.length > 0) {
          logger.error('[SAF-T Export] Sealed POSTED entries without voucherNumber — export blocked', {
            companyId: ctx.activeCompanyId,
            entryIds: sealedWithoutVoucher.map((e) => e.id),
          });
          return NextResponse.json(
            {
              error:
                'Kan ikke eksportere: POSTED posteringer uden bilagsnummer er forseglede i hash-kæden og kan ikke repareres automatisk. Kontakt support. / Cannot export: sealed POSTED entries without a voucher number were found. Export is blocked rather than silently omitting them.',
              entryIds: sealedWithoutVoucher.map((e) => e.id),
            },
            { status: 422 }
          );
        }

        // (a) Repair pass — assign sequential voucher numbers to unsealed
        // legacy entries inside a single transaction.
        const repaired = await db.$transaction(async (tx) => {
          const repairedRefs: Array<{ id: string; voucherNumber: string }> = [];
          for (const entry of missingVoucherEntries) {
            const voucherNumber = await generateVoucherNumber(tx, ctx.activeCompanyId!);
            await tx.journalEntry.update({
              where: { id: entry.id },
              data: { voucherNumber },
            });
            repairedRefs.push({ id: entry.id, voucherNumber });
            entry.voucherNumber = voucherNumber; // muter det in-memory objekt så løkken nedenfor ser nummeret
          }
          return repairedRefs;
        });

        if (repaired.length > 0) {
          logger.warn(
            `[SAF-T Export] Repaired ${repaired.length} POSTED entries missing bilagsnummer (assigned sequential voucher numbers before export)`,
            { companyId: ctx.activeCompanyId, repaired }
          );
        }
      }

      // ── Calculate VAT totals from journal entry lines ──
      const vatCodeMap = new Map<string, { debitTotal: number; creditTotal: number }>();

      for (const entry of journalEntries) {
        for (const line of entry.lines) {
          // ONLY lines on the dedicated VAT accounts (OUTPUT_VAT / INPUT_VAT
          // groups) count toward the VAT totals. Expense AND revenue lines
          // also carry a vatCode (stamped by the purchase + invoice posting
          // flows for traceability/display), and counting them here would
          // inflate the totals by their NET amounts. This mirrors
          // computeVATRegister(), which applies the same account-group filter.
          const accountGroup = line.account?.group;
          if (accountGroup !== 'OUTPUT_VAT' && accountGroup !== 'INPUT_VAT') continue;
          const code = line.vatCode || 'NONE';
          const existing = vatCodeMap.get(code) || { debitTotal: 0, creditTotal: 0 };
          existing.debitTotal += Number(line.debit) || 0;
          existing.creditTotal += Number(line.credit) || 0;
          vatCodeMap.set(code, existing);
        }
      }

      let totalOutputVAT = 0;
      let totalInputVAT = 0;

      for (const code of OUTPUT_VAT_CODES) {
        const data = vatCodeMap.get(code);
        if (data && (data.debitTotal > 0 || data.creditTotal > 0)) {
          totalOutputVAT += r(data.creditTotal - data.debitTotal);
        }
      }

      for (const code of INPUT_VAT_CODES) {
        const data = vatCodeMap.get(code);
        if (data && (data.debitTotal > 0 || data.creditTotal > 0)) {
          totalInputVAT += r(data.debitTotal - data.creditTotal);
        }
      }

      totalOutputVAT = r(totalOutputVAT);
      totalInputVAT = r(totalInputVAT);

      // VAT breakdown by code
      const vatBreakdown: Array<{
        code: string;
        rate: number;
        description: string;
        debitTotal: number;
        creditTotal: number;
        netAmount: number;
      }> = [];

      const allVatCodes = [...OUTPUT_VAT_CODES, ...INPUT_VAT_CODES, 'NONE'];
      for (const code of allVatCodes) {
        const data = vatCodeMap.get(code);
        if (data && (data.debitTotal > 0 || data.creditTotal > 0)) {
          const isOutput = (OUTPUT_VAT_CODES as readonly string[]).includes(code);
          const netAmount = isOutput
            ? r(data.creditTotal - data.debitTotal)
            : r(data.debitTotal - data.creditTotal);

          vatBreakdown.push({
            code,
            rate: VAT_RATE_MAP[code] ?? 0,
            description: getVatCodeDescription(code),
            debitTotal: r(data.debitTotal),
            creditTotal: r(data.creditTotal),
            netAmount,
          });
        }
      }

      // ── Calculate general ledger totals ──
      let totalDebit = 0;
      let totalCredit = 0;
      let transactionCount = 0;

      for (const entry of journalEntries) {
        if (entry.lines && entry.lines.length > 0) {
          transactionCount++;
          for (const line of entry.lines) {
            totalDebit += Number(line.debit) || 0;
            totalCredit += Number(line.credit) || 0;
          }
        }
      }

      totalDebit = r(totalDebit);
      totalCredit = r(totalCredit);

      // ── Build SAF-T XML v2.1 ──
      logger.info('[SAF-T Export] Building XML structure (v2.1)...');

      const doc = create({ version: '1.0', encoding: 'UTF-8' });

      const root = doc.ele('AuditFile', {
        xmlns: SAFT_NAMESPACE,
        'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
        // Note: xsi:schemaLocation is omitted — the XSD is served from /schemas/
        // and consumers validate against it. Including a relative path here can
        // confuse some validators. The namespace alone is authoritative.
      });

      // ═══════════════════════════════════════════════════════════════
      // 1. Header (M 1..1) — per HeaderStructure + CompanyHeaderStructure
      // XSD requires this exact element order:
      //   AuditFileVersion, AuditFileCountry, AuditFileDateCreated (xs:date!),
      //   SoftwareCompanyName, SoftwareID, SoftwareVersion,
      //   Company { RegistrationNumber|CVR, Name, Address, TaxRegistration?,
      //             BankAccount (M!) },
      //   DefaultCurrencyCode (M!), SelectionCriteria, HeaderComment?
      // ═══════════════════════════════════════════════════════════════
      const header = root.ele('Header');
      header.ele('AuditFileVersion').txt(SAFT_VERSION);
      header.ele('AuditFileCountry').txt('DK');
      // XSD: AuditFileDateCreated is xs:date — YYYY-MM-DD only (no time/zone)
      header.ele('AuditFileDateCreated').txt(formatDate(new Date()));
      header.ele('SoftwareCompanyName').txt('AlphaFlow');
      header.ele('SoftwareID').txt('AlphaFlow v1.0');
      header.ele('SoftwareVersion').txt('1.0.0');

      // Company (CompanyHeaderStructure) — CVR or RegistrationNumber, Name,
      // Address (M! — requires StreetName, City, PostalCode, Country),
      // TaxRegistration (O), BankAccount (M!)
      const company = header.ele('Company');
      company.ele('RegistrationNumber').txt(companyCVR);
      company.ele('Name').txt(companyName);

      // XSD: AddressStructure requires StreetName, City, PostalCode, Country
      const companyAddressNode = company.ele('Address');
      companyAddressNode.ele('StreetName').txt(companyAddress || 'Unknown');
      companyAddressNode.ele('City').txt(companyData?.city || 'Unknown');
      companyAddressNode.ele('PostalCode').txt(companyData?.postalCode || '0000');
      companyAddressNode.ele('Country').txt('DK');

      // TaxRegistration (TaxIDStructure) — TaxRegistrationNumber FIRST, then TaxType
      const taxReg = company.ele('TaxRegistration');
      taxReg.ele('TaxRegistrationNumber').txt(companyCVR);
      taxReg.ele('TaxType').txt('VAT');
      taxReg.ele('Country').txt('DK');

      // BankAccount — mandatory per XSD (maxOccurs unbounded).
      // Build an IBAN-like identifier from the company's bank registration
      // and account number when available; otherwise emit a placeholder.
      const bankReg = companyData?.bankRegistration || '';
      const bankAcctNum = companyData?.bankAccount || '';
      const iban = bankReg && bankAcctNum
        ? `DK${bankReg}${bankAcctNum.replace(/\s/g, '')}`
        : 'DK0000000000000000';
      const bankAcct = company.ele('BankAccount');
      bankAcct.ele('IBANNumber').txt(iban);

      // DefaultCurrencyCode (mandatory after Company)
      header.ele('DefaultCurrencyCode').txt('DKK');

      // XSD: SelectionCriteria uses SelectionStartDate/SelectionEndDate (xs:date),
      // NOT PeriodStart/PeriodEnd (which are month numbers in this schema)
      const period = header.ele('SelectionCriteria');
      period.ele('SelectionStartDate').txt(formatDate(periodStart));
      period.ele('SelectionEndDate').txt(formatDate(periodEnd));

      header.ele('HeaderComment').txt('SAF-T export generated by AlphaFlow (double-entry journal) — v2.1');
      // XSD: TaxEntity is mandatory in the Header extension
      header.ele('TaxEntity').txt(companyName);

      // ═══════════════════════════════════════════════════════════════
      // 2. MasterFiles (M 1..1) — XSD requires this exact child order:
      //    GeneralLedgerAccounts (M), Customers (O), Suppliers (O),
      //    TaxTable (M), UOMTable (O), AnalysisTypeTable (O), ...
      // NOTE: Customers and Suppliers MUST come BEFORE TaxTable!
      // ═══════════════════════════════════════════════════════════════
      const masterFiles = root.ele('MasterFiles');

      // Fetch all tenant contacts ONCE (used for both Customers and Suppliers)
      const tenantContacts = await db.contact.findMany({
        where: { ...filter },
        orderBy: { name: 'asc' },
      });
      const customerContacts = tenantContacts.filter(
        (c) => c.type === 'CUSTOMER' || c.type === 'BOTH',
      );
      const supplierContacts = tenantContacts.filter(
        (c) => c.type === 'SUPPLIER' || c.type === 'BOTH',
      );

      // ── 2a. GeneralLedgerAccounts (M 1..1) ──
      const generalLedgerAccounts = masterFiles.ele('GeneralLedgerAccounts');
      generalLedgerAccounts.ele('NameOfStandardAccount').txt('Standardkontoplanen');
      generalLedgerAccounts.ele('VersionOfStandardAccount').txt(STANDARDKONTOPLAN_VERSION);

      const userAccounts = await db.account.findMany({
        where: { ...filter },
        orderBy: { number: 'asc' },
      });

      const accounts =
        userAccounts.length > 0
          ? userAccounts.map((acc) => ({
              id: acc.number,
              name: acc.name,
              type: ACCOUNT_TYPE_MAP[acc.type] || 'Other',
            }))
          : [
              { id: '3000', name: 'Salgsindtægter', type: 'Sale' },
              { id: '5500', name: 'Moms af salg', type: 'Liability' },
              { id: '5600', name: 'Moms af køb', type: 'Asset' },
              { id: '6000', name: 'Lønomkostninger', type: 'Expense' },
              { id: '7000', name: 'Øvrige driftsomkostninger', type: 'Expense' },
            ];

      // ── Calculate lifetime account balances for Opening/Closing ──
      // Fetch ALL POSTED non-cancelled journal entry lines (no date filter)
      // to compute lifetime debit/credit totals per account, then derive:
      //   openingBalance = lifetimeBalance - periodMovement
      //   closingBalance = lifetimeBalance
      // (lifetimeBalance = totalDebit - totalCredit across all POSTED entries)
      const allLinesRaw = await db.journalEntryLine.findMany({
        where: {
          journalEntry: {
            ...filter,
            status: 'POSTED',
            cancelled: false,
          },
        },
        select: {
          debit: true,
          credit: true,
          account: { select: { number: true } },
          journalEntry: { select: { date: true } },
        },
      });

      interface AccountBalance {
        totalDebit: number;
        totalCredit: number;
        periodDebit: number;
        periodCredit: number;
      }
      const balanceMap = new Map<string, AccountBalance>();

      for (const line of allLinesRaw) {
        const accNum = line.account?.number;
        if (!accNum) continue;
        const debit = Number(line.debit) || 0;
        const credit = Number(line.credit) || 0;
        let bal = balanceMap.get(accNum);
        if (!bal) {
          bal = { totalDebit: 0, totalCredit: 0, periodDebit: 0, periodCredit: 0 };
          balanceMap.set(accNum, bal);
        }
        bal.totalDebit += debit;
        bal.totalCredit += credit;
        const lineDate = new Date(line.journalEntry.date);
        if (lineDate >= periodStart && lineDate <= periodEnd) {
          bal.periodDebit += debit;
          bal.periodCredit += credit;
        }
      }

      // XSD: Account requires a choice of OpeningDebitBalance OR
      // OpeningCreditBalance (simple SAFmonetaryType — direct text, not AmountStructure)
      // AND a choice of ClosingDebitBalance OR ClosingCreditBalance.
      // Opening = balance before period start; Closing = balance at period end.
      // Positive balances emit Debit; negative emit Credit (absolute value).
      accounts.forEach((acc) => {
        const bal = balanceMap.get(acc.id);
        const totalDebit = bal?.totalDebit || 0;
        const totalCredit = bal?.totalCredit || 0;
        const periodDebit = bal?.periodDebit || 0;
        const periodCredit = bal?.periodCredit || 0;
        const openingBalance = totalDebit - totalCredit - periodDebit + periodCredit;
        const closingBalance = totalDebit - totalCredit;

        const accountNode = generalLedgerAccounts.ele('Account');
        accountNode.ele('AccountID').txt(acc.id);
        accountNode.ele('AccountDescription').txt(acc.name);
        accountNode.ele('AccountType').txt(acc.type);
        if (openingBalance >= 0) {
          accountNode.ele('OpeningDebitBalance').txt(formatNumber(r(openingBalance)));
        } else {
          accountNode.ele('OpeningCreditBalance').txt(formatNumber(r(Math.abs(openingBalance))));
        }
        if (closingBalance >= 0) {
          accountNode.ele('ClosingDebitBalance').txt(formatNumber(r(closingBalance)));
        } else {
          accountNode.ele('ClosingCreditBalance').txt(formatNumber(r(Math.abs(closingBalance))));
        }
      });

      // ── 2b. Customers (O, MIFU) — BEFORE TaxTable per XSD order ──
      const customers = masterFiles.ele('Customers');

      if (customerContacts.length > 0) {
        customerContacts.forEach(contact => {
          const customerNode = customers.ele('Customer');
          customerNode.ele('CustomerID').txt(contact.id);
          // XSD CompanyStructureContent: CVR|RegistrationNumber, then EntityType,
          // then SE-nr, then Name, then Address. RegistrationNumber BEFORE Name.
          if (contact.cvrNumber) {
            customerNode.ele('RegistrationNumber').txt(contact.cvrNumber);
          }
          customerNode.ele('Name').txt(contact.name);
          // XSD: Address requires StreetName, City, PostalCode, Country
          const addressNode = customerNode.ele('Address');
          addressNode.ele('StreetName').txt(contact.address || 'Unknown');
          addressNode.ele('City').txt(contact.city || 'Unknown');
          addressNode.ele('PostalCode').txt(contact.postalCode || '0000');
          addressNode.ele('Country').txt(normalizeCountry(contact.country));
        });
      } else {
        // MIFU = Mandatory If Filing Used — provide a placeholder so the
        // element is non-empty (some validators reject empty <Customers/>)
        const customerNode = customers.ele('Customer');
        customerNode.ele('CustomerID').txt('GEN-001');
        customerNode.ele('Name').txt('General Customers');
        const addrNode = customerNode.ele('Address');
        addrNode.ele('StreetName').txt('Vesterbrogade 42');
        addrNode.ele('City').txt('København V');
        addrNode.ele('PostalCode').txt('1620');
        addrNode.ele('Country').txt('DK');
      }

      // ── 2c. Suppliers (O, MIFU) — BEFORE TaxTable per XSD order ──
      if (supplierContacts.length > 0) {
        const suppliers = masterFiles.ele('Suppliers');
        supplierContacts.forEach(contact => {
          const supplierNode = suppliers.ele('Supplier');
          supplierNode.ele('SupplierID').txt(contact.id);
          // XSD CompanyStructureContent: RegistrationNumber BEFORE Name
          if (contact.cvrNumber) {
            supplierNode.ele('RegistrationNumber').txt(contact.cvrNumber);
          }
          supplierNode.ele('Name').txt(contact.name);
          const addressNode = supplierNode.ele('Address');
          addressNode.ele('StreetName').txt(contact.address || 'Unknown');
          addressNode.ele('City').txt(contact.city || 'Unknown');
          addressNode.ele('PostalCode').txt(contact.postalCode || '0000');
          addressNode.ele('Country').txt(normalizeCountry(contact.country));
        });
      }

      // ── 2d. TaxTable (M 1..1) — XSD requires TaxTableEntry wrapper ──
      // Structure: <TaxTable><TaxTableEntry><TaxType>VAT</TaxType>
      //   <Description>VAT</Description><TaxCodeDetails>...</TaxCodeDetails>
      //   </TaxTableEntry></TaxTable>
      const taxTable = masterFiles.ele('TaxTable');
      const taxTableEntry = taxTable.ele('TaxTableEntry');
      taxTableEntry.ele('TaxType').txt('VAT');
      taxTableEntry.ele('Description').txt('VAT');

      const mappedVatCodes = getMappedSaftVatCodes();
      mappedVatCodes.forEach((vc) => {
        const taxCodeDetails = taxTableEntry.ele('TaxCodeDetails');
        // XSD order: TaxCode, StandardTaxCode, EffectiveDate, Description,
        // then choice of TaxPercentage or FlatTaxRate, then Country
        taxCodeDetails.ele('TaxCode').txt(vc.alphaFlowCode!);
        taxCodeDetails.ele('StandardTaxCode').txt(vc.standardCode);
        taxCodeDetails.ele('EffectiveDate').txt(formatDate(periodStart));
        taxCodeDetails.ele('Description').txt(vc.heading);
        taxCodeDetails.ele('TaxPercentage').txt(vc.rate.toString());
        taxCodeDetails.ele('Country').txt('DK');
      });

      // ═══════════════════════════════════════════════════════════════
      // 3. GeneralLedgerEntries (M 1..1)
      //    Contains NumberOfEntries, TotalDebit, TotalCredit DIRECTLY
      //    (NOT in a separate <Totals> element — that doesn't exist in XSD)
      // ═══════════════════════════════════════════════════════════════

      // Helper: emit an AmountStructure (Amount + CurrencyCode + CurrencyAmount + ExchangeRate).
      // Defined at the GeneralLedgerEntries scope so it's available to both
      // Transaction lines AND Invoice lines (which also use AmountStructure).
      const emitAmount = (parent: any, amount: number) => {
        parent.ele('Amount').txt(formatNumber(amount));
        parent.ele('CurrencyCode').txt('DKK');
        parent.ele('CurrencyAmount').txt(formatNumber(amount));
        parent.ele('ExchangeRate').txt('1.0000');
      };
      // ═══════════════════════════════════════════════════════════════
      const generalLedgerEntries = root.ele('GeneralLedgerEntries');
      generalLedgerEntries.ele('NumberOfEntries').txt(transactionCount.toString());
      generalLedgerEntries.ele('TotalDebit').txt(formatNumber(totalDebit));
      generalLedgerEntries.ele('TotalCredit').txt(formatNumber(totalCredit));

      const journal = generalLedgerEntries.ele('Journal');
      journal.ele('JournalID').txt('GL');
      journal.ele('Description').txt('General Ledger (from double-entry journal)');
      journal.ele('Type').txt('GL');

      journalEntries.forEach((entry) => {
        if (!entry.lines || entry.lines.length === 0) return;

        const entryDate = new Date(entry.date);
        const entryMonth = entryDate.getMonth() + 1; // 1-12
        const entryYear = entryDate.getFullYear();
        const entryDateStr = formatDate(entryDate);

        const transaction = journal.ele('Transaction');
        // SAF-T TransactionID = bilagsnummer (voucher number) per EO 97 §1(c).
        // Must be unique across the entire file (xs:key KeyTransactionReference).
        // AlphaFlow's voucherNumber is a sequential integer assigned at POSTED —
        // it IS the bilagsnummer AND the transaktionsnummer (same value, see
        // Bilag-04 §2.5(c.1)).
        //
        // CRITICAL (H9 fix): voucherNumber must be present for all POSTED entries.
        // Since the voucher-repair pass above, every POSTED entry in the export
        // scope is guaranteed a bilagsnummer — a hit here is an unreproducible
        // concurrent-write anomaly, so we log it as an ERROR (never silently
        // swallow it — every registration must carry a voucher number, §9).
        if (!entry.voucherNumber) {
          logger.error('[SAF-T] POSTED entry WITHOUT voucherNumber reached export loop — repair pass missed it', {
            entryId: entry.id,
            companyId: ctx.activeCompanyId,
          });
          return; // skip this entry in the forEach
        }
        const voucherNo = entry.voucherNumber;
        transaction.ele('TransactionID').txt(voucherNo);
        // XSD Transaction order: TransactionID, Period, PeriodYear, TransactionDate,
        // SourceID, TransactionType, Description, BatchID, SystemEntryDate,
        // GLPostingDate, CustomerID, SupplierID, SystemID, Line.
        // NOTE: Transaction has NO SourceDocumentID — that's an Invoice element.
        // In Transaction, use SourceID (optional) for the person/app that entered.
        transaction.ele('Period').txt(entryMonth.toString());
        transaction.ele('PeriodYear').txt(entryYear.toString());
        transaction.ele('TransactionDate').txt(entryDateStr);
        transaction.ele('Description').txt(entry.description || entry.reference || 'Journal entry');
        const systemDate = entry.createdAt ? formatDate(new Date(entry.createdAt)) : entryDateStr;
        transaction.ele('SystemEntryDate').txt(systemDate);
        transaction.ele('GLPostingDate').txt(entryDateStr);
        // SAF-T SystemID = transaktionsnummer (system-generated consecutive transaction
        // number) per EO 97 §2(b). Type SAFshorttextType (max 18 chars).
        // In AlphaFlow, bilagsnummer = transaktionsnummer (same sequential counter),
        // so we emit the same value as TransactionID. This is compliant — the XSD
        // declares no constraint requiring them to differ.
        transaction.ele('SystemID').txt(voucherNo);

        // XSD: <Line> elements are DIRECT children of <Transaction> —
        // there is NO <Lines> wrapper in the SAF-T XSD.
        // Each Line has a CHOICE of DebitAmount OR CreditAmount (not both),
        // and they use AmountStructure (emitAmount helper defined above).

        entry.lines.forEach((line, lineIndex) => {
          const lineNode = transaction.ele('Line');
          // XSD: RecordID type is SAFshorttextType (max 18 chars).
          // Derive from bilagsnummer + line sequence for audit traceability
          // (e.g. "42-01", "42-02"). Must be ≤18 chars — voucherNumber as integer
          // is short, so this fits comfortably.
          const recordId = `${voucherNo}-${(lineIndex + 1).toString().padStart(2, '0')}`.slice(0, 18);
          lineNode.ele('RecordID').txt(recordId);
          lineNode.ele('AccountID').txt(line.account?.number || line.accountId);
          lineNode.ele('Description').txt(
            line.description || entry.description || '',
          );
          // XSD: choice — DebitAmount XOR CreditAmount. Emit the non-zero one.
          const debit = Number(line.debit) || 0;
          const credit = Number(line.credit) || 0;
          if (debit > 0) {
            const da = lineNode.ele('DebitAmount');
            emitAmount(da, debit);
          } else {
            const ca = lineNode.ele('CreditAmount');
            emitAmount(ca, credit);
          }

          if (line.vatCode && line.vatCode !== 'NONE') {
            // XSD: TaxInformation wrapper (not TaxPointDate) for VAT on transaction lines.
            // TaxInformationStructure requires TaxCode (M) + TaxAmount (M, AmountStructure).
            const lineTaxInfo = lineNode.ele('TaxInformation');
            lineTaxInfo.ele('TaxType').txt('VAT');
            lineTaxInfo.ele('TaxCode').txt(line.vatCode);
            // TaxAmount = the line's OWN VAT contribution:
            //   • Lines ON a VAT account (OUTPUT_VAT/INPUT_VAT): the line IS
            //     the tax — its own amount is the tax amount.
            //   • Revenue/expense lines: base × the code's rate — exact per
            //     line, correct for mixed-rate entries, and legitimately
            //     0.00 for 0% codes (SEU/S23/S41/…) where the TaxCode itself
            //     documents the treatment (EU sale / reverse charge).
            // (The previous implementation copied the FIRST matching VAT
            // line's amount onto every line with that code — wrong whenever
            // several lines shared a code.)
            const isVatAccountLine =
              line.account?.group === 'OUTPUT_VAT' ||
              line.account?.group === 'INPUT_VAT';
            const lineRate = VAT_RATE_MAP[line.vatCode] ?? 0;
            const lineBase = Math.abs(Number(line.debit) || Number(line.credit) || 0);
            const computedTaxAmount = isVatAccountLine
              ? lineBase
              : Math.round(lineBase * lineRate) / 100;
            const lineTaxAmount = lineTaxInfo.ele('TaxAmount');
            emitAmount(lineTaxAmount, computedTaxAmount);
          }
        });
      });

      // ═══════════════════════════════════════════════════════════════
      // 4. SourceDocuments (O 0..1) — SalesInvoices
      // ═══════════════════════════════════════════════════════════════
      const salesRelatedEntries = journalEntries.filter((entry) =>
        entry.lines.some(
          (line) =>
            line.account?.type === 'REVENUE' ||
            line.account?.group === 'SALES_REVENUE' ||
            line.account?.group === 'OUTPUT_VAT',
        ),
      );

      // Build a lookup map: lowercase contact name → CustomerID, so we can
      // match journal entry descriptions against customer names.
      // SAF-T requires that <CustomerID> in <Invoice> references a <CustomerID>
      // defined in <MasterFiles><Customers>. Without this, the XSD's xs:keyref
      // constraint fails (DANGLING_CUSTOMER_REF validation error).
      const customerNameToId = new Map<string, string>();
      // Also build a map: customerId → contact address data (for BillingAddress in invoices)
      const customerIdToContact = new Map<string, { address?: string | null; city?: string | null; postalCode?: string | null; country?: string | null }>();
      for (const c of customerContacts) {
        customerNameToId.set(c.name.toLowerCase(), c.id);
        customerIdToContact.set(c.id, { address: c.address, city: c.city, postalCode: c.postalCode, country: c.country });
      }
      // Fallback CustomerID: the placeholder "GEN-001" is always defined in
      // MasterFiles/Customers (either as a real customer or the placeholder).
      const FALLBACK_CUSTOMER_ID = customerContacts.length > 0
        ? customerContacts[0].id
        : 'GEN-001';

      if (salesRelatedEntries.length > 0) {
        const sourceDocuments = root.ele('SourceDocuments');
        const salesInvoices = sourceDocuments.ele('SalesInvoices');

        // XSD requires NumberOfEntries, TotalDebit, TotalCredit BEFORE
        // the <Invoice> elements. TotalDebit is 0 for sales invoices
        // (all amounts are credits); TotalCredit = sum of sales + VAT.
        let salesTotalCredit = 0;
        let salesInvoiceCount = 0;

        // First pass: compute totals
        for (const entry of salesRelatedEntries) {
          const salesLines = entry.lines.filter(
            (line) =>
              line.account?.type === 'REVENUE' ||
              line.account?.group === 'SALES_REVENUE' ||
              line.account?.group === 'OUTPUT_VAT',
          );
          if (salesLines.length === 0) continue;
          // Only count invoices that have at least one non-OUTPUT_VAT line
          const hasInvoiceLines = salesLines.some(l => l.account?.group !== 'OUTPUT_VAT');
          if (!hasInvoiceLines) continue;
          salesInvoiceCount++;
          for (const line of salesLines) {
            if (line.account?.group === 'OUTPUT_VAT') continue;
            salesTotalCredit += Number(line.credit) || 0;
          }
        }

        salesInvoices.ele('NumberOfEntries').txt(salesInvoiceCount.toString());
        salesInvoices.ele('TotalDebit').txt(formatNumber(0));
        salesInvoices.ele('TotalCredit').txt(formatNumber(r(salesTotalCredit)));

        // Second pass: emit each invoice
        let invoiceIndex = 0;
        salesRelatedEntries.forEach((entry) => {
          const salesLines = entry.lines.filter(
            (line) =>
              line.account?.type === 'REVENUE' ||
              line.account?.group === 'SALES_REVENUE' ||
              line.account?.group === 'OUTPUT_VAT',
          );

          if (salesLines.length === 0) return;

          // Filter out OUTPUT_VAT lines — they are VAT postings, not invoice lines.
          // If after filtering there are no lines left (e.g. a pure VAT adjustment
          // entry with only OUTPUT_VAT lines), skip this invoice entirely.
          const invoiceLines = salesLines.filter(l => l.account?.group !== 'OUTPUT_VAT');
          if (invoiceLines.length === 0) return;

          // Resolve CustomerID: try to match the entry description/reference
          // against a known customer name. If no match, fall back to the
          // placeholder customer so the xs:keyref constraint still passes.
          const descLower = (entry.description || '').toLowerCase();
          const refLower = (entry.reference || '').toLowerCase();
          let resolvedCustomerId = FALLBACK_CUSTOMER_ID;
          for (const [name, id] of customerNameToId) {
            if (descLower.includes(name) || refLower.includes(name)) {
              resolvedCustomerId = id;
              break;
            }
          }

          const invoice = salesInvoices.ele('Invoice');
          invoiceIndex++;
          invoice.ele('InvoiceNo').txt(entry.reference || `JE-${invoiceIndex.toString().padStart(6, '0')}`);
          // XSD InvoiceStructure: InvoiceNo, then CustomerInfo (choice, contains
          // CustomerID/Name + BillingAddress), then AccountID, Period, PeriodYear,
          // InvoiceDate, InvoiceType.
          // CustomerID must be wrapped in <CustomerInfo>, not a direct child.
          const customerInfo = invoice.ele('CustomerInfo');
          customerInfo.ele('CustomerID').txt(resolvedCustomerId);
          // BillingAddress is mandatory inside CustomerInfo — use the
          // matched customer's address data (not "Unknown" placeholders).
          const matchedContact = customerIdToContact.get(resolvedCustomerId);
          const billingAddr = customerInfo.ele('BillingAddress');
          billingAddr.ele('StreetName').txt(matchedContact?.address || 'Unknown');
          billingAddr.ele('City').txt(matchedContact?.city || 'Unknown');
          billingAddr.ele('PostalCode').txt(matchedContact?.postalCode || '0000');
          billingAddr.ele('Country').txt(normalizeCountry(matchedContact?.country) || 'DK');
          invoice.ele('InvoiceDate').txt(formatDate(new Date(entry.date)));
          invoice.ele('InvoiceType').txt('Invoice');

          // SAF-T Invoice TransactionID is a CROSS-REFERENCE to the GL Transaction's
          // TransactionID (xs:keyref RefSalesInvoiceTransactionReference → KeyTransactionReference).
          // It must match the voucher number used in the GL <Transaction> above — NOT the
          // invoice number (which goes in <InvoiceNo>). See XSD lines 2151-2155.
          // Entries without voucherNumber are already skipped in the GL loop above,
          // so entry.voucherNumber is guaranteed non-null here.
          invoice.ele('GLPostingDate').txt(formatDate(new Date(entry.date)));
          invoice.ele('TransactionID').txt(entry.voucherNumber!);

          // XSD: <Line> elements are DIRECT children of <Invoice> — no <Lines> wrapper.
          // XSD Invoice Line order: LineNumber, AccountID, [Analysis, OrderReferences,
          // ShipTo, ShipFrom], GoodsServicesID (M!), [ProductCode, ProductDescription,
          // Delivery], Quantity, InvoiceUOM, ..., UnitPrice (M), [InvoiceDate, References],
          // Description (M), InvoiceLineAmount (M), DebitCreditIndicator (M, 'D'|'C'),
          // [ShippingCostsAmount], TaxInformation.
          // NOTE: Settlement is a child of INVOICE (after all Lines), not of Line.
          salesLines.forEach((line, lineIdx) => {
            // Use the pre-filtered invoiceLines (OUTPUT_VAT already excluded)
            // but iterate over the original to maintain index consistency
            if (line.account?.group === 'OUTPUT_VAT') return;

            const invLine = invoice.ele('Line');
            invLine.ele('LineNumber').txt((invoiceIndex + 1).toString());
            invLine.ele('AccountID').txt(line.account?.number || line.accountId);
            // XSD: GoodsServicesID is mandatory
            invLine.ele('GoodsServicesID').txt(`GS-${lineIdx + 1}`);
            invLine.ele('Quantity').txt('1');
            invLine.ele('UnitPrice').txt(formatNumber(Number(line.credit) || Number(line.debit) || 0));
            invLine.ele('Description').txt(line.description || entry.description || '');

            // InvoiceLineAmount (AmountStructure)
            const lineAmount = invLine.ele('InvoiceLineAmount');
            emitAmount(lineAmount, Number(line.credit) || Number(line.debit) || 0);

            // DebitCreditIndicator — XSD enum: 'D' (Debit) or 'C' (Credit)
            invLine.ele('DebitCreditIndicator').txt('C');

            const vatCode = line.vatCode || 'NONE';
            if (vatCode !== 'NONE') {
              const invTax = invLine.ele('TaxInformation');
              invTax.ele('TaxType').txt('VAT');
              invTax.ele('TaxCode').txt(vatCode);
              // The line's own VAT contribution = base × the code's rate.
              // Exact per line (correct for mixed-rate invoices) and
              // legitimately 0.00 for 0% codes (EU sale / reverse charge) —
              // the TaxCode itself documents the treatment. (Previously the
              // FIRST output-VAT line's amount was copied onto every coded
              // line — wrong for mixed invoices and for 0% codes.)
              const invLineRate = VAT_RATE_MAP[vatCode] ?? 0;
              const invLineBase =
                Number(line.credit) || Number(line.debit) || 0;
              const taxAmount = invTax.ele('TaxAmount');
              emitAmount(taxAmount, Math.round(invLineBase * invLineRate) / 100);
            }
          });

          // XSD: Settlement is a child of INVOICE (after all Line elements).
          // SettlementDiscount (M) comes before SettlementAmount.
          const invoiceTotal = salesLines.reduce((sum, line) => {
            if (line.account?.group === 'OUTPUT_VAT') return sum;
            const vatLine = entry.lines.find(
              (l) => l.account?.group === 'OUTPUT_VAT' && Number(l.credit) > 0,
            );
            return sum + (Number(line.credit) || Number(line.debit) || 0) + (Number(vatLine?.credit) || 0);
          }, 0);
          const settlement = invoice.ele('Settlement');
          settlement.ele('SettlementDiscount').txt('0');
          const settlementAmount = settlement.ele('SettlementAmount');
          emitAmount(settlementAmount, invoiceTotal);

          // XSD: DocumentTotals is mandatory — TaxInformationTotals, NetTotal, GrossTotal
          const docTotals = invoice.ele('DocumentTotals');
          const salesNetTotal = salesLines.reduce((sum, line) => {
            if (line.account?.group === 'OUTPUT_VAT') return sum;
            return sum + (Number(line.credit) || Number(line.debit) || 0);
          }, 0);
          const vatTotal = entry.lines
            .filter((l) => l.account?.group === 'OUTPUT_VAT' && Number(l.credit) > 0)
            .reduce((sum, l) => sum + Number(l.credit) || 0, 0);

          // TaxInformationTotals (mandatory) — must always have TaxType + TaxCode
          // per XSD (at least one of TaxType/TaxCode is required).
          // TaxBase is xs:decimal (simple text), TaxAmount is AmountStructure.
          const taxInfoTotals = docTotals.ele('TaxInformationTotals');
          const firstVatCode = salesLines.find(l => l.vatCode && l.vatCode !== 'NONE')?.vatCode || 'S25';
          taxInfoTotals.ele('TaxType').txt('VAT');
          taxInfoTotals.ele('TaxCode').txt(firstVatCode);
          taxInfoTotals.ele('TaxBase').txt(formatNumber(salesNetTotal));
          const taxAmountTotals = taxInfoTotals.ele('TaxAmount');
          emitAmount(taxAmountTotals, vatTotal);
          docTotals.ele('NetTotal').txt(formatNumber(salesNetTotal));
          docTotals.ele('GrossTotal').txt(formatNumber(salesNetTotal + vatTotal));
        });
      }

      // NOTE: <Totals> element removed — it does NOT exist in the SAF-T XSD.
      // NumberOfEntries, TotalDebit, TotalCredit are now direct children of
      // <GeneralLedgerEntries> (see section 3 above).

      const xmlString = doc.end({ prettyPrint: true });

      // ───── Schema Validation ─────
      logger.info('[SAF-T Export] Validating generated XML (v2.1)...');

      const schemaValidation = validateSAFT(xmlString);
      logValidationResults(schemaValidation, 'SAF-T v2.1 Validation');

      const responseHeaders: Record<string, string> = {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="SAF-T-${month || 'export'}-${Date.now()}.xml"`,
        'X-Validation-Valid': schemaValidation.isValid ? 'true' : 'false',
        'X-Validation-Errors': schemaValidation.errors.length.toString(),
        'X-Validation-Warnings': schemaValidation.warnings.length.toString(),
        'X-Validation-Checks': schemaValidation.summary.totalChecks.toString(),
        'X-Validation-Passed': schemaValidation.summary.passed.toString(),
        'X-SAFT-Version': SAFT_VERSION,
      };

      logger.info(
        `[SAF-T Export] Export complete (v${SAFT_VERSION}). Journal entries: ${journalEntries.length}, ` +
          `Total Debit: ${formatNumber(totalDebit)}, Total Credit: ${formatNumber(totalCredit)}, ` +
          `Output VAT: ${formatNumber(totalOutputVAT)}, Input VAT: ${formatNumber(totalInputVAT)}, ` +
          `Net VAT: ${formatNumber(totalOutputVAT - totalInputVAT)}. ` +
          `Valid: ${schemaValidation.isValid}, Errors: ${schemaValidation.errors.length}, Warnings: ${schemaValidation.warnings.length}`,
      );

      return new NextResponse(xmlString, {
        status: 200,
        headers: responseHeaders,
      });
    } catch (error) {
      logger.error('[SAF-T Export] Critical error:', error);
      return NextResponse.json(
        {
          error: 'Failed to generate SAF-T file',
          details: error instanceof Error ? error.message : 'Unknown error',
        },
        { status: 500 },
      );
    }
  }
);

// ─── VAT Code Description Helper ────────────────────────────────────

function getVatCodeDescription(code: string): string {
  // Use the official SAF-T VAT code description if available
  const saftVatCode = getSaftVatCode(code);
  if (saftVatCode) {
    return saftVatCode.heading;
  }

  // Fallback for codes without an official mapping
  const descriptions: Record<string, string> = {
    NONE: 'No VAT',
  };
  return descriptions[code] || code;
}

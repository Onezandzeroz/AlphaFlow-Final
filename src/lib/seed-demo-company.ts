/**
 * Seed script for the demo company "Nordisk Erhverv ApS"
 *
 * Creates a clean, easy-to-follow demo dataset for a stable IT consulting
 * company in Copenhagen. Covers the previous full year (all 12 months CLOSED)
 * through the current date (past months CLOSED, current month OPEN).
 *
 * Architecture: Journal entries are the SINGLE SOURCE OF TRUTH.
 * Invoices, transactions, and bank statements reference the same business events.
 *
 * All dates are computed dynamically from `new Date()`.
 */

import { db } from '@/lib/db'
import { seedChartOfAccounts } from '@/lib/seed-chart-of-accounts'
import { assignVoucherNumberIfPosted } from '@/lib/voucher-number'
import { auditCreate } from '@/lib/audit'
import {
  TransactionType,
  InvoiceStatus,
  JournalEntryStatus,
  ContactType,
  PeriodStatus,
  VATCode,
  RecurringFrequency,
  RecurringStatus,
  ReconciliationStatus,
} from '@prisma/client'

// ─── Helpers ──────────────────────────────────────────────────────

/** Create a Date at midnight UTC for a given year/month/day */
function d(year: number, month: number, day: number): Date {
  return new Date(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00.000Z`)
}

/** Round to 2 decimal places */
function r(n: number): number {
  return Math.round(n * 100) / 100
}

/** Compute 25% VAT from net amount */
function vat25(net: number): number {
  return r(net * 0.25)
}

/** Net + 25% VAT */
function gross25(net: number): number {
  return r(net * 1.25)
}

/** Pseudo-random seeded number for deterministic output */
function seededRandom(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280
  return x - Math.floor(x)
}

/** Add days to a Date (safe) */
function addDays(date: Date, days: number): Date {
  const result = new Date(date)
  result.setDate(result.getDate() + days)
  return result
}

/** Get last day of month */
function lastDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

// ─── Dynamic Date Ranges ──────────────────────────────────────────

const NOW = new Date()
const CURRENT_YEAR = NOW.getFullYear()
const CURRENT_MONTH = NOW.getMonth() + 1 // 1-indexed
const PREV_YEAR = CURRENT_YEAR - 1

// Danish month names
const MONTH_NAMES = [
  'januar', 'februar', 'marts', 'april', 'maj', 'juni',
  'juli', 'august', 'september', 'oktober', 'november', 'december',
]

// ─── Stable Company Parameters (no growth — mature business) ─────

const SALARY_GROSS = 85000
const SALARY_EMPLOYER = 15000   // ATP, AM-bidrag
const SALARY_PENSION = 8000     // pensionsbidrag
const SALARY_TOTAL = SALARY_GROSS + SALARY_EMPLOYER + SALARY_PENSION // 108,000

const RENT_NET = 18000
const TELECOM_NET = 5000
const INSURANCE_Q = 12000       // quarterly, VAT exempt
const DEPRECIATION_Q = 10000    // quarterly
// One-off office supplies purchase (prev year August) — the CANCELLED
// purchase demo: the journal entry gets neutralised by a modpostering,
// and the purchase list shows the row greyed out + ANNULLERET preview.
const OFFICE_NET = 3200

const OPENING_BALANCE = 500000
const CARRIED_RECEIVABLES = 200000 // pre-existing receivables from prior period
const IT_EQUIPMENT_COST = 400000 // historical cost of IT equipment at company formation

// Service descriptions for invoices
const SERVICE_DESCRIPTIONS = [
  'IT-rådgivning og konsulentbistand',
  'Systemintegration og implementation',
  'Cloud migration og infrastruktur',
  'Digital transformation og strategi',
  'Udvikling af kundespecifikke løsninger',
  'Drift og vedligeholdelse af IT-systemer',
]

// ─── Contact Data ─────────────────────────────────────────────────

interface ContactSeed {
  name: string
  cvrNumber: string
  email: string
  phone: string
  address: string
  city: string
  postalCode: string
  type: ContactType
  notes: string
}

const CONTACT_DATA: ContactSeed[] = [
  // 4 Customers
  {
    name: 'DataDrift ApS',
    cvrNumber: '28473650',
    email: 'kundeservice@datadrift.dk',
    phone: '+45 33 98 76 54',
    address: 'Amagerbrogade 88',
    city: 'København S',
    postalCode: '2300',
    type: 'CUSTOMER',
    notes: 'IT services kunde – løbende rådgivningsopgaver',
  },
  {
    name: 'Copenhagen Digital Hub',
    cvrNumber: '31927481',
    email: 'info@cphdigitalhub.dk',
    phone: '+45 33 54 32 10',
    address: 'Nørrebrogade 15',
    city: 'København N',
    postalCode: '2200',
    type: 'CUSTOMER',
    notes: 'Digital transformationskunde – større projekter',
  },
  {
    name: 'Skandinavisk Tech Solutions',
    cvrNumber: '27584930',
    email: 'hello@skanditech.dk',
    phone: '+45 86 12 34 56',
    address: 'Banegårdspladsen 7',
    city: 'Aarhus C',
    postalCode: '8000',
    type: 'CUSTOMER',
    notes: 'Konsulentkunde – rådgivning og support',
  },
  {
    name: 'Nordic Cloud Partners',
    cvrNumber: '34216758',
    email: 'contact@nordiccloudpartners.dk',
    phone: '+45 33 21 98 76',
    address: 'Østergade 22',
    city: 'København K',
    postalCode: '1100',
    type: 'CUSTOMER',
    notes: 'Cloud migreringskunde – store implementationer',
  },
  // 3 Suppliers
  {
    name: 'TechSupply Danmark',
    cvrNumber: '25837491',
    email: 'salg@techsupply.dk',
    phone: '+45 43 22 11 00',
    address: 'Herlev Hovedgade 120',
    city: 'Herlev',
    postalCode: '2730',
    type: 'SUPPLIER',
    notes: 'IT hardware leverandør – servere, workstations, peripherals',
  },
  {
    name: 'København Kontor Service',
    cvrNumber: '29104837',
    email: 'ordre@kbhkontor.dk',
    phone: '+45 33 14 55 66',
    address: 'Frederikssundsvej 34',
    city: 'København NV',
    postalCode: '2400',
    type: 'SUPPLIER',
    notes: 'Kontorartikler og kontormøbler',
  },
  {
    name: 'Dansk IT Sikkerhed',
    cvrNumber: '31746295',
    email: 'support@danskitsikkerhed.dk',
    phone: '+45 86 18 77 88',
    address: 'Søndergade 55',
    city: 'Aarhus C',
    postalCode: '8000',
    type: 'SUPPLIER',
    notes: 'Sikkerhedstjenester – penetration tests, audit, compliance',
  },
  // 1 Insurance supplier
  {
    name: 'Nordisk Forsikring A/S',
    cvrNumber: '20845731',
    email: 'forsikring@nordiskforsikring.dk',
    phone: '+45 33 77 88 99',
    address: 'Bredgade 30',
    city: 'København K',
    postalCode: '1260',
    type: 'SUPPLIER',
    notes: 'Erhvervsforsikring – ansvars- og indboforsikring',
  },
]

// ─── Precompute Revenue Data ─────────────────────────────────────

interface RevenueItem {
  net: number
  vat: number
  gross: number
  customerIdx: number
  serviceDesc: string
}

/**
 * Pre-generate deterministic revenue for each month so that
 * invoices, JEs, and transactions all reference the same amounts.
 */
function precomputeRevenue(): Map<string, RevenueItem[]> {
  const map = new Map<string, RevenueItem[]>()

  for (const year of [PREV_YEAR, CURRENT_YEAR]) {
    const maxMonth = year === CURRENT_YEAR ? CURRENT_MONTH : 12
    for (let m = 1; m <= maxMonth; m++) {
      const items: RevenueItem[] = []
      for (let i = 0; i < 2; i++) {
        const seed = year * 10000 + m * 100 + i
        // Range [55000, 95000], average ~75,000
        const net = 55000 + Math.round(seededRandom(seed) * 40000 / 500) * 500
        const vat = vat25(net)
        const gross = gross25(net)
        const customerIdx = Math.floor(seededRandom(seed + 1) * 4)
        const descIdx = Math.floor(seededRandom(seed + 2) * SERVICE_DESCRIPTIONS.length)
        items.push({
          net,
          vat,
          gross,
          customerIdx,
          serviceDesc: SERVICE_DESCRIPTIONS[descIdx],
        })
      }
      map.set(`${year}-${m}`, items)
    }
  }
  return map
}

const REVENUE_MAP = precomputeRevenue()

// ─── Invoice Seed Types ──────────────────────────────────────────

interface InvoiceLineItem {
  description: string
  quantity: number
  unitPrice: number
  vatPercent: number
}

interface InvoiceSeed {
  invoiceNumber: string
  contactIndex: number
  issueDate: Date
  dueDate: Date
  status: InvoiceStatus
  lineItems: InvoiceLineItem[]
  cancelled?: boolean
  cancelReason?: string
}

/**
 * Build invoices: 2/month, consistently.
 *
 * Status rules:
 * - Prev year: all PAID except 1 CANCELLED (month 6, invoice 2)
 * - Cur year months 1..CURRENT_MONTH-2: all PAID
 * - Cur year month CURRENT_MONTH-1 (if >= 1): 1 PAID + 1 SENT (not overdue)
 * - Cur year month CURRENT_MONTH: 1 DRAFT + 1 SENT (overdue ~10 days)
 */
function buildInvoices(): InvoiceSeed[] {
  const invoices: InvoiceSeed[] = []
  let seq = 1

  // The one CANCELLED invoice in prev year month 6, index 1
  const CANCELLED_KEY = `${PREV_YEAR}-6`

  for (const year of [PREV_YEAR, CURRENT_YEAR]) {
    const isCurYear = year === CURRENT_YEAR
    const maxMonth = isCurYear ? CURRENT_MONTH : 12

    for (let m = 1; m <= maxMonth; m++) {
      const key = `${year}-${m}`
      const items = REVENUE_MAP.get(key)
      if (!items) continue

      for (let i = 0; i < 2; i++) {
        const item = items[i]
        const invoiceNumber = `NE-${year}-${String(seq).padStart(4, '0')}`
        seq++

        // Determine status
        let status: InvoiceStatus
        let issueDate: Date
        let dueDate: Date
        let cancelled = false
        let cancelReason: string | undefined

        if (!isCurYear) {
          // Previous year
          if (key === CANCELLED_KEY && i === 1) {
            status = 'CANCELLED'
            cancelled = true
            cancelReason = 'SYSTEM:DUPLICATE_INVOICE'
          } else {
            status = 'PAID'
          }
          issueDate = d(year, m, 5 + i * 10)
          dueDate = addDays(issueDate, 30)
        } else if (m < CURRENT_MONTH - 1) {
          // Current year, well in the past
          status = 'PAID'
          issueDate = d(year, m, 5 + i * 10)
          dueDate = addDays(issueDate, 30)
        } else if (m === CURRENT_MONTH - 1 && CURRENT_MONTH > 1) {
          // Previous month in current year
          if (i === 0) {
            status = 'PAID'
          } else {
            // SENT, due date in the future (not overdue)
            status = 'SENT'
          }
          issueDate = d(year, m, 5 + i * 10)
          dueDate = addDays(issueDate, 30)
        } else {
          // Current month
          issueDate = d(year, m, 5 + i * 10)
          dueDate = addDays(issueDate, 30)
          if (i === 0) {
            status = 'DRAFT'
          } else {
            // SENT, overdue by ~10 days
            status = 'SENT'
            dueDate = addDays(NOW, -10)
            issueDate = addDays(dueDate, -30)
          }
        }

        // Build line items — must match the revenue item exactly
        // so that journal entries (single source of truth) stay consistent.
        const lineItems: InvoiceLineItem[] = [
          { description: item.serviceDesc, quantity: 1, unitPrice: item.net, vatPercent: 25 },
        ]

        invoices.push({
          invoiceNumber,
          contactIndex: item.customerIdx,
          issueDate,
          dueDate,
          status,
          lineItems,
          cancelled,
          cancelReason,
        })
      }
    }
  }

  return invoices
}

// ─── Transaction Seed Types ──────────────────────────────────────

interface TransactionSeed {
  date: Date
  type: TransactionType
  amount: number
  description: string
  supplierInvoiceNumber?: string
  vatPercent: number
  key: string                // unique key for post-creation ID lookup (e.g. "rent-2024-1")
  contactIndex?: number
}

/**
 * Build transactions — ONLY purchases, salary, and bank transfers.
 *
 * Live system architecture: SALE transactions do NOT exist in the DB.
 * Sales come from Invoice records → client creates virtual transactions (inv- prefix).
 * This seed mirrors that: invoices provide the sale data, and revenue JEs
 * use invoice-number references so enrichInvoicesWithVAT() can match them.
 */
function buildTransactions(): TransactionSeed[] {
  const txns: TransactionSeed[] = []

  for (const year of [PREV_YEAR, CURRENT_YEAR]) {
    const maxMonth = year === CURRENT_YEAR ? CURRENT_MONTH : 12

    for (let m = 1; m <= maxMonth; m++) {
      const key = `${year}-${m}`
      const items = REVENUE_MAP.get(key)
      if (!items) continue

      // Salary (15th)
      txns.push({
        date: d(year, m, 15),
        type: 'SALARY',
        amount: SALARY_TOTAL,
        description: `Lønninger ${MONTH_NAMES[m - 1]} ${year}`,
        vatPercent: 0,
        key: `salary-${year}-${m}`,
      })

      // Rent (1st) — NET amount (live convention: PURCHASE amount = net)
      txns.push({
        date: d(year, m, 1),
        type: 'PURCHASE',
        amount: RENT_NET,
        description: `Husleje ${MONTH_NAMES[m - 1]} – Vesterbrogade 42`,
        supplierInvoiceNumber: `LEJE-${year}-${String(m).padStart(2, '0')}`,
        vatPercent: 25,
        key: `rent-${year}-${m}`,
      })

      // Telecom (5th) — NET amount
      txns.push({
        date: d(year, m, 5),
        type: 'PURCHASE',
        amount: TELECOM_NET,
        description: `Telefon og internet ${MONTH_NAMES[m - 1]} ${year}`,
        supplierInvoiceNumber: `TEL-${year}-${String(m).padStart(2, '0')}`,
        vatPercent: 25,
        key: `telecom-${year}-${m}`,
      })

      // Quarterly events
      const quarter = Math.ceil(m / 3)

      // Insurance (quarter start months) — no VAT
      if (m === 1 || m === 4 || m === 7 || m === 10) {
        txns.push({
          date: d(year, m, 10),
          type: 'PURCHASE',
          amount: INSURANCE_Q,
          description: `Erhvervsforsikring Q${quarter} – Nordisk Forsikring`,
          supplierInvoiceNumber: `FOR-Q${quarter}-${year}`,
          vatPercent: 0,
          key: `insurance-${year}-${m}`,
          contactIndex: 7,
        })
      }

      // ── Cancelled purchase demo (journal modpostering) ──────────
      // Office supplies purchase from August of the PREVIOUS year whose
      // journal entry was neutralised by a modpostering from the financial
      // journal. The Transaction row itself stays cancelled=false — exactly
      // like the live journal-reverse flow — so the unified purchase list
      // detects the cancellation via the JE (jeCancelled) and renders the
      // row greyed out with the red "Annulleret" badge.
      if (year === PREV_YEAR && m === 8) {
        txns.push({
          date: d(year, m, 18),
          type: 'PURCHASE',
          amount: OFFICE_NET,
          description: 'Kontorartikler og printermateriale – København Kontor Service',
          supplierInvoiceNumber: `KKS-${year}-0842`,
          vatPercent: 25,
          key: `office-cancelled-${year}-${m}`,
        })
      }

      // VAT settlement (quarter end)
      if (m % 3 === 0) {
        const outputVat = calcQuarterlyOutputVat(year, quarter)
        const inputVat = calcQuarterlyInputVat(year, quarter)
        const netVat = r(outputVat - inputVat)
        txns.push({
          date: d(year, m, lastDayOfMonth(year, m)),
          type: 'BANK',
          amount: netVat,
          description: `Momsbetaling Q${quarter} ${year}`,
          vatPercent: 0,
          key: `vat-${year}-${m}`,
        })
      }
    }
  }

  return txns
}

// ─── Journal Entry Seed Types ────────────────────────────────────

interface JELineSeed {
  accountNumber: string
  debit: number
  credit: number
  vatCode?: VATCode
  description?: string
}

interface JESeed {
  date: Date
  description: string
  reference?: string
  status: JournalEntryStatus
  cancelled?: boolean
  /** Why the entry was cancelled (shown in the journal's expanded view +
   *  purchase list preview for cancelled purchases). */
  cancelReason?: string
  lines: JELineSeed[]
}

/** Sum up output VAT from revenue for a given quarter */
function calcQuarterlyOutputVat(year: number, quarter: number): number {
  let total = 0
  for (let m = (quarter - 1) * 3 + 1; m <= quarter * 3; m++) {
    const items = REVENUE_MAP.get(`${year}-${m}`)
    if (!items) continue
    for (let i = 0; i < items.length; i++) {
      // Skip CANCELLED — but its modpostering (REVERSAL-…, NOT cancelled)
      // counts as NEGATIVE output VAT in the register (computeVATRegister
      // excludes the cancelled original yet includes the reversal). The
      // seeded VAT settlement must subtract it too, so the booked payment
      // ties to what the VAT report computes for the quarter.
      if (year === PREV_YEAR && m === 6 && i === 1) {
        total -= items[i].vat
        continue
      }
      // Skip DRAFT
      if (year === CURRENT_YEAR && m === CURRENT_MONTH && i === 0) continue
      total += items[i].vat
    }
  }
  return r(total)
}

/** Sum up input VAT from rent + telecom for a given quarter */
function calcQuarterlyInputVat(year: number, quarter: number): number {
  let total = 0
  for (let j = 0; j < 3; j++) {
    const m = (quarter - 1) * 3 + 1 + j
    total += vat25(RENT_NET) + vat25(TELECOM_NET)
  }
  // The cancelled office purchase's modpostering (REVERSAL-TX-…, NOT
  // cancelled) counts as NEGATIVE input VAT in the register — subtract it
  // here so the seeded Q3 payment ties to the VAT report (same logic as
  // the output-VAT fix for the cancelled sales invoice above).
  if (year === PREV_YEAR && quarter === 3) total -= vat25(OFFICE_NET)
  return r(total)
}

/**
 * Determine whether a revenue item should have a payment JE.
 * Payment JEs are created for PAID invoices whose payment date has passed.
 *
 * MUST stay in sync with the status rules in buildInvoices():
 *   - Prev year: all PAID except CANCELLED (month 6, idx 1)
 *   - Cur year months 1..CURRENT_MONTH-2: all PAID
 *   - Cur year month CURRENT_MONTH-1: idx 0 PAID, idx 1 SENT
 *   - Cur year month CURRENT_MONTH: idx 0 DRAFT, idx 1 SENT
 *
 * With the journal-entries `isPaid` detection (a payment JE exists ⇔ invoice
 * is paid), every PAID invoice MUST have a payment JE — otherwise the
 * Finansjournal page would show "Ubetalt" for a paid invoice.
 */
function shouldHavePaymentJE(year: number, month: number, idx: number): boolean {
  // CANCELLED: no payment JE (invoice was reversed, never paid)
  if (year === PREV_YEAR && month === 6 && idx === 1) return false
  // DRAFT: no JE at all
  if (year === CURRENT_YEAR && month === CURRENT_MONTH && idx === 0) return false

  // Previous year: all paid
  if (year === PREV_YEAR) return true

  // Current year month CURRENT_MONTH-1: only idx 0 is PAID (idx 1 is SENT)
  // → create a payment JE for idx 0 so the invoice shows as "Betalt".
  if (month === CURRENT_MONTH - 1) return idx === 0

  // Current year earlier months: paid if month <= CURRENT_MONTH - 2
  // (i.e., payment would have arrived 30 days after issue in the next month)
  return month <= CURRENT_MONTH - 2
}

/**
 * Determine whether a revenue item should have a revenue JE.
 * All non-DRAFT, non-CANCELLED invoices get a revenue JE.
 */
function shouldHaveRevenueJE(year: number, month: number, idx: number): boolean {
  if (year === CURRENT_YEAR && month === CURRENT_MONTH && idx === 0) return false // DRAFT
  return true // ALL others including CANCELLED (they were originally booked)
}

/**
 * Build all journal entries — the SINGLE SOURCE OF TRUTH.
 *
 * Reference patterns MUST match live API exactly:
 *   - Revenue JEs:   reference = {invoiceNumber}          → enrichInvoicesWithVAT()
 *   - Payment JEs:   reference = {invoiceNumber}-IND      → cash receipt (skipped by enrichInvoicesWithVAT)
 *   - Purchase JEs:  reference = TX-{transactionId8}      → enrichTransactionsWithVAT()
 *   - Salary JEs:    reference = TX-{transactionId8}      → enrichTransactionsWithVAT()
 *   - Bank JEs:      reference = TX-{transactionId8}      → enrichTransactionsWithVAT()
 *   - Depreciation:  reference = AFS-YYYY-Qx              → no VAT enrichment needed
 *   - Special JEs:   reference = descriptive identifier   → no VAT enrichment needed
 */
function buildJournalEntries(
  txIdMap: Map<string, string>,
  invoiceNumberMap: Map<string, string>,
): JESeed[] {
  const entries: JESeed[] = []

  /** Build TX- reference from a transaction key */
  const txRef = (key: string): string => {
    const txId = txIdMap.get(key)
    if (!txId) throw new Error(`Transaction ID not found for key: ${key}`)
    return `TX-${txId.slice(0, 8)}`
  }

  /** Build invoice number reference from revenue key */
  const invRef = (revenueKey: string): string => {
    const invNum = invoiceNumberMap.get(revenueKey)
    if (!invNum) throw new Error(`Invoice number not found for revenue key: ${revenueKey}`)
    return invNum
  }

  // ── Opening balance: Share capital injection ──
  entries.push({
    date: d(PREV_YEAR, 1, 1),
    description: 'Indbetaling af selskabskapital ved stiftelse',
    reference: 'STIFTELSE-001',
    status: 'POSTED',
    lines: [
      { accountNumber: '1100', debit: OPENING_BALANCE, credit: 0, vatCode: 'NONE', description: 'Indskud af selskabskapital på bankkonto' },
      { accountNumber: '3000', debit: 0, credit: OPENING_BALANCE, vatCode: 'NONE', description: 'Selskabskapital' },
    ],
  })

  // ── Opening balance: IT Equipment purchase at formation ──
  entries.push({
    date: d(PREV_YEAR, 1, 1),
    description: 'Indkøb af IT-udstyr ved stiftelse – servere, workstations og netværk',
    reference: 'ANLÆG-ÅBNING',
    status: 'POSTED',
    lines: [
      { accountNumber: '1800', debit: IT_EQUIPMENT_COST, credit: 0, vatCode: 'NONE', description: 'IT-udstyr til indskud' },
      { accountNumber: '3000', debit: 0, credit: IT_EQUIPMENT_COST, vatCode: 'NONE', description: 'Finansieret af selskabskapital' },
    ],
  })

  // ── Carried-forward receivables from prior period ──
  const carriedVat = vat25(r(CARRIED_RECEIVABLES / 1.25))
  const carriedNet = r(CARRIED_RECEIVABLES - carriedVat)
  entries.push({
    date: d(PREV_YEAR, 1, 1),
    description: 'Tilgodehavender fra foregående periode',
    reference: 'REST-ÅBNING',
    status: 'POSTED',
    lines: [
      { accountNumber: '1200', debit: CARRIED_RECEIVABLES, credit: 0, vatCode: 'NONE', description: 'Tilgodehavender overført' },
      { accountNumber: '4100', debit: 0, credit: carriedNet, vatCode: 'S25', description: 'Serviceydelser foregående periode' },
      { accountNumber: '4510', debit: 0, credit: carriedVat, vatCode: 'S25', description: 'Udgående moms foregående periode' },
    ],
  })

  // ── Payment of carried receivables (Jan 3) ──
  entries.push({
    date: d(PREV_YEAR, 1, 3),
    description: 'Kundebetaling modtaget – tilgodehavender fra foregående periode',
    reference: 'BET-REST-ÅBNING',
    status: 'POSTED',
    lines: [
      { accountNumber: '1100', debit: CARRIED_RECEIVABLES, credit: 0, vatCode: 'NONE', description: 'Indbetaling fra kunde' },
      { accountNumber: '1200', debit: 0, credit: CARRIED_RECEIVABLES, vatCode: 'NONE', description: 'Kreditering af tilgodehavende' },
    ],
  })

  // ── Settlement of prior-period output VAT (Jan 2) ──
  // The carried-forward receivables included output VAT that must be settled.
  entries.push({
    date: d(PREV_YEAR, 1, 2),
    description: 'Momsafregning foregående periode – indbetaling til Skattestyrelsen',
    reference: 'MOMS-REST',
    status: 'POSTED',
    lines: [
      { accountNumber: '4510', debit: carriedVat, credit: 0, vatCode: 'NONE', description: 'Udgående moms foregående periode afregnet' },
      { accountNumber: '1100', debit: 0, credit: carriedVat, vatCode: 'NONE', description: 'Momsbetaling fra bankkonto' },
    ],
  })

  // ── Per-month entries ──
  for (const year of [PREV_YEAR, CURRENT_YEAR]) {
    const isCurYear = year === CURRENT_YEAR
    const maxMonth = isCurYear ? CURRENT_MONTH : 12

    for (let m = 1; m <= maxMonth; m++) {
      const key = `${year}-${m}`
      const items = REVENUE_MAP.get(key)
      if (!items) continue

      const quarter = Math.ceil(m / 3)

      // ── Revenue JEs: reference = invoiceNumber (for enrichInvoicesWithVAT) ──
      // NOTE: Revenue lines carry the canonical vatCode (S25) — mirrors the
      // live createAccrualJournalEntry fix that stamps item.vatCode on revenue
      // lines. This makes the SAF-T export emit TaxInformation on every
      // invoice line (Erhvervsstyrelsen data quality).
      for (let i = 0; i < 2; i++) {
        if (!shouldHaveRevenueJE(year, m, i)) continue

        const item = items[i]
        const revenueKey = `${year}-${m}-${i}`
        const invoiceNumber = invRef(revenueKey)
        const customer = CONTACT_DATA[item.customerIdx]
        const day = 5 + i * 10
        const isCancelledInvoice = year === PREV_YEAR && m === 6 && i === 1

        entries.push({
          date: d(year, m, day),
          description: `Faktura ${customer.name} – ${item.serviceDesc} ${MONTH_NAMES[m - 1]} ${year}`,
          reference: invoiceNumber,
          status: 'POSTED',
          cancelled: isCancelledInvoice,
          lines: [
            { accountNumber: '1200', debit: item.gross, credit: 0, vatCode: 'NONE', description: `Tilgodehavende fra ${customer.name}` },
            { accountNumber: '4100', debit: 0, credit: item.net, vatCode: 'S25', description: `Serviceydelse – ${item.serviceDesc}` },
            { accountNumber: '4510', debit: 0, credit: item.vat, vatCode: 'S25', description: 'Udgående moms 25%' },
          ],
        })

        // ── Reversal JE (modpostering) for the CANCELLED invoice ──
        // Mirrors the live cancel flow: creates a counter-entry with swapped
        // debit/credit that neutralizes the original. The original JE stays
        // in the journal (cancelled=true) and the reversal documents the
        // cancellation with the reason in the description.
        if (isCancelledInvoice) {
          entries.push({
            date: d(year, m, day + 1), // reversed the day after
            description: `Modpostering – annullering af faktura ${invoiceNumber} (dobbelt faktura)`,
            reference: `REVERSAL-${invoiceNumber}`,
            status: 'POSTED',
            lines: [
              { accountNumber: '1200', debit: 0, credit: item.gross, vatCode: 'NONE', description: `Tilgodehavende returneret – ${customer.name}` },
              { accountNumber: '4100', debit: item.net, credit: 0, vatCode: 'S25', description: `Serviceydelse returneret – ${item.serviceDesc}` },
              { accountNumber: '4510', debit: item.vat, credit: 0, vatCode: 'S25', description: 'Udgående moms tilbageført' },
            ],
          })
        }
      }

      // ── Payment JEs: reference = {invoiceNumber}-IND (cash receipt pattern) ──
      for (let i = 0; i < 2; i++) {
        if (!shouldHavePaymentJE(year, m, i)) continue

        const item = items[i]
        const revenueKey = `${year}-${m}-${i}`
        const invoiceNumber = invRef(revenueKey)
        const customer = CONTACT_DATA[item.customerIdx]
        const day = 5 + i * 10
        const paymentDate = addDays(d(year, m, day), 30)

        entries.push({
          date: paymentDate,
          description: `Kundebetaling modtaget – ${customer.name} (${invoiceNumber})`,
          reference: `${invoiceNumber}-IND`,
          status: 'POSTED',
          lines: [
            { accountNumber: '1100', debit: item.gross, credit: 0, vatCode: 'NONE', description: `Indbetaling fra ${customer.name}` },
            { accountNumber: '1200', debit: 0, credit: item.gross, vatCode: 'NONE', description: 'Kreditering af tilgodehavende' },
          ],
        })
      }

      // ── Salary JE: reference = TX-{salaryTxId8} ──
      entries.push({
        date: d(year, m, 25),
        description: `Lønafregning ${MONTH_NAMES[m - 1]} ${year}`,
        reference: txRef(`salary-${year}-${m}`),
        status: 'POSTED',
        lines: [
          { accountNumber: '7000', debit: SALARY_GROSS, credit: 0, vatCode: 'NONE', description: 'Bruttolønninger' },
          { accountNumber: '7100', debit: SALARY_EMPLOYER, credit: 0, vatCode: 'NONE', description: 'ATP og arbejdsgiverbidrag' },
          { accountNumber: '7200', debit: SALARY_PENSION, credit: 0, vatCode: 'NONE', description: 'Pensionsbidrag' },
          { accountNumber: '1100', debit: 0, credit: SALARY_TOTAL, vatCode: 'NONE', description: 'Udbetaling fra bankkonto' },
        ],
      })

      // ── Rent JE: reference = TX-{rentTxId8} (has K25 on INPUT_VAT account) ──
      entries.push({
        date: d(year, m, 1),
        description: `Husleje ${MONTH_NAMES[m - 1]} ${year} – Vesterbrogade 42`,
        reference: txRef(`rent-${year}-${m}`),
        status: 'POSTED',
        lines: [
          { accountNumber: '8000', debit: RENT_NET, credit: 0, vatCode: 'NONE', description: 'Husleje ekskl. moms' },
          { accountNumber: '5410', debit: vat25(RENT_NET), credit: 0, vatCode: 'K25', description: 'Indgående moms 25%' },
          { accountNumber: '1100', debit: 0, credit: gross25(RENT_NET), vatCode: 'NONE', description: 'Betaling fra bankkonto' },
        ],
      })

      // ── Telecom JE: reference = TX-{telecomTxId8} (has K25 on INPUT_VAT account) ──
      entries.push({
        date: d(year, m, 5),
        description: `Telefon og internet ${MONTH_NAMES[m - 1]} ${year}`,
        reference: txRef(`telecom-${year}-${m}`),
        status: 'POSTED',
        lines: [
          { accountNumber: '8600', debit: TELECOM_NET, credit: 0, vatCode: 'NONE', description: 'Telefon og internet ekskl. moms' },
          { accountNumber: '5410', debit: vat25(TELECOM_NET), credit: 0, vatCode: 'K25', description: 'Indgående moms 25%' },
          { accountNumber: '1100', debit: 0, credit: gross25(TELECOM_NET), vatCode: 'NONE', description: 'Betaling fra bankkonto' },
        ],
      })

      // ── Quarterly entries ──
      const isQuarterEnd = m % 3 === 0
      const isQuarterStart = m === 1 || m === 4 || m === 7 || m === 10

      // Insurance (quarter start) — no VAT
      if (isQuarterStart) {
        entries.push({
          date: d(year, m, 10),
          description: `Erhvervsforsikring Q${quarter} ${year} – Nordisk Forsikring A/S`,
          reference: txRef(`insurance-${year}-${m}`),
          status: 'POSTED',
          lines: [
            { accountNumber: '8400', debit: INSURANCE_Q, credit: 0, vatCode: 'NONE', description: 'Forsikringspræmie (momsfri)' },
            { accountNumber: '1100', debit: 0, credit: INSURANCE_Q, vatCode: 'NONE', description: 'Betaling fra bankkonto' },
          ],
        })
      }

      // ── Cancelled office purchase + modpostering (demo) ───────────
      // Mirrors the LIVE journal-reverse flow: the ORIGINAL JE is marked
      // cancelled=true (its data stays intact — the purchase list +
      // preview read the original amounts from it), and a modpostering
      // with swapped debit/credit neutralises it. The reversal reference
      // `REVERSAL-TX-<id8>` matches the live transaction-cancel pattern
      // so the journal's pairing (reversedOriginalRefs) collapses the pair
      // into one greyed row. Dated at the original's date, exactly like
      // /api/journal-entries/[id]/reverse does.
      if (year === PREV_YEAR && m === 8) {
        const officeKey = `office-cancelled-${year}-${m}`
        entries.push({
          date: d(year, m, 18),
          description: 'Kontorartikler og printermateriale – København Kontor Service',
          reference: txRef(officeKey),
          status: 'POSTED',
          cancelled: true,
          cancelReason: 'Dobbelt faktura – leverandøren sendte fakturaen to gange',
          lines: [
            { accountNumber: '8700', debit: OFFICE_NET, credit: 0, vatCode: 'NONE', description: 'Kontorartikler og printermateriale ekskl. moms' },
            { accountNumber: '5410', debit: vat25(OFFICE_NET), credit: 0, vatCode: 'K25', description: 'Indgående moms 25%' },
            { accountNumber: '1100', debit: 0, credit: gross25(OFFICE_NET), vatCode: 'NONE', description: 'Betaling fra bankkonto' },
          ],
        })
        entries.push({
          date: d(year, m, 18), // same date as the original (live reverse behaviour)
          description: 'Modpostering – Kontorartikler og printermateriale (dobbelt faktura)',
          reference: `REVERSAL-${txRef(officeKey)}`,
          status: 'POSTED',
          lines: [
            { accountNumber: '8700', debit: 0, credit: OFFICE_NET, vatCode: 'NONE', description: 'Kontorartikler returneret – dobbelt faktura' },
            { accountNumber: '5410', debit: 0, credit: vat25(OFFICE_NET), vatCode: 'K25', description: 'Indgående moms tilbageført' },
            { accountNumber: '1100', debit: gross25(OFFICE_NET), credit: 0, vatCode: 'NONE', description: 'Tilbageførsel til bankkonto' },
          ],
        })
      }

      // Depreciation (quarter end) — no VAT, no enrichment needed
      if (isQuarterEnd) {
        entries.push({
          date: d(year, m, lastDayOfMonth(year, m)),
          description: `Afskrivning på IT-udstyr Q${quarter} ${year}`,
          reference: `AFS-${year}-Q${quarter}`,
          status: 'POSTED',
          lines: [
            { accountNumber: '8900', debit: DEPRECIATION_Q, credit: 0, vatCode: 'NONE', description: 'Afskrivning IT-udstyr' },
            { accountNumber: '1800', debit: 0, credit: DEPRECIATION_Q, vatCode: 'NONE', description: 'Nedskrivning af anlægsaktiv' },
          ],
        })
      }

      // VAT Settlement (quarter end)
      if (isQuarterEnd) {
        const outputVat = calcQuarterlyOutputVat(year, quarter)
        const inputVat = calcQuarterlyInputVat(year, quarter)
        const netVat = r(outputVat - inputVat)

        entries.push({
          date: d(year, m, lastDayOfMonth(year, m)),
          description: `Momsafregning Q${quarter} ${year} – indbetaling til Skattestyrelsen`,
          reference: txRef(`vat-${year}-${m}`),
          status: 'POSTED',
          lines: [
            { accountNumber: '4510', debit: outputVat, credit: 0, vatCode: 'NONE', description: `Udgående moms Q${quarter} afregnet` },
            { accountNumber: '5410', debit: 0, credit: inputVat, vatCode: 'NONE', description: `Indgående moms Q${quarter} afregnet` },
            { accountNumber: '1100', debit: 0, credit: netVat, vatCode: 'NONE', description: 'Momsbetaling fra bankkonto' },
          ],
        })
      }

      // ── Miscellaneous near-match JEs for August 2026 ──────────────
      //
      // These 6 journal entries correspond to the 6 "unmatched" bank
      // statement lines in docs/test-data/kontoudtog-eksempel-august-2026.csv.
      // They are deliberately given:
      //   • Slightly DIFFERENT descriptions (exercises fuzzy/AI matching)
      //   • Small AMOUNT MISMATCHES (0.45–2.50 DKK) so the inline auto-matcher
      //     (±0.01 tolerance) does NOT auto-match them, but they DO appear as
      //     top candidates in the manual-match dialog (sorted by amount
      //     proximity) and as pre-filtered candidates for batchAiMatch.
      //
      // This lets users practice manual matching and AI suggestions against
      // realistic near-matches rather than an empty candidate list.
      //
      // All use vatCode 'NONE' so they don't affect the seed's carefully
      // computed quarterly VAT figures.
      if (year === CURRENT_YEAR && m === 8) {
        // 1. MobilePay +450.00 → JE +449.50 (mismatch 0.50, diff name)
        entries.push({
          date: d(year, m, 7),
          description: 'Kundebetaling – MobilePay julie',
          reference: 'MISC-MOBILEPAY-1',
          status: 'POSTED',
          lines: [
            { accountNumber: '1100', debit: 449.50, credit: 0, vatCode: 'NONE', description: 'Indbetaling MobilePay' },
            { accountNumber: '5000', debit: 0, credit: 449.50, vatCode: 'NONE', description: 'Andre driftsindtægter – MobilePay' },
          ],
        })

        // 2. Dankort Føtex -412.50 → JE -410.00 (mismatch 2.50, diff name, 1 day earlier)
        entries.push({
          date: d(year, m, 11),
          description: 'Repræsentation Føtex',
          reference: 'MISC-FOETEX',
          status: 'POSTED',
          lines: [
            { accountNumber: '8300', debit: 410.00, credit: 0, vatCode: 'NONE', description: 'Repræsentation – Føtex' },
            { accountNumber: '1100', debit: 0, credit: 410.00, vatCode: 'NONE', description: 'Dankortbetaling Føtex' },
          ],
        })

        // 3. MobilePay +125.00 → JE +125.50 (mismatch 0.50, diff name, 1 day later)
        entries.push({
          date: d(year, m, 19),
          description: 'Kontantsalg MobilePay',
          reference: 'MISC-MOBILEPAY-2',
          status: 'POSTED',
          lines: [
            { accountNumber: '1100', debit: 125.50, credit: 0, vatCode: 'NONE', description: 'Indbetaling MobilePay' },
            { accountNumber: '5000', debit: 0, credit: 125.50, vatCode: 'NONE', description: 'Kontantsalg via MobilePay' },
          ],
        })

        // 4. GLS -389.00 → JE -390.00 (mismatch 1.00, diff name)
        entries.push({
          date: d(year, m, 20),
          description: 'Forsendelse GLS pakke',
          reference: 'MISC-GLS',
          status: 'POSTED',
          lines: [
            { accountNumber: '8700', debit: 390.00, credit: 0, vatCode: 'NONE', description: 'Porto og forsendelse – GLS' },
            { accountNumber: '1100', debit: 0, credit: 390.00, vatCode: 'NONE', description: 'Betalingservice GLS' },
          ],
        })

        // 5. Bankgebyr -25.00 → JE -24.50 (mismatch 0.50, diff name, 1 day earlier)
        entries.push({
          date: d(year, m, 27),
          description: 'Bankgebyr Nordea',
          reference: 'MISC-BANKGEBYR',
          status: 'POSTED',
          lines: [
            { accountNumber: '9000', debit: 24.50, credit: 0, vatCode: 'NONE', description: 'Finansielle omkostninger – bankgebyr' },
            { accountNumber: '1100', debit: 0, credit: 24.50, vatCode: 'NONE', description: 'Bankgebyr trukket' },
          ],
        })

        // 6. Renter +23.45 → JE +23.00 (mismatch 0.45, diff name)
        entries.push({
          date: d(year, m, 30),
          description: 'Renteindtægt bank',
          reference: 'MISC-RENTER',
          status: 'POSTED',
          lines: [
            { accountNumber: '1100', debit: 23.00, credit: 0, vatCode: 'NONE', description: 'Rente kredit bank' },
            { accountNumber: '9300', debit: 0, credit: 23.00, vatCode: 'NONE', description: 'Renteindtægter' },
          ],
        })
      }
    }
  }

  // ── Year-end closing for previous year ──
  // Danish year-end closing must:
  // 1. Close revenue accounts (debit to zero)
  // 2. Close expense accounts (credit to zero)
  // 3. Transfer net income to retained earnings (3300 → 3400)

  const prevYearRevenue = calcTotalAccountCredit(PREV_YEAR, '4100')
  const prevYearTotalExpenses = r(
    SALARY_GROSS * 12 +
    SALARY_EMPLOYER * 12 +
    SALARY_PENSION * 12 +
    RENT_NET * 12 +
    INSURANCE_Q * 4 +
    TELECOM_NET * 12 +
    DEPRECIATION_Q * 4
  )
  const prevYearNetIncome = r(prevYearRevenue - prevYearTotalExpenses)

  if (prevYearRevenue > 0) {
    // Entry 1: Close revenue account to 3300 (Årets resultat)
    entries.push({
      date: d(PREV_YEAR, 12, 31),
      description: `Årsafslut ${PREV_YEAR} – lukning af omsætningskonto`,
      reference: `AARSAFSLUT-OMS-${PREV_YEAR}`,
      status: 'POSTED',
      lines: [
        { accountNumber: '4100', debit: prevYearRevenue, credit: 0, vatCode: 'S25', description: 'Salg af tjenesteydelser lukkes' },
        { accountNumber: '3300', debit: 0, credit: prevYearRevenue, vatCode: 'NONE', description: 'Omsætning overført til årsresultat' },
      ],
    })

    // Entry 2: Close expense accounts + transfer net income to retained earnings
    entries.push({
      date: d(PREV_YEAR, 12, 31),
      description: `Årsafslut ${PREV_YEAR} – lukning af omkostningskonti og resultatoverførsel`,
      reference: `AARSAFSLUT-${PREV_YEAR}`,
      status: 'POSTED',
      lines: [
        { accountNumber: '3300', debit: prevYearRevenue, credit: 0, vatCode: 'NONE', description: 'Omsætning fra årsresultat' },
        { accountNumber: '7000', debit: 0, credit: SALARY_GROSS * 12, vatCode: 'NONE', description: 'Lønninger lukkes' },
        { accountNumber: '7100', debit: 0, credit: SALARY_EMPLOYER * 12, vatCode: 'NONE', description: 'Arbejdsgiverbidrag lukkes' },
        { accountNumber: '7200', debit: 0, credit: SALARY_PENSION * 12, vatCode: 'NONE', description: 'Pensionsbidrag lukkes' },
        { accountNumber: '8000', debit: 0, credit: RENT_NET * 12, vatCode: 'NONE', description: 'Husleje lukkes' },
        { accountNumber: '8400', debit: 0, credit: INSURANCE_Q * 4, vatCode: 'NONE', description: 'Forsikring lukkes' },
        { accountNumber: '8600', debit: 0, credit: TELECOM_NET * 12, vatCode: 'NONE', description: 'Telefon og internet lukkes' },
        { accountNumber: '8900', debit: 0, credit: DEPRECIATION_Q * 4, vatCode: 'NONE', description: 'Afskrivning lukkes' },
        { accountNumber: '3400', debit: 0, credit: prevYearNetIncome, vatCode: 'NONE', description: 'Overført til overskud (egenkapital)' },
      ],
    })
  }

  // Sort all entries chronologically
  entries.sort((a, b) => a.date.getTime() - b.date.getTime())

  return entries
}

/** Helper: sum all debit amounts for a given account and year across existing entries */
function calcTotalAccountDebit(year: number, accountNumber: string): number {
  let total = 0
  // Salary: 12 months
  if (accountNumber === '7000') total += SALARY_GROSS * 12
  if (accountNumber === '7100') total += SALARY_EMPLOYER * 12
  if (accountNumber === '7200') total += SALARY_PENSION * 12
  // Rent: 12 months
  if (accountNumber === '8000') total += RENT_NET * 12
  // Insurance: 4 quarters
  if (accountNumber === '8400') total += INSURANCE_Q * 4
  // Telecom: 12 months
  if (accountNumber === '8600') total += TELECOM_NET * 12
  // Depreciation: 4 quarters
  if (accountNumber === '8900') total += DEPRECIATION_Q * 4
  return r(total)
}

/** Helper: sum revenue credits for a given year */
function calcTotalAccountCredit(year: number, _accountNumber: string): number {
  let total = 0
  // Include carried-forward revenue from opening balance (only for PREV_YEAR)
  if (year === PREV_YEAR) {
    const _carriedVat = vat25(r(CARRIED_RECEIVABLES / 1.25))
    total += r(CARRIED_RECEIVABLES - _carriedVat)
  }
  for (let m = 1; m <= 12; m++) {
    const items = REVENUE_MAP.get(`${year}-${m}`)
    if (!items) continue
    for (let i = 0; i < items.length; i++) {
      // Skip CANCELLED
      if (year === PREV_YEAR && m === 6 && i === 1) continue
      total += items[i].net
    }
  }
  return r(total)
}

// ─── Bank Statement Seed Types ───────────────────────────────────

interface StatementLineSeed {
  date: Date
  description: string
  reference: string | null
  amount: number
  balance: number
  reconciliationStatus: ReconciliationStatus
}

interface BankStatementSeed {
  startDate: Date
  endDate: Date
  openingBalance: number
  closingBalance: number
  lines: StatementLineSeed[]
}

/**
 * Build 4 quarterly bank statements per year = up to 8 total.
 *
 * Each statement's lines mirror the JEs affecting bank (1100):
 * - Salary out (LØN)
 * - Rent out (LEJE)
 * - Telecom out (TEL)
 * - 2x Sales in (BET-SALG)
 * - Insurance out (FOR) on quarter start
 * - VAT settlement out (MOMS) on quarter end
 *
 * Balance is tracked cumulatively. An adjustment line ensures
 * the closing balance matches the target trajectory.
 */
function buildBankStatements(): BankStatementSeed[] {
  const statements: BankStatementSeed[] = []

  // Target quarterly closing balances (computed from cash flow analysis)
  // Prev year: start 500K, grow ~77.75K/quarter → end ~811K
  // Cur year: start ~811K, grow ~77.75K/quarter → end ~1,122K
  const targetGrowth = 77750

  for (const year of [PREV_YEAR, CURRENT_YEAR]) {
    const isCurYear = year === CURRENT_YEAR
    const maxMonth = isCurYear ? CURRENT_MONTH : 12

    for (let q = 0; q < 4; q++) {
      const qStart = q * 3 + 1
      const qEnd = Math.min(q * 3 + 3, maxMonth)

      if (qStart > maxMonth) break
      // Only create statement for complete quarters or the current partial quarter
      const isPartialQuarter = qEnd < q * 3 + 3

      const startDate = d(year, qStart, 1)
      const endDate = d(year, qEnd, lastDayOfMonth(year, qEnd))

      // Opening balance: 500K for prev-year Q1, then previous quarter's close
      let openBal: number
      if (year === PREV_YEAR && q === 0) {
        openBal = OPENING_BALANCE
      } else if (year === PREV_YEAR) {
        openBal = OPENING_BALANCE + targetGrowth * q
      } else if (q === 0) {
        openBal = OPENING_BALANCE + targetGrowth * 4
      } else {
        openBal = OPENING_BALANCE + targetGrowth * 4 + targetGrowth * q
      }
      openBal = Math.round(openBal)

      // Target closing balance
      let closeTarget: number
      if (isPartialQuarter) {
        // Partial quarter: grow proportionally
        const monthsInQ = qEnd - qStart + 1
        closeTarget = openBal + Math.round(targetGrowth * monthsInQ / 3)
      } else {
        closeTarget = openBal + Math.round(targetGrowth)
      }
      closeTarget = Math.round(closeTarget)

      const lines: StatementLineSeed[] = []
      let balance = openBal

      for (let m = qStart; m <= qEnd; m++) {
        const mm = String(m).padStart(2, '0')
        const quarter = Math.ceil(m / 3)
        const items = REVENUE_MAP.get(`${year}-${m}`)
        if (!items) continue

        // Rent out (1st)
        const rentAmt = -gross25(RENT_NET)
        balance = Math.round(balance + rentAmt)
        lines.push({
          date: d(year, m, 1),
          description: `Husleje – Vesterbrogade 42`,
          reference: `LEJE-${year}-${mm}`,
          amount: rentAmt,
          balance,
          reconciliationStatus: 'MATCHED',
        })

        // Prior-period VAT settlement (prev year Jan only)
        if (year === PREV_YEAR && m === 1 && q === 0) {
          const _cVat = vat25(r(CARRIED_RECEIVABLES / 1.25))
          balance = Math.round(balance - _cVat)
          lines.push({
            date: d(year, 1, 2),
            description: 'Skattestyrelsen – Moms foregående periode',
            reference: 'MOMS-REST',
            amount: -_cVat,
            balance,
            reconciliationStatus: 'MATCHED',
          })
        }

        // Carried receivables payment (prev year Jan only)
        if (year === PREV_YEAR && m === 1 && q === 0) {
          balance = Math.round(balance + CARRIED_RECEIVABLES)
          lines.push({
            date: d(year, 1, 3),
            description: 'Kundebetaling – tilgodehavende foregående periode',
            reference: 'BET-REST-ÅBNING',
            amount: CARRIED_RECEIVABLES,
            balance,
            reconciliationStatus: 'MATCHED',
          })
        }

        // Telecom out (5th)
        const telAmt = -gross25(TELECOM_NET)
        balance = Math.round(balance + telAmt)
        lines.push({
          date: d(year, m, 5),
          description: 'Telefon og internet',
          reference: `TEL-${year}-${mm}`,
          amount: telAmt,
          balance,
          reconciliationStatus: 'MATCHED',
        })

        // 2x Sales in (payment of previous month's invoices)
        for (let i = 0; i < 2; i++) {
          // Revenue payments: month m receives payments for month m-1's invoices
          const prevMonth = m - 1
          const prevYear = prevMonth === 0 ? year - 1 : year
          const prevM = prevMonth === 0 ? 12 : prevMonth
          const prevItems = REVENUE_MAP.get(`${prevYear}-${prevM}`)
          if (!prevItems) continue

          // Skip CANCELLED
          if (prevYear === PREV_YEAR && prevM === 6 && i === 1) continue
          // For current year, only create payment lines for months that have passed
          if (prevYear === CURRENT_YEAR && prevM > CURRENT_MONTH - 1) continue

          const item = prevItems[i]
          const refNum = `BET-SALG-${prevYear}-${String(prevM).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`
          const customer = CONTACT_DATA[item.customerIdx]
          const shortName = customer.name.split(' ')[0]

          balance = Math.round(balance + item.gross)
          lines.push({
            date: d(year, m, 5 + i * 10),
            description: `${shortName} – projektbetaling`,
            reference: refNum,
            amount: item.gross,
            balance,
            reconciliationStatus: 'MATCHED',
          })
        }

        // Insurance out (quarter start)
        if (m === 1 || m === 4 || m === 7 || m === 10) {
          balance = Math.round(balance - INSURANCE_Q)
          lines.push({
            date: d(year, m, 10),
            description: 'Nordisk Forsikring A/S – erhvervsforsikring',
            reference: `FOR-${year}-Q${quarter}`,
            amount: -INSURANCE_Q,
            balance,
            reconciliationStatus: 'MATCHED',
          })
        }

        // Salary out (25th)
        balance = Math.round(balance - SALARY_TOTAL)
        lines.push({
          date: d(year, m, 25),
          description: `Lønafregning ${MONTH_NAMES[m - 1]}`,
          reference: `LØN-${year}-${mm}`,
          amount: -SALARY_TOTAL,
          balance,
          reconciliationStatus: 'MATCHED',
        })

        // VAT settlement out (quarter end)
        if (m % 3 === 0) {
          const outputVat = calcQuarterlyOutputVat(year, quarter)
          const inputVat = calcQuarterlyInputVat(year, quarter)
          const netVat = r(outputVat - inputVat)

          balance = Math.round(balance - netVat)
          lines.push({
            date: d(year, m, lastDayOfMonth(year, m)),
            description: `Skattestyrelsen – Moms Q${quarter}`,
            reference: `MOMS-${year}-Q${quarter}`,
            amount: -netVat,
            balance,
            reconciliationStatus: 'MATCHED',
          })
        }
      }

      // Adjustment line to hit target closing balance
      const diff = closeTarget - Math.round(balance)
      if (Math.abs(diff) > 0) {
        lines.push({
          date: endDate,
          description: diff > 0 ? 'Renteindtægt – bankindestående' : 'Diverse bankomkostninger',
          reference: null,
          amount: diff,
          balance: closeTarget,
          reconciliationStatus: 'AI_SUGGESTED',
        })
      }

      statements.push({
        startDate,
        endDate,
        openingBalance: openBal,
        closingBalance: closeTarget,
        lines,
      })
    }
  }

  return statements
}

// ─── Budget Data ──────────────────────────────────────────────────

interface BudgetAccountEntry {
  accountNumber: string
  monthlyAmounts: number[] // Jan–Dec
}

function buildBudgets(): { year: number; entries: BudgetAccountEntry[]; name: string }[] {
  const baseRevenue = 160000 // 2 × ~80K avg per month

  return [PREV_YEAR, CURRENT_YEAR].map((year) => ({
    year,
    name: `Budget ${year} – Nordisk Erhverv ApS`,
    entries: [
      {
        accountNumber: '4100',
        monthlyAmounts: Array.from({ length: 12 }, (_, i) =>
          Math.round(baseRevenue * (0.85 + seededRandom(year * 10 + i) * 0.3) / 100) * 100
        ),
      },
      { accountNumber: '7000', monthlyAmounts: Array(12).fill(SALARY_GROSS) },
      { accountNumber: '7100', monthlyAmounts: Array(12).fill(SALARY_EMPLOYER) },
      { accountNumber: '7200', monthlyAmounts: Array(12).fill(SALARY_PENSION) },
      { accountNumber: '8000', monthlyAmounts: Array(12).fill(RENT_NET) },
      {
        accountNumber: '8400',
        monthlyAmounts: [INSURANCE_Q, 0, 0, INSURANCE_Q, 0, 0, INSURANCE_Q, 0, 0, INSURANCE_Q, 0, 0],
      },
      { accountNumber: '8600', monthlyAmounts: Array(12).fill(TELECOM_NET) },
      { accountNumber: '8700', monthlyAmounts: Array(12).fill(5000) },
      {
        accountNumber: '8800',
        monthlyAmounts: Array.from({ length: 12 }, () =>
          Math.round((3000 + seededRandom(year * 77) * 5000) / 100) * 100
        ),
      },
      {
        accountNumber: '8900',
        monthlyAmounts: [0, 0, DEPRECIATION_Q, 0, 0, DEPRECIATION_Q, 0, 0, DEPRECIATION_Q, 0, 0, DEPRECIATION_Q],
      },
      { accountNumber: '9000', monthlyAmounts: Array.from({ length: 12 }, (_, i) => i === 0 || i === 6 ? 2000 : 0) },
    ],
  }))
}

// ─── Main Seed Function ──────────────────────────────────────────

export async function seedDemoCompany(demoCompanyId: string, systemUserId: string): Promise<void> {
  // ─── No idempotency check — caller handles cleanup ─────
  console.log('[seed-demo-company] Seeding demo data for company', demoCompanyId)

  // ─── 0. Ensure company address is complete (for SAF-T export) ──
  // Older demo companies may have been created without city/postalCode.
  await db.company.update({
    where: { id: demoCompanyId },
    data: {
      address: 'Vesterbrogade 42, 3. sal',
      postalCode: '1620',
      city: 'København V',
      bankName: 'Nordea',
      bankAccount: '1234 567890',
      bankRegistration: '2190',
      bankIban: 'DK9520001234567890',
    },
  })

  // ─── 1. Chart of Accounts ──────────────────────────────────────
  const accountsCreated = await seedChartOfAccounts(systemUserId, demoCompanyId)
  console.log(`[seed-demo-company] Created ${accountsCreated} accounts`)

  // Build account number → ID map
  const accounts = await db.account.findMany({ where: { companyId: demoCompanyId } })
  const accountMap = new Map<string, string>()
  for (const a of accounts) {
    accountMap.set(a.number, a.id)
  }
  const ac = (number: string): string => {
    const id = accountMap.get(number)
    if (!id) throw new Error(`Account ${number} not found in demo company`)
    return id
  }

  // ─── 2. Contacts ──────────────────────────────────────────────
  console.log('[seed-demo-company] Creating contacts...')
  const contactIds: string[] = []
  for (const c of CONTACT_DATA) {
    const contact = await db.contact.create({
      data: {
        name: c.name,
        cvrNumber: c.cvrNumber,
        email: c.email,
        phone: c.phone,
        address: c.address,
        city: c.city,
        postalCode: c.postalCode,
        country: 'Danmark',
        type: c.type,
        notes: c.notes,
        isActive: true,
        userId: systemUserId,
        companyId: demoCompanyId,
      },
    })
    contactIds.push(contact.id)
  }
  console.log(`[seed-demo-company] Created ${contactIds.length} contacts`)

  // ─── 2b. EU and non-EU contacts for SAF-T coverage ────────────
  console.log('[seed-demo-company] Creating EU/non-EU contacts...')
  const euContacts = [
    // EU customer (Germany)
    {
      name: 'Berlin Digital GmbH',
      cvrNumber: 'DE123456789',
      email: 'info@berlin-digital.de',
      phone: '+49 30 1234 5678',
      address: 'Friedrichstraße 100',
      city: 'Berlin',
      postalCode: '10117',
      country: 'Tyskland',
      type: 'CUSTOMER' as const,
      notes: 'EU-kunde (Tyskland) — varesalg med omvendt betalingspligt (IGS)',
    },
    // EU supplier (Sweden)
    {
      name: 'Stockholm Cloud Services AB',
      cvrNumber: 'SE556677889901',
      email: 'order@stockholmcloud.se',
      phone: '+46 8 123 45 67',
      address: 'Sveavägen 45',
      city: 'Stockholm',
      postalCode: '11134',
      country: 'Sverige',
      type: 'SUPPLIER' as const,
      notes: 'EU-leverandør (Sverige) — køb med omvendt betalingspligt',
    },
    // Non-EU supplier (USA)
    {
      name: 'Global Tech Solutions Inc.',
      cvrNumber: 'US12-3456789',
      email: 'sales@globaltechsolutions.com',
      phone: '+1 415 555 0199',
      address: '500 Market Street, Suite 200',
      city: 'San Francisco',
      postalCode: '94105',
      country: 'USA',
      type: 'SUPPLIER' as const,
      notes: 'Non-EU leverandør (USA) — import med importmoms',
    },
    // Danish customer for 12% VAT (newspaper/admission services)
    {
      name: 'Aarhus Mediehus ApS',
      cvrNumber: '34567890',
      email: 'redaktion@aarhusmediehus.dk',
      phone: '+45 86 55 44 33',
      address: 'Mediehuset 12',
      city: 'Aarhus C',
      postalCode: '8000',
      country: 'Danmark',
      type: 'CUSTOMER' as const,
      notes: 'Kunde for nedsat moms (12%) — annoncering og avisannoncer',
    },
  ]

  for (const c of euContacts) {
    const contact = await db.contact.create({
      data: {
        name: c.name,
        cvrNumber: c.cvrNumber,
        email: c.email,
        phone: c.phone,
        address: c.address,
        city: c.city,
        postalCode: c.postalCode,
        country: c.country,
        type: c.type,
        notes: c.notes,
        isActive: true,
        userId: systemUserId,
        companyId: demoCompanyId,
      },
    })
    contactIds.push(contact.id)
  }
  console.log(`[seed-demo-company] Created ${euContacts.length} EU/non-EU contacts (total: ${contactIds.length})`)

  // ─── 3. Invoices ──────────────────────────────────────────────
  console.log('[seed-demo-company] Creating invoices...')
  const invoiceSeeds = buildInvoices()
  const invoiceIds: string[] = []
  for (const inv of invoiceSeeds) {
    const subtotal = inv.lineItems.reduce((sum, li) => sum + r(Number(li.quantity) * Number(li.unitPrice)), 0)
    const vatTotal = inv.lineItems.reduce((sum, li) => sum + r(Number(li.quantity) * Number(li.unitPrice) * Number(li.vatPercent) / 100), 0)
    const total = r(subtotal + vatTotal)

    const contact = CONTACT_DATA[inv.contactIndex]

    const invoice = await db.invoice.create({
      data: {
        invoiceNumber: inv.invoiceNumber,
        customerName: contact.name,
        customerAddress: `${contact.address}, ${contact.postalCode} ${contact.city}`,
        customerEmail: contact.email,
        customerPhone: contact.phone,
        customerCvr: contact.cvrNumber,
        issueDate: inv.issueDate,
        dueDate: inv.dueDate,
        lineItems: inv.lineItems,
        subtotal,
        vatTotal,
        total,
        currency: 'DKK',
        status: inv.status,
        cancelled: inv.cancelled ?? false,
        cancelReason: inv.cancelReason ?? null,
        contactId: contactIds[inv.contactIndex],
        userId: systemUserId,
        companyId: demoCompanyId,
      },
    })
    invoiceIds.push(invoice.id)
  }
  console.log(`[seed-demo-company] Created ${invoiceIds.length} invoices`)

  // ─── 4. Transactions ──────────────────────────────────────────
  // Create transactions INDIVIDUALLY to get their IDs for TX- references on JEs.
  // PURCHASE transactions store NET amounts (matching live API convention).
  // SALE transactions are NOT stored in the DB — sales come from Invoice records,
  // and the client creates virtual transactions (inv- prefix) for display.
  console.log('[seed-demo-company] Creating transactions...')
  const transactionSeeds = buildTransactions()
  const txIdMap = new Map<string, string>()  // key → transaction.id

  for (const t of transactionSeeds) {
    const tx = await db.transaction.create({
      data: {
        date: t.date,
        type: t.type,
        amount: Math.abs(t.amount),
        currency: 'DKK',
        description: t.description,
        supplierInvoiceNumber: t.supplierInvoiceNumber || null,
        vatPercent: t.vatPercent,
        userId: systemUserId,
        companyId: demoCompanyId,
        // invoiceId is NOT set for PURCHASE/SALARY/BANK transactions
        // (sales come from Invoice records, not DB transactions)
        invoiceId: null,
      },
    })
    txIdMap.set(t.key, tx.id)

    // ── cuid id8 collision guard ──────────────────────────────────
    // Prisma cuids begin with 'c' + the base36 timestamp — two rows
    // created in the SAME millisecond share their first 8 characters.
    // The app pairs transactions ↔ journal entries via `TX-<id8>`
    // references, so a collision corrupts everything downstream: the
    // journal's cancellation pairing, the unified purchase list, and
    // the purchase previews. (Observed on the VPS: the rent, telecom
    // and office-supplies transactions for August were created within
    // one millisecond and ALL got references starting `TX-cmxexk5w…`,
    // so the modpostering paired with the HUSLEJE entry instead of the
    // office purchase.) A 2ms pause guarantees the cuid timestamp
    // advances, so every id8 is unique.
    await new Promise((res) => setTimeout(res, 2))
  }
  console.log(`[seed-demo-company] Created ${txIdMap.size} transactions`)

  // ─── 4b. Build invoice number map for JE references ─────────
  // Maps revenueKey (e.g. "2024-1-0") → invoiceNumber (e.g. "NE-2024-0001")
  // This is used by buildJournalEntries() to set invoice-number references
  // on revenue JEs so that enrichInvoicesWithVAT() can find them.
  const invoiceNumberMap = new Map<string, string>()
  let _invSeqIdx = 0
  for (const year of [PREV_YEAR, CURRENT_YEAR]) {
    const maxMonth = year === CURRENT_YEAR ? CURRENT_MONTH : 12
    for (let m = 1; m <= maxMonth; m++) {
      for (let i = 0; i < 2; i++) {
        const invSeed = invoiceSeeds[_invSeqIdx]
        if (invSeed) {
          invoiceNumberMap.set(`${year}-${m}-${i}`, invSeed.invoiceNumber)
        }
        _invSeqIdx++
      }
    }
  }

  // ─── 5. Journal Entries ───────────────────────────────────────
  console.log('[seed-demo-company] Creating journal entries...')
  const jeSeeds = buildJournalEntries(txIdMap, invoiceNumberMap)

  // Validate ALL entries balance before creating
  for (let i = 0; i < jeSeeds.length; i++) {
    const je = jeSeeds[i]
    const totalDebit = je.lines.reduce((s, l) => s + l.debit, 0)
    const totalCredit = je.lines.reduce((s, l) => s + l.credit, 0)
    if (Math.abs(totalDebit - totalCredit) > 0.01) {
      throw new Error(
        `Journal entry #${i + 1} "${je.description}" is NOT balanced: debit=${totalDebit}, credit=${totalCredit}, diff=${r(totalDebit - totalCredit)}`
      )
    }
  }

  let jeCount = 0
  for (const je of jeSeeds) {
    const created = await db.$transaction(async (tx) => {
      const entry = await tx.journalEntry.create({
        data: {
          date: je.date,
          description: je.description,
          reference: je.reference ?? null,
          status: je.status,
          cancelled: je.cancelled ?? false,
          cancelReason: je.cancelled ? (je.cancelReason ?? 'SYSTEM:REVERSAL_REQUEST') : null,
          userId: systemUserId,
          companyId: demoCompanyId,
          lines: {
            create: je.lines.map((l) => ({
              companyId: demoCompanyId,
              accountId: ac(l.accountNumber),
              debit: l.debit,
              credit: l.credit,
              vatCode: l.vatCode ?? null,
              description: l.description ?? null,
            })),
          },
        },
      })

      // Assign voucher number for POSTED demo entries
      await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, je.status)

      return entry
    })

    // Create audit log for POSTED entries with voucherNumber in changes
    // so the audit log detail dialog shows the bilagsnr./transaktionsnr. field (R3 fix)
    if (je.status === 'POSTED') {
      // Re-fetch to get the assigned voucherNumber
      const postedEntry = await db.journalEntry.findUnique({
        where: { id: created.id },
        select: { voucherNumber: true },
      })
      if (postedEntry?.voucherNumber) {
        await auditCreate(
          systemUserId,
          'JournalEntry',
          created.id,
          {
            date: je.date,
            description: je.description,
            reference: je.reference ?? null,
            voucherNumber: postedEntry.voucherNumber,
            status: je.status,
            lineCount: je.lines.length,
          },
          { source: 'demo_seed' },
          demoCompanyId
        )
      }
    }
    jeCount++
  }
  console.log(`[seed-demo-company] Created ${jeCount} journal entries`)

  // ─── 5b. EU and special VAT transactions for SAF-T coverage ────
  console.log('[seed-demo-company] Creating EU and special VAT transactions...')

  // EU sale (SEU) — sale to German customer, 0% VAT, account 4200
  const euSaleNet = 35000
  const euSaleJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 3, 15),
        description: 'EU-salg til Berlin Digital GmbH (IGS, 0% moms)',
        reference: 'EU-SALG-001',
        status: 'POSTED',
        cancelled: false,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('1200'), debit: euSaleNet, credit: 0, vatCode: 'SEU', description: 'Tilgodehavende — Berlin Digital GmbH' },
            { companyId: demoCompanyId, accountId: ac('4200'), debit: 0, credit: euSaleNet, vatCode: 'SEU', description: 'EU-salg af varer (IGS)' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  jeCount++

  // EU purchase (KEU) — purchase from Swedish supplier, reverse charge
  const euPurchaseNet = 28000
  const euPurchaseVat = 7000 // 25% of 28000
  const euPurchaseJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 4, 10),
        description: 'EU-køb fra Stockholm Cloud Services AB (omvendt betalingspligt)',
        reference: 'EU-KØB-001',
        status: 'POSTED',
        cancelled: false,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('6100'), debit: euPurchaseNet, credit: 0, vatCode: 'KEU', description: 'EU-køb — cloud services' },
            { companyId: demoCompanyId, accountId: ac('5410'), debit: euPurchaseVat, credit: 0, vatCode: 'KEU', description: 'Indgående moms (EU-køb)' },
            { companyId: demoCompanyId, accountId: ac('2000'), debit: 0, credit: euPurchaseNet, vatCode: null, description: 'Leverandørgæld — Stockholm Cloud' },
            { companyId: demoCompanyId, accountId: ac('4510'), debit: 0, credit: euPurchaseVat, vatCode: 'KEU', description: 'Udgående moms (omvendt betalingspligt)' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  jeCount++

  // Non-EU import (KUF) — import from US supplier, import VAT
  const importNet = 45000
  const importVat = 11250 // 25% of 45000
  const importJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 5, 20),
        description: 'Import fra Global Tech Solutions Inc. (importmoms)',
        reference: 'IMPORT-001',
        status: 'POSTED',
        cancelled: false,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('6100'), debit: importNet, credit: 0, vatCode: 'KUF', description: 'Import — IT-udstyr' },
            { companyId: demoCompanyId, accountId: ac('5410'), debit: importVat, credit: 0, vatCode: 'KUF', description: 'Indgående moms (import)' },
            { companyId: demoCompanyId, accountId: ac('2000'), debit: 0, credit: importNet, vatCode: null, description: 'Leverandørgæld — Global Tech Solutions' },
            { companyId: demoCompanyId, accountId: ac('4510'), debit: 0, credit: importVat, vatCode: 'KUF', description: 'Udgående moms (import)' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  jeCount++

  // 12% VAT sale (S12) — newspaper advertising to Aarhus Mediehus
  const s12Net = 18000
  const s12Vat = 2160 // 12% of 18000
  const s12JE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 6, 12),
        description: 'Annoncering i Aarhus Mediehus (12% moms)',
        reference: 'S12-SALG-001',
        status: 'POSTED',
        cancelled: false,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('1200'), debit: s12Net + s12Vat, credit: 0, vatCode: 'S12', description: 'Tilgodehavende — Aarhus Mediehus' },
            { companyId: demoCompanyId, accountId: ac('4000'), debit: 0, credit: s12Net, vatCode: 'S12', description: 'Salg af annoncering (12% moms)' },
            { companyId: demoCompanyId, accountId: ac('4520'), debit: 0, credit: s12Vat, vatCode: 'S12', description: 'Udgående moms 12%' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  jeCount++

  // Zero-rated sale (S0) — export to non-EU customer
  const s0Net = 22000
  const s0JE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 7, 8),
        description: 'Eksport til Global Tech Solutions Inc. (0% moms)',
        reference: 'EKSPORT-001',
        status: 'POSTED',
        cancelled: false,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('1200'), debit: s0Net, credit: 0, vatCode: 'S0', description: 'Tilgodehavende — Global Tech Solutions' },
            { companyId: demoCompanyId, accountId: ac('4300'), debit: 0, credit: s0Net, vatCode: 'S0', description: 'Salg af varer udenfor EU (eksport)' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  jeCount++

  // Credit note — reversal of a previous sale
  const cnNet = 15000
  const cnVat = 3750 // 25% of 15000
  const creditNoteJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 8, 5),
        description: 'Kreditnota — returneret vare til DataDrift ApS',
        reference: 'KREDITNOTA-001',
        status: 'POSTED',
        cancelled: false,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('4000'), debit: cnNet, credit: 0, vatCode: 'S25', description: 'Kreditnota — salg returneret' },
            { companyId: demoCompanyId, accountId: ac('4510'), debit: cnVat, credit: 0, vatCode: 'S25', description: 'Udgående moms tilbageført' },
            { companyId: demoCompanyId, accountId: ac('1200'), debit: 0, credit: cnNet + cnVat, vatCode: 'S25', description: 'Tilgodehavende reduceret — DataDrift ApS' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  jeCount++

  console.log(`[seed-demo-company] Created 7 EU/special VAT journal entries (total: ${jeCount})`)

  // ── Create audit logs for the 7 EU/special VAT journal entries ──
  // (R3 fix — audit log detail dialog needs voucherNumber in changes to
  // display the bilagsnr./transaktionsnr. field)
  const specialJEIds = [
    { id: euSaleJE.id, date: d(CURRENT_YEAR, 3, 15), description: 'EU-salg til Berlin Digital GmbH (IGS, 0% moms)', reference: 'EU-SALG-001', lineCount: 2 },
    { id: euPurchaseJE.id, date: d(CURRENT_YEAR, 4, 10), description: 'EU-køb fra Stockholm Cloud Services AB (omvendt betalingspligt)', reference: 'EU-KØB-001', lineCount: 4 },
    { id: importJE.id, date: d(CURRENT_YEAR, 5, 20), description: 'Import fra Global Tech Solutions Inc. (importmoms)', reference: 'IMPORT-001', lineCount: 4 },
    { id: s12JE.id, date: d(CURRENT_YEAR, 6, 12), description: 'Annoncering i Aarhus Mediehus (12% moms)', reference: 'S12-SALG-001', lineCount: 3 },
    { id: s0JE.id, date: d(CURRENT_YEAR, 7, 8), description: 'Eksport til Global Tech Solutions Inc. (0% moms)', reference: 'EKSPORT-001', lineCount: 2 },
    { id: creditNoteJE.id, date: d(CURRENT_YEAR, 8, 5), description: 'Kreditnota — returneret vare til DataDrift ApS', reference: 'KREDITNOTA-001', lineCount: 3 },
  ]
  for (const special of specialJEIds) {
    const posted = await db.journalEntry.findUnique({
      where: { id: special.id },
      select: { voucherNumber: true },
    })
    if (posted?.voucherNumber) {
      await auditCreate(
        systemUserId,
        'JournalEntry',
        special.id,
        {
          date: special.date,
          description: special.description,
          reference: special.reference,
          voucherNumber: posted.voucherNumber,
          status: 'POSTED',
          lineCount: special.lineCount,
        },
        { source: 'demo_seed' },
        demoCompanyId
      )
    }
  }

  // ─── 5c. Variation: fremmedvaluta, blandede satser, kreditnota, ekstra kontakter ──
  //
  // Disse poster udfylder de sidste datamæssige huller så demoen kan præsentere
  // alle platformens funktioner med realistisk variation:
  //   • Fremmedvaluta (USD + EUR) — demonstrerer valuta-banner i journalen
  //   • Blandet momssats på én faktura (S25 + S12) — demonstrerer per-linje badges
  //   • Kreditnota-faktura (documentType=CREDIT_NOTE) — synlig i salgslisten
  //   • Hardware-indkøb (TechSupply Danmark — hidtil ubrugt kontakt)
  //   • Sikkerhedstjeneste (Dansk IT Sikkerhed — hidtil ubrugt kontakt)
  console.log('[seed-demo-company] Creating variation entries (foreign currency, mixed VAT, credit note)...')

  // Hjælper: opret en fremmedvaluta-købstransaktion + JE i én transaktion.
  // Transaction.amount = oprindelig valuta; amountDKK = DKK-konverteret.
  // JournalEntry.currency + exchangeRate bærer valutaen; linjerne er i DKK.
  const variationJEIds: Array<{ id: string; date: Date; description: string; reference: string; lineCount: number }> = []

  // ── 1. USD-køb: Software licenser fra Global Tech Solutions Inc. ──
  // $3.500 USD × 6.85 = 23.975 DKK. Reverse charge (KUF — import fra 3. land).
  const usdNet = 3500
  const usdRate = 6.85
  const usdNetDKK = r(usdNet * usdRate) // 23.975
  const usdVatDKK = vat25(usdNetDKK)   // 5.993,75 → 5.994
  const usdGrossDKK = r(usdNetDKK + usdVatDKK)

  const usdTx = await db.transaction.create({
    data: {
      date: d(CURRENT_YEAR, 5, 22),
      type: 'PURCHASE',
      amount: usdNet,                    // USD
      currency: 'USD',
      exchangeRate: usdRate,
      amountDKK: usdNetDKK,              // DKK
      description: 'Software licenser (GitHub Enterprise) – Global Tech Solutions Inc.',
      supplierInvoiceNumber: 'GTS-US-04417',
      vatPercent: 0,                     // 0% (reverse charge)
      userId: systemUserId,
      companyId: demoCompanyId,
      invoiceId: null,
    },
  })
  await new Promise((res) => setTimeout(res, 2)) // cuid-kollisionsguard

  const usdJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 5, 22),
        description: 'Software licenser (GitHub Enterprise) – Global Tech Solutions Inc.',
        reference: `TX-${usdTx.id.slice(0, 8)}`,
        status: 'POSTED',
        currency: 'USD',
        exchangeRate: usdRate,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('8600'), debit: usdNetDKK, credit: 0, vatCode: 'KUF', description: 'Software licenser ekskl. moms (USD 3.500 × 6.85)' },
            { companyId: demoCompanyId, accountId: ac('5410'), debit: usdVatDKK, credit: 0, vatCode: 'KUF', description: 'Indgående moms (import)' },
            { companyId: demoCompanyId, accountId: ac('2000'), debit: 0, credit: usdNetDKK, vatCode: null, description: 'Leverandørgæld — Global Tech Solutions' },
            { companyId: demoCompanyId, accountId: ac('4510'), debit: 0, credit: usdVatDKK, vatCode: 'KUF', description: 'Udgående moms (omvendt betalingspligt)' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  variationJEIds.push({ id: usdJE.id, date: d(CURRENT_YEAR, 5, 22), description: 'Software licenser (GitHub Enterprise) – Global Tech Solutions Inc.', reference: `TX-${usdTx.id.slice(0, 8)}`, lineCount: 4 })

  // ── 2. EUR-køb: Cloud hosting fra Stockholm Cloud Services AB ──
  // €2.000 EUR × 7.45 = 14.900 DKK. Reverse charge (K26 — ydelseskøb fra EU).
  const eurNet = 2000
  const eurRate = 7.45
  const eurNetDKK = r(eurNet * eurRate) // 14.900
  const eurVatDKK = vat25(eurNetDKK)    // 3.725
  const eurGrossDKK = r(eurNetDKK + eurVatDKK)

  const eurTx = await db.transaction.create({
    data: {
      date: d(CURRENT_YEAR, 4, 18),
      type: 'PURCHASE',
      amount: eurNet,                    // EUR
      currency: 'EUR',
      exchangeRate: eurRate,
      amountDKK: eurNetDKK,              // DKK
      description: 'Cloud hosting (AWS Europa) – Stockholm Cloud Services AB',
      supplierInvoiceNumber: 'SCS-EU-2024-0388',
      vatPercent: 0,                     // 0% (reverse charge)
      userId: systemUserId,
      companyId: demoCompanyId,
      invoiceId: null,
    },
  })
  await new Promise((res) => setTimeout(res, 2))

  const eurJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 4, 18),
        description: 'Cloud hosting (AWS Europa) – Stockholm Cloud Services AB',
        reference: `TX-${eurTx.id.slice(0, 8)}`,
        status: 'POSTED',
        currency: 'EUR',
        exchangeRate: eurRate,
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('8600'), debit: eurNetDKK, credit: 0, vatCode: 'K26', description: 'Cloud hosting ekskl. moms (EUR 2.000 × 7.45)' },
            { companyId: demoCompanyId, accountId: ac('5410'), debit: eurVatDKK, credit: 0, vatCode: 'K26', description: 'Indgående moms (ydelseskøb EU)' },
            { companyId: demoCompanyId, accountId: ac('2000'), debit: 0, credit: eurNetDKK, vatCode: null, description: 'Leverandørgæld — Stockholm Cloud' },
            { companyId: demoCompanyId, accountId: ac('4510'), debit: 0, credit: eurVatDKK, vatCode: 'K26', description: 'Udgående moms (omvendt betalingspligt)' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  variationJEIds.push({ id: eurJE.id, date: d(CURRENT_YEAR, 4, 18), description: 'Cloud hosting (AWS Europa) – Stockholm Cloud Services AB', reference: `TX-${eurTx.id.slice(0, 8)}`, lineCount: 4 })

  // ── 3. Blandet momssats-faktura: Konsulentydelse (S25) + Annoncering (S12) ──
  // Kunde: Copenhagen Digital Hub. To linjer med forskellige satser på én faktura
  // — demonstrerer per-linje badge-visning i journalen.
  const mixedNet25 = 30000
  const mixedVat25 = vat25(mixedNet25)  // 7.500
  const mixedNet12 = 8000
  const mixedVat12 = r(mixedNet12 * 0.12) // 960
  const mixedTotal = r(mixedNet25 + mixedVat25 + mixedNet12 + mixedVat12) // 46.460
  const mixedInvNumber = `NE-${CURRENT_YEAR}-${String(invoiceSeeds.length + 1).padStart(4, '0')}`
  const mixedContact = CONTACT_DATA[1] // Copenhagen Digital Hub

  await db.invoice.create({
    data: {
      invoiceNumber: mixedInvNumber,
      customerName: mixedContact.name,
      customerAddress: `${mixedContact.address}, ${mixedContact.postalCode} ${mixedContact.city}`,
      customerEmail: mixedContact.email,
      customerPhone: mixedContact.phone,
      customerCvr: mixedContact.cvrNumber,
      issueDate: d(CURRENT_YEAR, 6, 20),
      dueDate: addDays(d(CURRENT_YEAR, 6, 20), 30),
      lineItems: [
        { description: 'IT-rådgivning og konsulentbistand', quantity: 1, unitPrice: mixedNet25, vatPercent: 25, vatCode: 'S25' },
        { description: 'Annoncering i digitalt nyhedsbrev', quantity: 1, unitPrice: mixedNet12, vatPercent: 12, vatCode: 'S12' },
      ],
      subtotal: r(mixedNet25 + mixedNet12),
      vatTotal: r(mixedVat25 + mixedVat12),
      total: mixedTotal,
      currency: 'DKK',
      status: 'SENT',
      contactId: contactIds[1],
      userId: systemUserId,
      companyId: demoCompanyId,
    },
  })

  const mixedJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 6, 20),
        description: `Tilgodehavende – Faktura ${mixedInvNumber} – ${mixedContact.name}`,
        reference: mixedInvNumber,
        status: 'POSTED',
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('1200'), debit: mixedTotal, credit: 0, vatCode: null, description: `${mixedInvNumber} – ${mixedContact.name}` },
            { companyId: demoCompanyId, accountId: ac('4100'), debit: 0, credit: mixedNet25, vatCode: 'S25', description: 'IT-rådgivning og konsulentbistand' },
            { companyId: demoCompanyId, accountId: ac('4000'), debit: 0, credit: mixedNet12, vatCode: 'S12', description: 'Annoncering i digitalt nyhedsbrev' },
            { companyId: demoCompanyId, accountId: ac('4510'), debit: 0, credit: mixedVat25, vatCode: 'S25', description: 'Udgående moms 25%' },
            { companyId: demoCompanyId, accountId: ac('4520'), debit: 0, credit: mixedVat12, vatCode: 'S12', description: 'Udgående moms 12%' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  variationJEIds.push({ id: mixedJE.id, date: d(CURRENT_YEAR, 6, 20), description: `Tilgodehavende – Faktura ${mixedInvNumber} – ${mixedContact.name}`, reference: mixedInvNumber, lineCount: 5 })

  // ── 4. Kreditnota-faktura (documentType=CREDIT_NOTE) ──
  // Kunde: DataDrift ApS. Returneret del af en tidligere faktura.
  // Synlig i salgslisten som kreditnota med grå/gul badge.
  const cnInvNumber = `KRE-${CURRENT_YEAR}-0001`
  const cnMixedNet = 12000
  const cnMixedVat = vat25(cnMixedNet) // 3.000
  const cnMixedTotal = r(cnMixedNet + cnMixedVat)
  const cnContact = CONTACT_DATA[0] // DataDrift ApS

  await db.invoice.create({
    data: {
      invoiceNumber: cnInvNumber,
      documentType: 'CREDIT_NOTE',
      customerName: cnContact.name,
      customerAddress: `${cnContact.address}, ${cnContact.postalCode} ${cnContact.city}`,
      customerEmail: cnContact.email,
      customerPhone: cnContact.phone,
      customerCvr: cnContact.cvrNumber,
      issueDate: d(CURRENT_YEAR, 8, 10),
      dueDate: d(CURRENT_YEAR, 8, 10),
      lineItems: [
        { description: 'Kreditnota – returneret konsulentydelse (overfakturering)', quantity: 1, unitPrice: cnMixedNet, vatPercent: 25, vatCode: 'S25' },
      ],
      subtotal: cnMixedNet,
      vatTotal: cnMixedVat,
      total: cnMixedTotal,
      currency: 'DKK',
      status: 'SENT',
      contactId: contactIds[0],
      userId: systemUserId,
      companyId: demoCompanyId,
    },
  })

  const cnFakturaJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 8, 10),
        description: `Kreditnota – ${cnInvNumber} – ${cnContact.name}`,
        reference: cnInvNumber,
        status: 'POSTED',
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            // Kreditnota spejler faktura: Debet omsætning+moms, Kredit tilgodehavende
            { companyId: demoCompanyId, accountId: ac('4100'), debit: cnMixedNet, credit: 0, vatCode: 'S25', description: 'Kreditnota – returneret konsulentydelse' },
            { companyId: demoCompanyId, accountId: ac('4510'), debit: cnMixedVat, credit: 0, vatCode: 'S25', description: 'Udgående moms tilbageført' },
            { companyId: demoCompanyId, accountId: ac('1200'), debit: 0, credit: cnMixedTotal, vatCode: null, description: `Tilgodehavende reduceret – ${cnContact.name}` },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  variationJEIds.push({ id: cnFakturaJE.id, date: d(CURRENT_YEAR, 8, 10), description: `Kreditnota – ${cnInvNumber} – ${cnContact.name}`, reference: cnInvNumber, lineCount: 3 })

  // ── 5. Hardware-indkøb: 2 Lenovo ThinkPads fra TechSupply Danmark ──
  // Kontakt index 4 = TechSupply Danmark (hidtil ubrugt). K25 (indlandskøb 25%).
  const hwNet = 18000
  const hwVat = vat25(hwNet) // 4.500
  const hwGross = gross25(hwNet) // 22.500

  const hwTx = await db.transaction.create({
    data: {
      date: d(CURRENT_YEAR, 2, 14),
      type: 'PURCHASE',
      amount: hwNet,
      currency: 'DKK',
      description: '2 × Lenovo ThinkPad T14s – TechSupply Danmark',
      supplierInvoiceNumber: 'TSD-2025-0312',
      vatPercent: 25,
      userId: systemUserId,
      companyId: demoCompanyId,
      invoiceId: null,
    },
  })
  await new Promise((res) => setTimeout(res, 2))

  const hwJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 2, 14),
        description: '2 × Lenovo ThinkPad T14s – TechSupply Danmark',
        reference: `TX-${hwTx.id.slice(0, 8)}`,
        status: 'POSTED',
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('1800'), debit: hwNet, credit: 0, vatCode: 'K25', description: 'IT-udstyr (2 × ThinkPad T14s) ekskl. moms' },
            { companyId: demoCompanyId, accountId: ac('5410'), debit: hwVat, credit: 0, vatCode: 'K25', description: 'Indgående moms 25%' },
            { companyId: demoCompanyId, accountId: ac('1100'), debit: 0, credit: hwGross, vatCode: null, description: 'Betaling fra bankkonto' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  variationJEIds.push({ id: hwJE.id, date: d(CURRENT_YEAR, 2, 14), description: '2 × Lenovo ThinkPad T14s – TechSupply Danmark', reference: `TX-${hwTx.id.slice(0, 8)}`, lineCount: 3 })

  // ── 6. Sikkerhedstjeneste: Penetrationstest fra Dansk IT Sikkerhed ──
  // Kontakt index 6 = Dansk IT Sikkerhed (hidtil ubrugt). K25.
  // Konto 8300 Rejseomkostninger findes — men til rådgivningstjenester bruger
  // vi 8800 (Reklame og markedsføring) som den nærmeste generelle
  // eksterne-tjeneste-konto i den aktuelle kontoplan.
  const secNet = 25000
  const secVat = vat25(secNet) // 6.250
  const secGross = gross25(secNet) // 31.250

  const secTx = await db.transaction.create({
    data: {
      date: d(CURRENT_YEAR, 9, 8),
      type: 'PURCHASE',
      amount: secNet,
      currency: 'DKK',
      description: 'Penetrationstest og sikkerhedsaudit – Dansk IT Sikkerhed',
      supplierInvoiceNumber: 'DIS-2025-PEN-007',
      vatPercent: 25,
      userId: systemUserId,
      companyId: demoCompanyId,
      invoiceId: null,
    },
  })
  await new Promise((res) => setTimeout(res, 2))

  const secJE = await db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        date: d(CURRENT_YEAR, 9, 8),
        description: 'Penetrationstest og sikkerhedsaudit – Dansk IT Sikkerhed',
        reference: `TX-${secTx.id.slice(0, 8)}`,
        status: 'POSTED',
        userId: systemUserId,
        companyId: demoCompanyId,
        lines: {
          create: [
            { companyId: demoCompanyId, accountId: ac('8800'), debit: secNet, credit: 0, vatCode: 'K25', description: 'Sikkerhedstjenester (penetrationstest) ekskl. moms' },
            { companyId: demoCompanyId, accountId: ac('5410'), debit: secVat, credit: 0, vatCode: 'K25', description: 'Indgående moms 25%' },
            { companyId: demoCompanyId, accountId: ac('1100'), debit: 0, credit: secGross, vatCode: null, description: 'Betaling fra bankkonto' },
          ],
        },
      },
    })
    await assignVoucherNumberIfPosted(tx, entry.id, demoCompanyId, 'POSTED')
    return entry
  })
  variationJEIds.push({ id: secJE.id, date: d(CURRENT_YEAR, 9, 8), description: 'Penetrationstest og sikkerhedsaudit – Dansk IT Sikkerhed', reference: `TX-${secTx.id.slice(0, 8)}`, lineCount: 3 })

  // ── Audit logs for variation posterne ──
  for (const v of variationJEIds) {
    const posted = await db.journalEntry.findUnique({
      where: { id: v.id },
      select: { voucherNumber: true },
    })
    if (posted?.voucherNumber) {
      await auditCreate(
        systemUserId,
        'JournalEntry',
        v.id,
        {
          date: v.date,
          description: v.description,
          reference: v.reference,
          voucherNumber: posted.voucherNumber,
          status: 'POSTED',
          lineCount: v.lineCount,
        },
        { source: 'demo_seed' },
        demoCompanyId
      )
    }
  }
  console.log(`[seed-demo-company] Created ${variationJEIds.length} variation entries (foreign currency, mixed VAT, credit note, hardware, security)`)

  // ─── 6. Fiscal Periods ────────────────────────────────────────
  console.log('[seed-demo-company] Creating fiscal periods...')
  const fiscalPeriodData: {
    year: number
    month: number
    status: PeriodStatus
    lockedAt: Date | null
    lockedBy: string | null
    userId: string
    companyId: string
  }[] = []

  for (const year of [PREV_YEAR, CURRENT_YEAR]) {
    const isCurYear = year === CURRENT_YEAR
    const maxMonth = isCurYear ? CURRENT_MONTH : 12

    for (let m = 1; m <= maxMonth; m++) {
      let status: PeriodStatus
      if (!isCurYear) {
        status = 'CLOSED'
      } else if (m < CURRENT_MONTH) {
        status = 'CLOSED'
      } else {
        status = 'OPEN'
      }

      fiscalPeriodData.push({
        year,
        month: m,
        status,
        lockedAt: status === 'CLOSED' ? d(year, m, lastDayOfMonth(year, m)) : null,
        lockedBy: status === 'CLOSED' ? systemUserId : null,
        userId: systemUserId,
        companyId: demoCompanyId,
      })
    }
  }

  const fpResult = await db.fiscalPeriod.createMany({ data: fiscalPeriodData })
  console.log(`[seed-demo-company] Created ${fpResult.count} fiscal periods`)

  // ─── 7. Bank Connection ───────────────────────────────────────
  console.log('[seed-demo-company] Creating bank connection...')
  // Determine current bank balance from the latest bank statement target
  const latestBalance = Math.round(OPENING_BALANCE + 77750 * 4 + 77750 * Math.floor((CURRENT_MONTH - 1) / 3))

  const bankConnection = await db.bankConnection.create({
    data: {
      bankName: 'Nordea',
      provider: 'Nordigen',
      registrationNumber: '1234',
      accountNumber: '567890',
      iban: 'DK50 1234 5678 9012 3456',
      accountName: 'Nordisk Erhverv ApS – Erhvervskonto',
      currentBalance: latestBalance,
      lastSyncAt: NOW,
      nextSyncAt: addDays(NOW, 1),
      syncFrequency: 'daily',
      status: 'ACTIVE',
      userId: systemUserId,
      companyId: demoCompanyId,
    },
  })
  console.log(`[seed-demo-company] Created bank connection: ${bankConnection.id}`)

  // ─── 8. Bank Statements (SKIPPED) ──────────────────────────────
  //
  // Bank statement creation is intentionally SKIPPED so that the Bank
  // Reconciliation page starts EMPTY. This lets users (and Erhvervsstyrelsen
  // demos) manually upload the mock CSV
  // (docs/test-data/kontoudtog-eksempel-august-2026.csv) and exercise the
  // full import → auto-match → manual-match → AI-suggestion flow from a
  // clean slate.
  //
  // The journal entries (section 6) are still created, so when the user
  // uploads the mock CSV, the 5 matchable lines find their corresponding
  // bank-account JEs (rent, telecom, salary, customer payments) and
  // auto-match. The remaining 6 unmatched lines (MobilePay, Dankort, etc.)
  // are available for manual matching and AI suggestions.
  //
  // To re-enable pre-seeded bank statements, uncomment the block below.
  /*
  console.log('[seed-demo-company] Creating bank statements...')
  const statementSeeds = buildBankStatements()
  let stmtCount = 0
  let stmtLineCount = 0
  for (const ss of statementSeeds) {
    const stmt = await db.bankStatement.create({
      data: {
        bankAccount: '1234 567890',
        startDate: ss.startDate,
        endDate: ss.endDate,
        openingBalance: ss.openingBalance,
        closingBalance: ss.closingBalance,
        fileName: `Nordea_Kontoudskrift_${ss.startDate.toISOString().slice(0, 10)}_${ss.endDate.toISOString().slice(0, 10)}.csv`,
        importDate: new Date(Math.min(NOW.getTime(), ss.endDate.getTime() + 86400000)),
        importSource: 'CSV_UPLOAD',
        reconciled: ss.lines.every((l) => l.reconciliationStatus === 'MATCHED'),
        reconciledAt: ss.lines.every((l) => l.reconciliationStatus === 'MATCHED')
          ? new Date(Math.min(NOW.getTime(), ss.endDate.getTime() + 86400000))
          : null,
        userId: systemUserId,
        companyId: demoCompanyId,
        bankConnectionId: bankConnection.id,
        lines: {
          create: ss.lines.map((l) => ({
            companyId: demoCompanyId,
            date: l.date,
            description: l.description,
            reference: l.reference,
            amount: l.amount,
            balance: l.balance,
            reconciliationStatus: l.reconciliationStatus,
            matchedAt: l.reconciliationStatus === 'MATCHED' ? l.date : null,
            matchConfidence: l.reconciliationStatus === 'AI_SUGGESTED' ? 0.92 : l.reconciliationStatus === 'MATCHED' ? 1.0 : null,
            matchMethod: l.reconciliationStatus === 'AI_SUGGESTED' ? 'AI' : l.reconciliationStatus === 'MATCHED' ? 'AUTO' : null,
          })),
        },
      },
    })
    stmtCount++
    stmtLineCount += ss.lines.length
  }
  console.log(`[seed-demo-company] Created ${stmtCount} bank statements with ${stmtLineCount} lines`)
  */
  console.log('[seed-demo-company] Bank statements skipped — Bank Reconciliation page starts empty for manual CSV upload')

  // ─── 9. Budgets ───────────────────────────────────────────────
  console.log('[seed-demo-company] Creating budgets...')
  const budgetData = buildBudgets()

  for (const bd of budgetData) {
    const budget = await db.budget.create({
      data: {
        name: bd.name,
        year: bd.year,
        notes: 'Årligt budget for IT-konsulentvirksomhed',
        isActive: true,
        userId: systemUserId,
        companyId: demoCompanyId,
      },
    })

    const budgetEntryData = bd.entries.map((be) => ({
      budgetId: budget.id,
      companyId: demoCompanyId,
      accountId: ac(be.accountNumber),
      january: be.monthlyAmounts[0],
      february: be.monthlyAmounts[1],
      march: be.monthlyAmounts[2],
      april: be.monthlyAmounts[3],
      may: be.monthlyAmounts[4],
      june: be.monthlyAmounts[5],
      july: be.monthlyAmounts[6],
      august: be.monthlyAmounts[7],
      september: be.monthlyAmounts[8],
      october: be.monthlyAmounts[9],
      november: be.monthlyAmounts[10],
      december: be.monthlyAmounts[11],
    }))
    await db.budgetEntry.createMany({ data: budgetEntryData })
    console.log(`[seed-demo-company] Created budget ${bd.year} with ${budgetEntryData.length} account entries`)
  }

  // ─── 10. Recurring Entries ────────────────────────────────────
  console.log('[seed-demo-company] Creating recurring entries...')

  // 10a. Monthly rent
  await db.recurringEntry.create({
    data: {
      name: 'Månedlig husleje – Vesterbrogade 42',
      description: 'Husleje for kontorlokaler på Vesterbrogade 42, København V. Betaling den 1. i måneden.',
      frequency: 'MONTHLY',
      status: 'ACTIVE',
      startDate: d(PREV_YEAR, 1, 1),
      endDate: d(CURRENT_YEAR, 12, 31),
      nextExecution: d(CURRENT_YEAR, CURRENT_MONTH + 1 > 12 ? 1 : CURRENT_MONTH + 1, 1),
      lastExecuted: d(CURRENT_YEAR, CURRENT_MONTH, 1),
      lines: [
        { accountId: ac('8000'), debit: RENT_NET, credit: 0, vatCode: 'K25', description: 'Husleje ekskl. moms' },
        { accountId: ac('5410'), debit: vat25(RENT_NET), credit: 0, vatCode: 'NONE', description: 'Indgående moms 25%' },
        { accountId: ac('1100'), debit: 0, credit: gross25(RENT_NET), vatCode: 'NONE', description: 'Betaling fra bankkonto' },
      ],
      reference: 'LEJE-REC',
      userId: systemUserId,
      companyId: demoCompanyId,
    },
  })

  // 10b. Quarterly insurance
  await db.recurringEntry.create({
    data: {
      name: 'Kvartalsvis erhvervsforsikring – Nordisk Forsikring A/S',
      description: 'Erhvervsansvars- og indboforsikring. Betaling kvartalsvis den 10. i måneden.',
      frequency: 'QUARTERLY',
      status: 'ACTIVE',
      startDate: d(PREV_YEAR, 1, 10),
      endDate: d(CURRENT_YEAR, 12, 31),
      nextExecution: d(CURRENT_YEAR, Math.ceil(CURRENT_MONTH / 3) * 3 + 1 > 12 ? 1 : Math.ceil(CURRENT_MONTH / 3) * 3 + 1, 10),
      lastExecuted: d(CURRENT_YEAR, Math.max(1, Math.ceil(CURRENT_MONTH / 3) * 3 - 2), 10),
      lines: [
        { accountId: ac('8400'), debit: INSURANCE_Q, credit: 0, vatCode: 'K0', description: 'Forsikringspræmie (momsfri)' },
        { accountId: ac('1100'), debit: 0, credit: INSURANCE_Q, vatCode: 'NONE', description: 'Betaling fra bankkonto' },
      ],
      reference: 'FOR-REC',
      userId: systemUserId,
      companyId: demoCompanyId,
    },
  })

  // 10c. Monthly telecom
  await db.recurringEntry.create({
    data: {
      name: 'Månedlig telefon og internet',
      description: 'Telefonabonnementer og internetforbindelse. Betaling den 5. i måneden.',
      frequency: 'MONTHLY',
      status: 'ACTIVE',
      startDate: d(PREV_YEAR, 1, 1),
      endDate: d(CURRENT_YEAR, 12, 31),
      nextExecution: d(CURRENT_YEAR, CURRENT_MONTH + 1 > 12 ? 1 : CURRENT_MONTH + 1, 5),
      lastExecuted: d(CURRENT_YEAR, CURRENT_MONTH, 5),
      lines: [
        { accountId: ac('8600'), debit: TELECOM_NET, credit: 0, vatCode: 'K25', description: 'Telefon og internet ekskl. moms' },
        { accountId: ac('5410'), debit: vat25(TELECOM_NET), credit: 0, vatCode: 'NONE', description: 'Indgående moms 25%' },
        { accountId: ac('1100'), debit: 0, credit: gross25(TELECOM_NET), vatCode: 'NONE', description: 'Betaling fra bankkonto' },
      ],
      reference: 'TEL-REC',
      userId: systemUserId,
      companyId: demoCompanyId,
    },
  })

  console.log('[seed-demo-company] Created 3 recurring entries')
  console.log('[seed-demo-company] ✅ Demo company seeding complete!')
}

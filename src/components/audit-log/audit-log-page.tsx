'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { User } from '@/lib/auth-store';
import { useTranslation } from '@/lib/use-translation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { PageHeader } from '@/components/shared/page-header';
import { MobileFilterDropdown } from '@/components/shared/mobile-filter-dropdown';
import { useDataVersion } from '@/hooks/use-data-version';
import { SecurityAlertsPanel } from '@/components/audit-log/security-alerts-panel';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Shield,
  Search,
  Filter,
  X,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Loader2,
  Clock,
  Eye,
  FileJson,
  FileText,
  Monitor,
  Globe,
  ArrowRight,
  Copy,
  Check,
} from 'lucide-react';

// ─── Readable ID helper ─────────────────────────────────────────────────────

function ReadableId({ id, label, createdAt }: { id: string; label?: string; createdAt?: string }) {
  const [copied, setCopied] = useState(false);

  // Generate a human-readable reference from a cuid + timestamp.
  // Format: "LOG-YYYYMMDD-####" where #### is the last 4 chars of the ID.
  // This gives the user a short, memorable reference they can communicate
  // (e.g. "LOG-20261202-7K3M") while the full cuid remains available
  // via click-to-copy + tooltip for technical debugging.
  const display = (() => {
    try {
      const datePart = createdAt
        ? new Date(createdAt).toISOString().slice(0, 10).replace(/-/g, '')
        : new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const suffix = id.slice(-4).toUpperCase();
      return `LOG-${datePart}-${suffix}`;
    } catch {
      return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
    }
  })();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Fallback: select text
    }
  };

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 text-xs bg-gray-100 dark:bg-white/5 hover:bg-gray-200 dark:hover:bg-white/10 px-2 py-1 rounded font-mono text-gray-600 dark:text-gray-400 transition-colors cursor-pointer group whitespace-nowrap"
            aria-label={label ? `Kopiér ${label}` : 'Kopiér ID'}
            tabIndex={-1}
          >
            <span>{display}</span>
            {copied ? (
              <Check className="h-3 w-3 text-green-500 shrink-0" />
            ) : (
              <Copy className="h-3 w-3 text-gray-400 dark:text-gray-500 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <p className="font-mono text-xs max-w-xs break-all">{id}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// ─── Types ───────────────────────────────────────────────────────────────────

interface AuditLogUser {
  id: string;
  email: string;
  initials: string | null;
  displayName: string | null;
  businessName: string | null;
}

interface AuditLogCompany {
  id: string;
  name: string;
  cvrNumber: string;
}

interface AuditLog {
  id: string;
  userId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  changes: any; // Prisma Json field (already parsed)
  metadata: any; // Prisma Json field (already parsed)
  createdAt: string;
  user?: AuditLogUser | null;
  company?: AuditLogCompany | null;
  // Snapshot fields — user's identity AT THE TIME of the action (R3 traceability).
  // Preferred over the live user relation for display so that old entries
  // retain the name as it was, even if the user later changes their name.
  userSnapshotInitials?: string | null;
  userSnapshotDisplayName?: string | null;
}

interface AuditLogResponse {
  logs: AuditLog[];
  total: number;
  page: number;
  limit: number;
}

type ActionType =
  | 'CREATE'
  | 'UPDATE'
  | 'CANCEL'
  | 'DELETE_ATTEMPT'
  | 'LOGIN'
  | 'LOGOUT'
  | 'REGISTER'
  | 'BACKUP_CREATE'
  | 'BACKUP_RESTORE';

const ACTION_TYPES: ActionType[] = [
  'CREATE',
  'UPDATE',
  'CANCEL',
  'DELETE_ATTEMPT',
  'LOGIN',
  'LOGOUT',
  'REGISTER',
  'BACKUP_CREATE',
  'BACKUP_RESTORE',
];

const ENTITY_TYPES = [
  'JournalEntry',
  'Transaction',
  'Invoice',
  'Contact',
  'Company',
  'CompanyInfo',
  'Account',
  'BankStatement',
  'BankConnection',
  'FiscalPeriod',
  'YearEndClosing',
  'VATSubmission',
  'EInvoiceSending',
  'ReceivedInvoice',
  'RecurringEntry',
  'Project',
  'Budget',
  'Payment',
  'Document',
  'Invitation',
  'User',
  'UserCompany',
  'Session',
  'Backup',
  'System',
  'CustomVatCode',
];

const ITEMS_PER_PAGE = 20;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getActionBadgeStyle(action: string): string {
  switch (action) {
    case 'CREATE':
      return 'bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 border-green-500/20';
    case 'UPDATE':
      return 'bg-sky-500/10 text-sky-600 dark:bg-sky-500/20 dark:text-sky-400 border-sky-500/20';
    case 'CANCEL':
      return 'bg-orange-500/10 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400 border-orange-500/20';
    case 'DELETE_ATTEMPT':
      return 'bg-red-500/10 text-red-600 dark:bg-red-500/20 dark:text-red-400 border-red-500/20';
    case 'LOGIN':
      return 'bg-gray-500/10 text-gray-600 dark:bg-gray-500/20 dark:text-gray-400 border-gray-500/20';
    case 'LOGOUT':
      return 'bg-gray-500/10 text-gray-600 dark:bg-gray-500/20 dark:text-gray-400 border-gray-500/20';
    case 'REGISTER':
      return 'bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 border-green-500/20';
    case 'BACKUP_CREATE':
      return 'bg-[#0d9488]/10 text-[#0d9488] dark:bg-[#0d9488]/20 dark:text-[#2dd4bf] border-[#0d9488]/20';
    case 'BACKUP_RESTORE':
      return 'bg-[#0d9488]/10 text-[#0d9488] dark:bg-[#0d9488]/20 dark:text-[#2dd4bf] border-[#0d9488]/20';
    default:
      return 'bg-gray-500/10 text-gray-600 dark:bg-gray-500/20 dark:text-gray-400 border-gray-500/20';
  }
}

function getActionLabel(action: string, language: string): string {
  const labels: Record<string, { da: string; en: string }> = {
    CREATE: { da: 'Oprettet', en: 'Created' },
    UPDATE: { da: 'Opdateret', en: 'Updated' },
    CANCEL: { da: 'Annulleret', en: 'Cancelled' },
    DELETE_ATTEMPT: { da: 'Sletning forsøgt', en: 'Delete Attempt' },
    LOGIN: { da: 'Logget ind', en: 'Login' },
    LOGIN_FAILED: { da: 'Login fejlet', en: 'Login Failed' },
    LOGOUT: { da: 'Logget ud', en: 'Logout' },
    REGISTER: { da: 'Registrering', en: 'Register' },
    BACKUP_CREATE: { da: 'Backup oprettet', en: 'Backup Created' },
    BACKUP_RESTORE: { da: 'Backup gendannet', en: 'Backup Restored' },
    BACKUP_DELETE: { da: 'Backup slettet', en: 'Backup Deleted' },
    SESSION_INVALIDATE: { da: 'Session afbrudt', en: 'Session Invalidated' },
    DATA_RESET: { da: 'Data nulstillet', en: 'Data Reset' },
    OVERSIGHT: { da: 'Revisions tjek', en: 'Oversight Check' },
    TWO_FACTOR_SETUP_STARTED: { da: '2FA opsætning startet', en: '2FA Setup Started' },
    TWO_FACTOR_ACTIVATED: { da: '2FA aktiveret', en: '2FA Activated' },
    TWO_FACTOR_DISABLED: { da: '2FA deaktiveret', en: '2FA Disabled' },
    TWO_FACTOR_BACKUP_CODES_REGENERATED: { da: '2FA backupkoder regenereret', en: '2FA Backup Codes Regenerated' },
    TWO_FACTOR_TENANT_TOGGLE: { da: '2FA tenant til/fra', en: '2FA Tenant Toggle' },
    LOGIN_2FA_VERIFIED: { da: '2FA login bekræftet', en: '2FA Login Verified' },
    ACCOUNT_DEACTIVATED: { da: 'Konto deaktiveret', en: 'Account Deactivated' },
    USER_HARD_DELETED: { da: 'Bruger slettet', en: 'User Hard Deleted' },
  };
  return labels[action]?.[language === 'da' ? 'da' : 'en'] || action;
}

function getEntityTypeLabel(entityType: string, language: string): string {
  const labels: Record<string, { da: string; en: string }> = {
    JournalEntry: { da: 'Journalpostering', en: 'Journal Entry' },
    Transaction: { da: 'Postering', en: 'Transaction' },
    Invoice: { da: 'Faktura', en: 'Invoice' },
    Contact: { da: 'Kontakt', en: 'Contact' },
    Company: { da: 'Virksomhed', en: 'Company' },
    CompanyInfo: { da: 'Virksomhedsinfo', en: 'Company Info' },
    Account: { da: 'Konto', en: 'Account' },
    BankStatement: { da: 'Kontoudtog', en: 'Bank Statement' },
    BankConnection: { da: 'Bankforbindelse', en: 'Bank Connection' },
    FiscalPeriod: { da: 'Regnskabsperiode', en: 'Fiscal Period' },
    YearEndClosing: { da: 'Årsafslutning', en: 'Year-End Closing' },
    VATSubmission: { da: 'Momsangivelse', en: 'VAT Submission' },
    EInvoiceSending: { da: 'E-faktura afsendelse', en: 'E-Invoice Sending' },
    ReceivedInvoice: { da: 'Modtaget faktura', en: 'Received Invoice' },
    RecurringEntry: { da: 'Tilbagevendende postering', en: 'Recurring Entry' },
    Project: { da: 'Projekt', en: 'Project' },
    Budget: { da: 'Budget', en: 'Budget' },
    Payment: { da: 'Betaling', en: 'Payment' },
    Document: { da: 'Dokument', en: 'Document' },
    Invitation: { da: 'Invitation', en: 'Invitation' },
    User: { da: 'Bruger', en: 'User' },
    UserCompany: { da: 'Bruger-virksomhed', en: 'User Company' },
    Session: { da: 'Session', en: 'Session' },
    Backup: { da: 'Backup', en: 'Backup' },
    System: { da: 'System', en: 'System' },
    CustomVatCode: { da: 'Custom momskode', en: 'Custom VAT Code' },
    Auth: { da: 'Autentificering', en: 'Authentication' },
    Settings: { da: 'Indstillinger', en: 'Settings' },
  };
  return labels[entityType]?.[language === 'da' ? 'da' : 'en'] || entityType;
}

// ─── Human-readable helpers (R5+R3 fix — no raw IDs in the audit log) ───

/** Derive a human-readable display name from a user object + snapshot.
 *  Prefers the snapshot (identity at time of action) for historical accuracy.
 *  Falls back to the live user relation, then to 'System'. */
function getUserDisplayName(log: AuditLog, language: string): string {
  const isDa = language === 'da';
  // Prefer snapshot (identity at time of action — R3 traceability fix)
  if (log.userSnapshotInitials) return log.userSnapshotInitials;
  if (log.userSnapshotDisplayName) return log.userSnapshotDisplayName;
  // Fall back to live user relation (for entries created before snapshots existed)
  const user = log.user;
  if (!user) return isDa ? 'System' : 'System';
  if (user.initials) return user.initials;
  if (user.displayName) return user.displayName;
  if (user.email) return user.email.split('@')[0];
  if (user.businessName) return user.businessName;
  return isDa ? 'Ukendt bruger' : 'Unknown user';
}

/** Get the full user description for tooltip/detail view.
 *  Combines snapshot + live data for maximum traceability. */
function getUserDetail(log: AuditLog): string {
  const parts: string[] = [];
  // Snapshot (identity at time of action)
  if (log.userSnapshotDisplayName) parts.push(log.userSnapshotDisplayName);
  if (log.userSnapshotInitials) parts.push(`(${log.userSnapshotInitials})`);
  // Live user data (current identity — may differ if name was changed)
  if (log.user) {
    if (log.user.email) parts.push(`— ${log.user.email}`);
    if (log.user.businessName) parts.push(`[${log.user.businessName}]`);
  }
  if (parts.length > 0) return parts.join(' ');
  return 'System';
}

/** Derive a human-readable entity description from the log entry. */
function getEntityDescription(log: AuditLog, language: string): string {
  const isDa = language === 'da';
  const typeLabel = getEntityTypeLabel(log.entityType, language);
  // For JournalEntry: show "Bilag 42" using voucherNumber from changes
  if (log.entityType === 'JournalEntry') {
    const voucher = log.changes?.voucherNumber?.new ?? log.changes?.voucherNumber;
    if (voucher) return isDa ? `Bilag ${voucher}` : `Voucher ${voucher}`;
    return isDa ? `Journalpostering (kladde)` : `Journal Entry (draft)`;
  }
  // For Invoice: show invoice number
  if (log.entityType === 'Invoice') {
    const invNo = log.changes?.invoiceNumber?.new ?? log.changes?.invoiceNumber;
    if (invNo) return isDa ? `Faktura ${invNo}` : `Invoice ${invNo}`;
  }
  // For Transaction: show description
  if (log.entityType === 'Transaction') {
    const desc = log.changes?.description?.new ?? log.changes?.description;
    if (desc) return `${typeLabel}: ${String(desc).slice(0, 40)}`;
  }
  // For Contact: show name
  if (log.entityType === 'Contact') {
    const name = log.changes?.name?.new ?? log.changes?.name;
    if (name) return `${typeLabel}: ${String(name).slice(0, 40)}`;
  }
  // For Account: show account number/name
  if (log.entityType === 'Account') {
    const num = log.changes?.number?.new ?? log.changes?.number;
    const name = log.changes?.name?.new ?? log.changes?.name;
    if (num && name) return `${typeLabel} ${num}: ${String(name).slice(0, 30)}`;
    if (num) return `${typeLabel} ${num}`;
  }
  // Fallback: type label + truncated ID
  return typeLabel;
}

/** Translate diff field names to Danish (R3 fix — no English code in the log). */
function getFieldLabel(field: string, language: string): string {
  const labels: Record<string, { da: string; en: string }> = {
    voucherNumber: { da: 'Bilagsnummer', en: 'Voucher number' },
    date: { da: 'Dato', en: 'Date' },
    description: { da: 'Beskrivelse', en: 'Description' },
    reference: { da: 'Reference', en: 'Reference' },
    status: { da: 'Status', en: 'Status' },
    amount: { da: 'Beløb', en: 'Amount' },
    lineCount: { da: 'Antal linjer', en: 'Line count' },
    totalDebit: { da: 'Total debet', en: 'Total debit' },
    totalCredit: { da: 'Total kredit', en: 'Total credit' },
    currency: { da: 'Valuta', en: 'Currency' },
    exchangeRate: { da: 'Valutakurs', en: 'Exchange rate' },
    invoiceNumber: { da: 'Fakturanummer', en: 'Invoice number' },
    name: { da: 'Navn', en: 'Name' },
    email: { da: 'E-mail', en: 'Email' },
    phone: { da: 'Telefon', en: 'Phone' },
    address: { da: 'Adresse', en: 'Address' },
    city: { da: 'By', en: 'City' },
    postalCode: { da: 'Postnummer', en: 'Postal code' },
    cvrNumber: { da: 'CVR-nummer', en: 'CVR number' },
    number: { da: 'Nummer', en: 'Number' },
    type: { da: 'Type', en: 'Type' },
    cancelled: { da: 'Annulleret', en: 'Cancelled' },
    cancelReason: { da: 'Annulleringsårsag', en: 'Cancel reason' },
    userId: { da: 'Bruger', en: 'User' },
    companyId: { da: 'Virksomhed', en: 'Company' },
    accountId: { da: 'Konto', en: 'Account' },
    projectId: { da: 'Projekt', en: 'Project' },
    vatCode: { da: 'Momskode', en: 'VAT code' },
    vatPercent: { da: 'Momsprocent', en: 'VAT percent' },
    debit: { da: 'Debet', en: 'Debit' },
    credit: { da: 'Kredit', en: 'Credit' },
    dueDate: { da: 'Forfaldsdato', en: 'Due date' },
    issueDate: { da: 'Fakturadato', en: 'Issue date' },
    paidDate: { da: 'Betalingsdato', en: 'Paid date' },
    subtotal: { da: 'Subtotal', en: 'Subtotal' },
    vatTotal: { da: 'Moms i alt', en: 'VAT total' },
    total: { da: 'Total', en: 'Total' },
    customerName: { da: 'Kundenavn', en: 'Customer name' },
    customerEmail: { da: 'Kunde e-mail', en: 'Customer email' },
    customerCvr: { da: 'Kunde CVR', en: 'Customer CVR' },
    lineItems: { da: 'Linjeelementer', en: 'Line items' },
    notes: { da: 'Noter', en: 'Notes' },
    isActive: { da: 'Aktiv', en: 'Active' },
    frequency: { da: 'Hyppighed', en: 'Frequency' },
  };
  return labels[field]?.[language === 'da' ? 'da' : 'en'] || field;
}

interface ChangeDiff {
  field: string;
  oldValue: unknown;
  newValue: unknown;
}

function parseChanges(changes: unknown): ChangeDiff[] {
  if (!changes) return [];
  const parsed = changes;
  if (typeof parsed === 'object' && parsed !== null) {
    // If it has old/new structure
    if ((parsed as any).old !== undefined || (parsed as any).new !== undefined) {
      return Object.keys((parsed as any).old || {}).map((key) => ({
        field: key,
        oldValue: (parsed as any).old?.[key] ?? null,
        newValue: (parsed as any).new?.[key] ?? null,
      }));
    }
    // Otherwise treat as flat key-value changes
    return Object.entries(parsed as Record<string, unknown>).map(([field, value]) => ({
      field,
      oldValue: null,
      newValue: value,
    }));
  }
  return [];
}

function formatValue(value: unknown, isDanish?: boolean): string {
  if (value === null || value === undefined) return '—';
  if (value === true) return isDanish ? 'Ja' : 'Yes';
  if (value === false) return isDanish ? 'Nej' : 'No';
  if (typeof value === 'number') return value.toLocaleString(isDanish ? 'da-DK' : 'en-GB');
  if (typeof value === 'string') {
    // Translate known enum values
    const translations: Record<string, { da: string; en: string }> = {
      SALE: { da: 'Salg', en: 'Sale' }, PURCHASE: { da: 'Køb', en: 'Purchase' },
      SALARY: { da: 'Løn', en: 'Salary' }, BANK: { da: 'Bank', en: 'Bank' },
      DRAFT: { da: 'Kladde', en: 'Draft' }, SENT: { da: 'Sendt', en: 'Sent' },
      PAID: { da: 'Betalt', en: 'Paid' }, CANCELLED: { da: 'Annulleret', en: 'Cancelled' },
      POSTED: { da: 'Bogført', en: 'Posted' },
      cash_receipt: { da: 'Kassekvittering', en: 'Cash receipt' },
      ASSET: { da: 'Aktiv', en: 'Asset' }, LIABILITY: { da: 'Passiv', en: 'Liability' },
      EQUITY: { da: 'Egenkapital', en: 'Equity' }, REVENUE: { da: 'Omsætning', en: 'Revenue' },
      EXPENSE: { da: 'Omkostning', en: 'Expense' },
    };
    return translations[value]?.[isDanish ? 'da' : 'en'] || value;
  }
  if (typeof value === 'object') {
    // For objects, extract the 'new' value if present (common audit log pattern)
    const obj = value as Record<string, unknown>;
    if (obj.new !== undefined) return formatValue(obj.new, isDanish);
    return String(value);
  }
  return String(value);
}

function formatTimestamp(iso: string, language: string): string {
  try {
    const date = new Date(iso);
    const dateStr = date.toLocaleDateString(
      language === 'da' ? 'da-DK' : 'en-GB',
      { day: 'numeric', month: 'short', year: 'numeric' }
    );
    const timeStr = date.toLocaleTimeString(
      language === 'da' ? 'da-DK' : 'en-GB',
      { hour: '2-digit', minute: '2-digit', second: '2-digit' }
    );
    return `${dateStr} ${timeStr}`;
  } catch {
    return iso;
  }
}

function formatRelativeTime(iso: string, language: string): string {
  try {
    const date = new Date(iso);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHour / 24);

    if (language === 'da') {
      if (diffSec < 60) return 'Lige nu';
      if (diffMin < 60) return `${diffMin} min siden`;
      if (diffHour < 24) return `${diffHour} time${diffHour > 1 ? 'r' : ''} siden`;
      if (diffDay < 7) return `${diffDay} dag${diffDay > 1 ? 'e' : ''} siden`;
      return date.toLocaleDateString('da-DK', { day: 'numeric', month: 'short' });
    } else {
      if (diffSec < 60) return 'Just now';
      if (diffMin < 60) return `${diffMin}m ago`;
      if (diffHour < 24) return `${diffHour}h ago`;
      if (diffDay < 7) return `${diffDay}d ago`;
      return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    }
  } catch {
    return '';
  }
}

// ─── Component ───────────────────────────────────────────────────────────────

interface AuditLogPageProps {
  user: User;
}

export function AuditLogPage({ user }: AuditLogPageProps) {
  const { language } = useTranslation();

  // State
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [actionFilter, setActionFilter] = useState<string>('ALL');
  const [entityTypeFilter, setEntityTypeFilter] = useState<string>('ALL');
  const [entityIdSearch, setEntityIdSearch] = useState('');
  const [searchQuery, setSearchQuery] = useState(''); // Debounced search sent to API

  // Expanded rows & detail dialog
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [detailLog, setDetailLog] = useState<AuditLog | null>(null);

  const isDanish = language === 'da';

  // ─── Data Fetching ──────────────────────────────────────────────────────

  const fetchLogs = useCallback(async (currentPage: number) => {
    setIsLoading(true);
    setError(null);

    try {
      const params = new URLSearchParams({
        page: String(currentPage),
        limit: String(ITEMS_PER_PAGE),
      });
      if (actionFilter !== 'ALL') params.set('action', actionFilter);
      if (entityTypeFilter !== 'ALL') params.set('entityType', entityTypeFilter);
      // Server-side search (R3 fix) — searches across ALL logs, not just
      // the current page. Matches voucher numbers, descriptions, user
      // names, emails, company names. Lets auditors find the audit record
      // for a specific bilag even among 200+ entries.
      if (searchQuery.trim()) params.set('search', searchQuery.trim());

      const response = await fetch(`/api/audit-logs?${params.toString()}`);

      if (!response.ok) {
        throw new Error(isDanish ? 'Kunne ikke hente logge' : 'Failed to fetch logs');
      }

      const data: AuditLogResponse = await response.json();
      setLogs(data.logs);
      setTotal(data.total);
      setPage(data.page);
    } catch (err) {
      console.error('Failed to fetch audit logs:', err);
      setError(err instanceof Error ? err.message : (isDanish ? 'Ukendt fejl' : 'Unknown error'));
    } finally {
      setIsLoading(false);
    }
  }, [actionFilter, entityTypeFilter, isDanish, searchQuery]);

  // Auto-refresh audit logs when the server signals a significant financial
  // change (bumps the 'dashboard' scope as a proxy — there is no dedicated
  // audit-logs bump, but dashboard is invalidated on all significant changes).
  const dashboardVersion = useDataVersion('dashboard');

  useEffect(() => {
    fetchLogs(1);
  }, [fetchLogs, dashboardVersion]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setPage(1);
  }, [actionFilter, entityTypeFilter]);

  // Debounce search input → server-side search query (R3 fix).
  // Waits 350ms after the user stops typing, then triggers a server-side
  // search across ALL audit logs (not just the current page).
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(entityIdSearch);
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [entityIdSearch]);

  // Server-side search: filteredLogs = logs (filtering happens server-side now)
  const filteredLogs = logs;

  const totalPages = Math.ceil(total / ITEMS_PER_PAGE);

  const toggleRow = (id: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const clearFilters = () => {
    setActionFilter('ALL');
    setEntityTypeFilter('ALL');
    setEntityIdSearch('');
  };

  const hasActiveFilters = actionFilter !== 'ALL' || entityTypeFilter !== 'ALL' || entityIdSearch.trim() !== '';

  // ─── Stats ──────────────────────────────────────────────────────────────

  const stats = useMemo(() => {
    const createCount = logs.filter((l) => l.action === 'CREATE').length;
    const updateCount = logs.filter((l) => l.action === 'UPDATE').length;
    const authCount = logs.filter((l) => l.action === 'LOGIN' || l.action === 'LOGOUT').length;
    const cancelCount = logs.filter((l) => l.action === 'CANCEL' || l.action === 'DELETE_ATTEMPT').length;
    return { createCount, updateCount, authCount, cancelCount };
  }, [logs]);

  // ─── Loading Skeleton ───────────────────────────────────────────────────

  if (isLoading && logs.length === 0) {
    return (
      <div className="p-3 lg:p-6 space-y-4 lg:space-y-6">
        {/* Header skeleton */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <Skeleton className="h-8 w-48 mb-2" />
            <Skeleton className="h-4 w-72" />
          </div>
        </div>

        {/* Stats skeleton */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[...Array(4)].map((_, i) => (
            <Card key={i} className="stat-card">
              <CardContent className="p-4">
                <Skeleton className="h-10 w-10 rounded-full mb-2" />
                <Skeleton className="h-3 w-24 mb-1" />
                <Skeleton className="h-6 w-16" />
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Filters skeleton */}
        <Card className="stat-card">
          <CardContent className="p-4">
            <div className="flex flex-col lg:flex-row gap-4">
              <Skeleton className="h-10 flex-1" />
              <Skeleton className="h-10 w-36" />
              <Skeleton className="h-10 w-36" />
            </div>
          </CardContent>
        </Card>

        {/* Table skeleton */}
        <Card className="stat-card border-0 shadow-lg dark:border dark:border-white/5">
          <CardContent className="p-0">
            <div className="p-4">
              {[...Array(8)].map((_, i) => (
                <div key={i} className="flex items-center gap-4 py-3 border-b border-gray-100/50 last:border-0">
                  <Skeleton className="h-4 w-44 shrink-0" />
                  <Skeleton className="h-6 w-20 shrink-0" />
                  <Skeleton className="h-4 w-24 shrink-0" />
                  <Skeleton className="h-4 w-20 shrink-0" />
                  <Skeleton className="h-4 flex-1" />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ─── Main Render ────────────────────────────────────────────────────────

  return (
    <div className="p-3 lg:p-6 space-y-4 lg:space-y-6">
      <PageHeader
        title={isDanish ? 'Revisionslog' : 'Audit Log'}
        description={isDanish
          ? 'Sporede aktiviteter og ændringer i systemet'
          : 'Tracked activities and changes in the system'}
      />
      <div className="text-sm text-gray-500 dark:text-gray-400">
        {total} {isDanish ? 'logposter i alt' : 'log entries total'}
      </div>

      {/* Security Alerts Panel — automated log-monitor scan.
          Surfaced at the top so admins see critical/high alerts before
          scrolling through the raw AuditLog table. */}
      <SecurityAlertsPanel />

      {/* Summary Stats */}
      {logs.length > 0 && (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-green-500/10 flex items-center justify-center">
                <FileJson className="h-4 w-4 sm:h-5 sm:w-5 text-green-600 dark:text-green-400" />
              </div>
              <Badge className="bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 text-[10px] sm:text-xs">
                {stats.createCount}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'Oprettelser' : 'Creates'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.createCount}</p>
          </CardContent>
        </Card>

        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-sky-500/10 flex items-center justify-center">
                <ArrowRight className="h-4 w-4 sm:h-5 sm:w-5 text-sky-600 dark:text-sky-400" />
              </div>
              <Badge className="bg-sky-500/10 text-sky-600 dark:bg-sky-500/20 dark:text-sky-400 text-[10px] sm:text-xs">
                {stats.updateCount}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'Opdateringer' : 'Updates'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.updateCount}</p>
          </CardContent>
        </Card>

        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-gray-500/10 flex items-center justify-center">
                <Monitor className="h-4 w-4 sm:h-5 sm:w-5 text-gray-600 dark:text-gray-400" />
              </div>
              <Badge className="bg-gray-500/10 text-gray-600 dark:bg-gray-500/20 dark:text-gray-400 text-[10px] sm:text-xs">
                {stats.authCount}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'Auth-hændelser' : 'Auth Events'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.authCount}</p>
          </CardContent>
        </Card>

        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-red-500/10 flex items-center justify-center">
                <X className="h-4 w-4 sm:h-5 sm:w-5 text-red-600 dark:text-red-400" />
              </div>
              <Badge className="bg-red-500/10 text-red-600 dark:bg-red-500/20 dark:text-red-400 text-[10px] sm:text-xs">
                {stats.cancelCount}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'Annulleringer' : 'Cancellations'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.cancelCount}</p>
          </CardContent>
        </Card>
      </div>
      )}

      {/* Filters */}
      {logs.length > 0 && (
      <>
      <div className="flex flex-col sm:flex-row gap-2 items-center">
            {/* Search - always visible */}
            <div className="relative flex-1 min-w-[140px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={isDanish ? 'Søg efter bilagsnummer, navn, e-mail, fakturanr...' : 'Search by voucher number, name, email, invoice no...'}
                value={entityIdSearch}
                onChange={(e) => setEntityIdSearch(e.target.value)}
                className="pl-9"
              />
            </div>

            {/* Filter selects - mobile dropdown / desktop inline */}
            <MobileFilterDropdown
              activeFilterCount={(actionFilter !== 'ALL' ? 1 : 0) + (entityTypeFilter !== 'ALL' ? 1 : 0)}
              language={isDanish ? 'da' : 'en'}
              onClearFilters={clearFilters}
            >
              <Select value={actionFilter} onValueChange={setActionFilter}>
                <SelectTrigger className="shrink-0 w-auto min-w-[110px] bg-gray-50 dark:bg-white/[0.04] border-0">
                  <SelectValue placeholder={isDanish ? 'Handling' : 'Action'} />
                </SelectTrigger>
                <SelectContent className="bg-white dark:bg-[#1a1f1e]" align="end">
                  <SelectItem value="ALL">
                    {isDanish ? 'Alle handlinger' : 'All Actions'}
                  </SelectItem>
                  {ACTION_TYPES.map((action) => (
                    <SelectItem key={action} value={action}>
                      {getActionLabel(action, language)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={entityTypeFilter} onValueChange={setEntityTypeFilter}>
                <SelectTrigger className="shrink-0 w-auto min-w-[110px] bg-gray-50 dark:bg-white/[0.04] border-0">
                  <SelectValue placeholder={isDanish ? 'Entitetstype' : 'Entity Type'} />
                </SelectTrigger>
                <SelectContent className="bg-white dark:bg-[#1a1f1e]" align="end">
                  <SelectItem value="ALL">
                    {isDanish ? 'Alle typer' : 'All Types'}
                  </SelectItem>
                  {ENTITY_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {getEntityTypeLabel(type, language)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </MobileFilterDropdown>
          </div>

          {/* Results count */}
          <div className="mt-3 text-sm text-gray-500 dark:text-gray-400">
            {isDanish ? 'Viser' : 'Showing'} {filteredLogs.length} {isDanish ? 'af' : 'of'} {total} {isDanish ? 'poster' : 'entries'}
            {hasActiveFilters && (
              <span className="ml-2">
                ({isDanish ? 'filtret' : 'filtered'})
              </span>
            )}
          </div>
      </>
      )}

      {/* Audit Log Table */}
      <Card className="stat-card border-0 shadow-lg dark:border dark:border-white/5">
        <CardContent className="p-0">
          {error ? (
            <div className="text-center py-12 text-red-500 dark:text-red-400">
              <Shield className="h-12 w-12 mx-auto mb-3 opacity-50" />
              <p className="font-medium">{error}</p>
              <Button
                variant="link"
                onClick={() => fetchLogs(page)}
                className="text-[#0d9488] mt-2"
              >
                {isDanish ? 'Prøv igen' : 'Try Again'}
              </Button>
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="text-center py-12 text-gray-500 dark:text-gray-400">
              <Shield className="h-12 w-12 mx-auto mb-3 opacity-50" />
              <p className="font-medium">
                {isDanish ? 'Ingen logposter fundet' : 'No log entries found'}
              </p>
              <p className="text-sm mt-1">
                {hasActiveFilters
                  ? isDanish
                    ? 'Prøv at ændre dine filtre'
                    : 'Try adjusting your filters'
                  : isDanish
                    ? 'Aktiviteter vil blive vist her'
                    : 'Activities will appear here'}
              </p>
              {hasActiveFilters && (
                <Button
                  variant="link"
                  onClick={clearFilters}
                  className="text-[#0d9488] mt-2"
                >
                  {isDanish ? 'Ryd filtre' : 'Clear Filters'}
                </Button>
              )}
            </div>
          ) : (
              <Table>
                <TableHeader>
                  <TableRow className="border-b border-gray-100 dark:border-gray-800">
                    <TableHead className="bg-gray-50 dark:bg-gray-700/50 w-8" />
                    <TableHead className="bg-gray-50 dark:bg-gray-700/50">
                      <div className="flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        {isDanish ? 'Tidspunkt' : 'Timestamp'}
                      </div>
                    </TableHead>
                    <TableHead className="bg-gray-50 dark:bg-gray-700/50">
                      {isDanish ? 'Handling' : 'Action'}
                    </TableHead>
                    <TableHead className="bg-gray-50 dark:bg-gray-700/50 hidden sm:table-cell">
                      {isDanish ? 'Entitetstype' : 'Entity Type'}
                    </TableHead>
                    <TableHead className="bg-gray-50 dark:bg-gray-700/50 hidden md:table-cell">
                      {isDanish ? 'Entitets-ID' : 'Entity ID'}
                    </TableHead>
                    <TableHead className="bg-gray-50 dark:bg-gray-700/50 hidden lg:table-cell">
                      {isDanish ? 'Ændringer' : 'Changes'}
                    </TableHead>
                    <TableHead className="bg-gray-50 dark:bg-gray-700/50 text-right">
                      <div className="flex items-center gap-1 ml-auto">
                        <Globe className="h-3.5 w-3.5" />
                        {isDanish ? 'Detaljer' : 'Details'}
                      </div>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredLogs.map((log) => {
                    const changes = parseChanges(log.changes);
                    const isExpanded = expandedRows.has(log.id);
                    const metadata = (log.metadata as Record<string, any>) || {};

                    return (
                      <>
                        <TableRow
                          key={log.id}
                          className="border-b border-gray-50/50 hover:bg-gray-50 dark:hover:bg-white/5"
                        >
                          {/* Expand toggle */}
                          <TableCell className="w-8 px-2">
                            <button
                              onClick={() => toggleRow(log.id)}
                              className="p-0.5 hover:bg-gray-200 dark:hover:bg-gray-600 rounded transition-colors"
                              aria-label={isExpanded ? 'Collapse' : 'Expand'}
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 text-gray-400" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-gray-400" />
                              )}
                            </button>
                          </TableCell>

                          {/* Timestamp */}
                          <TableCell className="whitespace-nowrap">
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <div className="text-sm font-medium text-gray-900 dark:text-white cursor-default">
                                    {formatRelativeTime(log.createdAt, language)}
                                  </div>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>{formatTimestamp(log.createdAt, language)}</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </TableCell>

                          {/* Action */}
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={`text-[10px] sm:text-xs font-medium gap-1 ${getActionBadgeStyle(log.action)}`}
                            >
                              {getActionLabel(log.action, language)}
                            </Badge>
                          </TableCell>

                          {/* Entity type (hidden on mobile) */}
                          <TableCell className="hidden sm:table-cell">
                            <span className="text-sm text-gray-600 dark:text-gray-300">
                              {getEntityTypeLabel(log.entityType, language)}
                            </span>
                          </TableCell>

                          {/* Entity description (human-readable, R5+R3 fix) */}
                          <TableCell className="hidden md:table-cell">
                            <div className="flex flex-col gap-0.5">
                              <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                                {getEntityDescription(log, language)}
                              </span>
                              {(log.user || log.userSnapshotInitials || log.userSnapshotDisplayName) && (
                                <span className="text-xs text-gray-500 dark:text-gray-400" title={getUserDetail(log)}>
                                  {isDanish ? 'Bogført af' : 'Booked by'}: {getUserDisplayName(log, language)}
                                </span>
                              )}
                              {log.company && (
                                <span className="text-[10px] text-gray-400 dark:text-gray-500">
                                  {log.company.name}
                                </span>
                              )}
                            </div>
                          </TableCell>

                          {/* Changes summary (hidden on medium screens) */}
                          <TableCell className="hidden lg:table-cell">
                            {changes.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {changes.slice(0, 3).map((change, idx) => (
                                  <Badge
                                    key={idx}
                                    variant="outline"
                                    className="text-[10px] font-normal bg-sky-500/5 text-sky-600 dark:text-sky-400 border-sky-500/10"
                                  >
                                    {getFieldLabel(change.field, language)}
                                  </Badge>
                                ))}
                                {changes.length > 3 && (
                                  <Badge variant="outline" className="text-[10px] font-normal bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-gray-400 border-0">
                                    +{changes.length - 3}
                                  </Badge>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-gray-400">—</span>
                            )}
                          </TableCell>

                          {/* Detail button */}
                          <TableCell className="text-right">
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setDetailLog(log)}
                                    className="text-gray-400 hover:text-[#0d9488] dark:hover:text-[#2dd4bf]"
                                  >
                                    <Eye className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>{isDanish ? 'Vis detaljer' : 'View details'}</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </TableCell>
                        </TableRow>

                        {/* Expanded row — show changes diff */}
                        {isExpanded && (
                          <TableRow key={`${log.id}-expanded`} className="bg-gray-50/50 dark:bg-white/[0.03]">
                            <TableCell colSpan={7} className="p-0">
                              <div className="px-4 py-3 sm:px-6">
                                {/* Mobile-only entity info */}
                                <div className="sm:hidden flex flex-wrap gap-2 mb-3 text-xs text-gray-500 dark:text-gray-400">
                                  <span className="font-medium">
                                    {getEntityTypeLabel(log.entityType, language)}
                                  </span>
                                  {log.entityId && (
                                    <span className="text-xs text-gray-400 dark:text-gray-500">
                                      {isDanish ? 'ID:' : 'ID:'} {log.entityId.length > 12
                                        ? `${log.entityId.slice(0, 8)}…${log.entityId.slice(-4)}`
                                        : log.entityId}
                                    </span>
                                  )}
                                </div>

                                {changes.length > 0 ? (
                                  <div className="space-y-2">
                                    <p className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide">
                                      {isDanish ? 'Ændringer' : 'Changes'}
                                    </p>
                                    <div className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                                      {changes.map((change, idx) => (
                                        <div
                                          key={idx}
                                          className={`flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 px-3 py-2 text-sm ${
                                            idx > 0 ? 'border-t border-gray-100/50' : ''
                                          }`}
                                        >
                                          <span className="font-medium text-gray-700 dark:text-gray-300 min-w-[100px] sm:min-w-[140px] text-xs">
                                            {getFieldLabel(change.field, language)}
                                          </span>
                                          <div className="flex items-center gap-2 text-xs">
                                            {change.oldValue !== null && (
                                              <>
                                                <span className="text-red-500 dark:text-red-400 bg-red-50 dark:bg-red-500/10 px-1.5 py-0.5 rounded truncate max-w-[200px]">
                                                  {formatValue(change.oldValue, isDanish)}
                                                </span>
                                                <ArrowRight className="h-3 w-3 text-gray-400 shrink-0" />
                                              </>
                                            )}
                                            <span className="text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-500/10 px-1.5 py-0.5 rounded truncate max-w-[200px]">
                                              {formatValue(change.newValue, isDanish)}
                                            </span>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-2 text-sm text-gray-400">
                                    <FileText className="h-4 w-4" />
                                    <span>{isDanish ? 'Ingen feltændringer registreret' : 'No field changes recorded'}</span>
                                  </div>
                                )}

                                {/* Metadata summary in expanded row */}
                                {Object.keys(metadata).length > 0 && (
                                  <div className="mt-3 flex flex-wrap gap-3 text-xs text-gray-500 dark:text-gray-400">
                                    {metadata.ip && (
                                      <div className="flex items-center gap-1">
                                        <Globe className="h-3 w-3" />
                                        <span>{metadata.ip}</span>
                                      </div>
                                    )}
                                    {metadata.userAgent && (
                                      <div className="flex items-center gap-1 max-w-[300px]">
                                        <Monitor className="h-3 w-3 shrink-0" />
                                        <span className="truncate">{metadata.userAgent}</span>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </>
                    );
                  })}
                </TableBody>
              </Table>
          )}
        </CardContent>
      </Card>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {isDanish ? 'Side' : 'Page'} {page} {isDanish ? 'af' : 'of'} {totalPages}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => fetchLogs(page - 1)}
              disabled={page <= 1 || isLoading}
              className="gap-1 dark:text-gray-300"
            >
              <ChevronLeft className="h-4 w-4" />
              <span className="hidden sm:inline">{isDanish ? 'Forrige' : 'Previous'}</span>
            </Button>

            {/* Page numbers */}
            <div className="hidden sm:flex items-center gap-1">
              {Array.from({ length: Math.min(totalPages, 7) }, (_, idx) => {
                let pageNum: number;
                if (totalPages <= 7) {
                  pageNum = idx + 1;
                } else if (page <= 4) {
                  pageNum = idx + 1;
                } else if (page >= totalPages - 3) {
                  pageNum = totalPages - 6 + idx;
                } else {
                  pageNum = page - 3 + idx;
                }
                return (
                  <Button
                    key={pageNum}
                    variant={pageNum === page ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => fetchLogs(pageNum)}
                    disabled={isLoading}
                    className={
                      pageNum === page
                        ? 'bg-[#0d9488] hover:bg-[#0d9488]/90 text-white min-w-[36px]'
                        : 'min-w-[36px] dark:text-gray-300'
                    }
                  >
                    {pageNum}
                  </Button>
                );
              })}
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => fetchLogs(page + 1)}
              disabled={page >= totalPages || isLoading}
              className="gap-1 dark:text-gray-300"
            >
              <span className="hidden sm:inline">{isDanish ? 'Næste' : 'Next'}</span>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* Detail Dialog */}
      <Dialog open={!!detailLog} onOpenChange={(open) => { if (!open) setDetailLog(null); }}>
        <DialogContent className="bg-white dark:bg-[#1a1f1e] max-w-2xl p-0 gap-0">
          {detailLog && (() => {
            const meta = detailLog.metadata as Record<string, any> | null;

            // ── Syntax-highlighted value renderer ────────────────────────
            const renderPrimitiveValue = (value: unknown): React.ReactNode => {
              if (value === null || value === undefined) {
                return <span className="text-gray-400 dark:text-gray-500 italic">—</span>;
              }
              if (value === true) {
                return <span className="text-gray-700 dark:text-gray-300">{isDanish ? 'Ja' : 'Yes'}</span>;
              }
              if (value === false) {
                return <span className="text-gray-700 dark:text-gray-300">{isDanish ? 'Nej' : 'No'}</span>;
              }
              if (typeof value === 'number') {
                // Format currency-like numbers with thousand separators
                const formatted = value.toLocaleString(isDanish ? 'da-DK' : 'en-GB');
                return <span className="text-gray-700 dark:text-gray-300">{formatted}</span>;
              }
              if (typeof value === 'string') {
                // Translate known enum/snake_case values to Danish labels
                const translated = translateEnumValue(value, isDanish);
                return <span className="text-gray-700 dark:text-gray-300">{translated}</span>;
              }
              if (typeof value === 'object') {
                return <span className="text-gray-700 dark:text-gray-300">{JSON.stringify(value)}</span>;
              }
              return <span className="text-gray-700 dark:text-gray-300">{String(value)}</span>;
            };

            // Translate internal enum values (snake_case, camelCase) to
            // human-readable Danish/English labels so the audit log doesn't
            // look like code to non-technical users.
            const translateEnumValue = (value: string, isDa: boolean): string => {
              const translations: Record<string, { da: string; en: string }> = {
                // Transaction types
                cash_receipt: { da: 'Kassekvittering', en: 'Cash receipt' },
                SALE: { da: 'Salg', en: 'Sale' },
                PURCHASE: { da: 'Køb', en: 'Purchase' },
                SALARY: { da: 'Løn', en: 'Salary' },
                BANK: { da: 'Bank', en: 'Bank' },
                Z_REPORT: { da: 'Z-rapport', en: 'Z-report' },
                PRIVATE: { da: 'Privat', en: 'Private' },
                ADJUSTMENT: { da: 'Justering', en: 'Adjustment' },
                // Invoice statuses
                DRAFT: { da: 'Kladde', en: 'Draft' },
                SENT: { da: 'Sendt', en: 'Sent' },
                PAID: { da: 'Betalt', en: 'Paid' },
                CANCELLED: { da: 'Annulleret', en: 'Cancelled' },
                POSTED: { da: 'Bogført', en: 'Posted' },
                // VAT codes
                S25: { da: 'Salg 25% moms', en: 'Sale 25% VAT' },
                S12: { da: 'Salg 12% moms', en: 'Sale 12% VAT' },
                S0: { da: 'Salg 0% moms', en: 'Sale 0% VAT' },
                SEU: { da: 'EU-salg', en: 'EU sale' },
                K25: { da: 'Køb 25% moms', en: 'Purchase 25% VAT' },
                K12: { da: 'Køb 12% moms', en: 'Purchase 12% VAT' },
                K0: { da: 'Køb 0% moms', en: 'Purchase 0% VAT' },
                KEU: { da: 'EU-køb', en: 'EU purchase' },
                KUF: { da: 'Import (udenfor EU)', en: 'Import (non-EU)' },
                NONE: { da: 'Ingen moms', en: 'No VAT' },
                // Account types
                ASSET: { da: 'Aktiv', en: 'Asset' },
                LIABILITY: { da: 'Passiv', en: 'Liability' },
                EQUITY: { da: 'Egenkapital', en: 'Equity' },
                REVENUE: { da: 'Omsætning', en: 'Revenue' },
                EXPENSE: { da: 'Omkostning', en: 'Expense' },
              };
              return translations[value]?.[isDa ? 'da' : 'en'] || value;
            };

            const isComplexValue = (value: unknown): boolean => {
              return value !== null && typeof value === 'object' && !Array.isArray(value);
            };

            const isArrayValue = (value: unknown): boolean => {
              return Array.isArray(value);
            };

            // ── Recursive key-value pair renderer ────────────────────────
            const renderKeyValuePairs = (
              data: Record<string, any> | any[],
              depth: number = 0
            ): React.ReactNode => {
              const entries = Array.isArray(data)
                ? data.map((v, i) => [String(i), v] as [string, any])
                : Object.entries(data as Record<string, any>);

              if (entries.length === 0) {
                return (
                  <span className="text-gray-400 dark:text-gray-500 italic text-xs pl-2">
                    {isDanish ? 'Ingen data' : 'No data'}
                  </span>
                );
              }

              return (
                <div className={depth > 0 ? 'ml-4 border-l border-gray-200 dark:border-gray-700 pl-3' : ''}>
                  {entries.map(([key, value], idx) => {
                    const isComplex = isComplexValue(value);
                    const isArr = isArrayValue(value);

                    return (
                      <div
                        key={`${key}-${idx}`}
                        className={`py-2 px-3 rounded-md ${
                          idx % 2 === 0
                            ? 'bg-gray-50/70 dark:bg-white/[0.02]'
                            : 'bg-transparent'
                        } ${depth === 0 && idx > 0 ? 'mt-0.5' : ''}`}
                      >
                        {isComplex || isArr ? (
                          <details className="group">
                            <summary className="flex items-center gap-2 cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden">
                              <ChevronRight className="h-3 w-3 text-gray-400 dark:text-gray-500 shrink-0 transition-transform group-open:rotate-90" />
                              <span className="inline-flex items-center rounded-full bg-gray-200/70 dark:bg-gray-700/50 px-2 py-0.5 text-xs font-medium text-gray-600 dark:text-gray-400">
                                {getFieldLabel(key, isDanish ? 'da' : 'en')}
                              </span>
                              <span className="text-xs text-gray-400 dark:text-gray-500">
                                {isArr
                                  ? `${(value as any[]).length} ${isDanish ? 'elementer' : 'items'}`
                                  : `${Object.keys(value as Record<string, any>).length} ${isDanish ? 'felter' : 'fields'}`}
                              </span>
                            </summary>
                            <div className="mt-1.5">
                              {renderKeyValuePairs(value, depth + 1)}
                            </div>
                          </details>
                        ) : (
                          <div className="flex items-start gap-3 min-w-0">
                            <span className="inline-flex items-center shrink-0 rounded-full bg-gray-200/70 dark:bg-gray-700/50 px-2 py-0.5 text-xs font-medium text-gray-600 dark:text-gray-400">
                              {getFieldLabel(key, isDanish ? 'da' : 'en')}
                            </span>
                            <span className="text-xs break-all leading-relaxed">
                              {renderPrimitiveValue(value)}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            };

            return (
              <>
                {/* ── Gradient Accent Bar ──────────────────────────── */}
                <div className="h-1.5 w-full bg-gradient-to-r from-[#0d9488] via-teal-400 to-emerald-400 shrink-0" />

                <div className="px-6 py-5 space-y-5">
                  {/* ── Header ────────────────────────────────────── */}
                  <div>
                    <DialogHeader>
                      <DialogTitle className="dark:text-white flex items-center gap-2.5 text-lg">
                        <Shield className="h-5 w-5 text-[#0d9488]" />
                        {isDanish ? 'Logdetaljer' : 'Log Entry Details'}
                      </DialogTitle>
                      <DialogDescription className="sr-only">
                        {formatTimestamp(detailLog.createdAt, language)}
                      </DialogDescription>
                    </DialogHeader>

                    {/* Action badge + Entity type + Timestamp — one clean row */}
                    <div className="flex flex-wrap items-center gap-2.5 mt-3">
                      <Badge
                        variant="outline"
                        className={`text-xs font-semibold px-2.5 py-0.5 ${getActionBadgeStyle(detailLog.action)}`}
                      >
                        {getActionLabel(detailLog.action, language)}
                      </Badge>
                      <span className="text-sm font-medium text-gray-700 dark:text-gray-200">
                        {getEntityTypeLabel(detailLog.entityType, language)}
                      </span>
                      <span className="mx-1 text-gray-300 dark:text-gray-600">·</span>
                      <span className="inline-flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                        <Clock className="h-3.5 w-3.5" />
                        {formatTimestamp(detailLog.createdAt, language)}
                      </span>
                    </div>
                  </div>

                  <Separator className="bg-gray-200/80 dark:bg-gray-700/60" />

                  {/* ── IDs Section ───────────────────────────────── */}
                  <div className="rounded-xl bg-gray-50/80 dark:bg-white/[0.03] p-4 space-y-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                      {isDanish ? 'Identifikatorer' : 'Identifiers'}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {/* Bilagsnr./Transaktionsnr. — fremhævet som det primære identificerende felt */}
                      {(() => {
                        const voucherNo = detailLog.changes?.voucherNumber?.new
                          ?? detailLog.changes?.voucherNumber
                          ?? null;
                        if (!voucherNo) return null;
                        return (
                          <div className="flex items-center gap-2.5 sm:col-span-2 bg-[#0d9488]/5 dark:bg-[#0d9488]/10 border border-[#0d9488]/20 dark:border-[#0d9488]/30 rounded-lg px-3 py-2">
                            <FileText className="h-4 w-4 text-[#0d9488] dark:text-[#2dd4bf] shrink-0" />
                            <span className="text-xs text-gray-500 dark:text-gray-400 min-w-[100px]">
                              {isDanish ? 'Bilagsnr. / Transaktionsnr.' : 'Voucher / Transaction no.'}
                            </span>
                            <span className="text-base font-bold text-[#0d9488] dark:text-[#2dd4bf] tabular-nums">
                              {String(voucherNo)}
                            </span>
                          </div>
                        );
                      })()}
                      <div className="flex items-center gap-2.5 sm:col-span-2">
                        <span className="text-xs text-gray-400 dark:text-gray-500 min-w-[65px]">
                          {isDanish ? 'Log-ID' : 'Log ID'}
                        </span>
                        <ReadableId id={detailLog.id} label={isDanish ? 'Log-ID' : 'Log ID'} createdAt={detailLog.createdAt} />
                      </div>
                      <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2.5 sm:col-span-2">
                        <span className="text-xs text-gray-400 dark:text-gray-500 min-w-[65px]">
                          {isDanish ? 'Bruger' : 'User'}
                        </span>
                        <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                          <span className="text-sm text-gray-900 dark:text-gray-100 font-medium break-words" title={getUserDetail(detailLog)}>
                            {getUserDisplayName(detailLog, language)}
                          </span>
                          {detailLog.user?.email && (
                            <span className="text-xs text-gray-400 dark:text-gray-500 break-all">{detailLog.user.email}</span>
                          )}
                        </div>
                      </div>
                      {detailLog.entityId && (
                        <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2.5 sm:col-span-2">
                          <span className="text-xs text-gray-400 dark:text-gray-500 min-w-[65px]">
                            {isDanish ? 'Entitet' : 'Entity'}
                          </span>
                          <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                            <span className="text-sm text-gray-900 dark:text-gray-100 font-medium break-words">
                              {getEntityDescription(detailLog, language)}
                            </span>
                            {detailLog.company && (
                              <span className="text-xs text-gray-400 dark:text-gray-500 break-words">
                                {detailLog.company.name}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* ── JSON-ændringer ─────────────────────────── */}
                  {detailLog.changes && (() => {
                    let parsed: any;
                    try {
                      parsed = typeof detailLog.changes === 'string'
                        ? JSON.parse(detailLog.changes)
                        : detailLog.changes;
                    } catch {
                      return null;
                    }
                    if (!parsed || typeof parsed !== 'object') return null;

                    const hasOldNew = parsed.old !== undefined || parsed.new !== undefined;

                    return (
                      <>
                        <Separator className="bg-gray-200/80 dark:bg-gray-700/60" />
                        <div className="rounded-xl bg-gray-50/80 dark:bg-white/[0.03] p-4 space-y-3">
                          <div className="flex items-center gap-2">
                            <FileText className="h-3.5 w-3.5 text-gray-400 dark:text-gray-500" />
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                              {isDanish ? 'Ændringer' : 'Changes'}
                            </p>
                          </div>
                          <div>
                            {hasOldNew ? (
                              <div className="space-y-3">
                                {parsed.old && (
                                  <div>
                                    <span className="inline-flex items-center rounded-full bg-red-100 dark:bg-red-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-red-600 dark:text-red-400 mb-2">
                                      {isDanish ? 'Før' : 'Before'}
                                    </span>
                                    <div className="rounded-lg border border-gray-200/80 dark:border-gray-700/50 overflow-hidden">
                                      {renderKeyValuePairs(parsed.old as Record<string, any>, 0)}
                                    </div>
                                  </div>
                                )}
                                {parsed.new && (
                                  <div>
                                    <span className="inline-flex items-center rounded-full bg-green-100 dark:bg-green-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-green-600 dark:text-green-400 mb-2">
                                      {isDanish ? 'Efter' : 'After'}
                                    </span>
                                    <div className="rounded-lg border border-gray-200/80 dark:border-gray-700/50 overflow-hidden">
                                      {renderKeyValuePairs(parsed.new as Record<string, any>, 0)}
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="rounded-lg border border-gray-200/80 dark:border-gray-700/50 overflow-hidden">
                                {renderKeyValuePairs(parsed, 0)}
                              </div>
                            )}
                          </div>
                        </div>
                      </>
                    );
                  })()}

                  {/* ── Metadata Section ───────────────────────────── */}
                  {meta && Object.keys(meta).length > 0 && (
                    <>
                      <Separator className="bg-gray-200/80 dark:bg-gray-700/60" />
                      <div className="rounded-xl bg-gray-50/80 dark:bg-white/[0.03] p-4 space-y-3">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                          {isDanish ? 'Tekniske oplysninger' : 'Technical details'}
                        </p>
                        <div className="rounded-lg border border-gray-200/80 dark:border-gray-700/50 overflow-hidden">
                          {renderKeyValuePairs(meta, 0)}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}

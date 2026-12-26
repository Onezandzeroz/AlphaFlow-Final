'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { User } from '@/lib/auth-store';
import { useTranslation } from '@/lib/use-translation';
import { translateSystemReason } from '@/lib/system-reason-i18n';
import { groupByCancellation, formatReferenceForDisplay, type CancellationGroup } from '@/lib/cancellation-grouping';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area';
import { Switch } from '@/components/ui/switch';
import { PageHeader } from '@/components/shared/page-header';
import { useAccessErrorHandler } from '@/hooks/use-access-error-handler';
import { useWriteAccessGuard } from '@/hooks/use-write-access-guard';
import { MobileFilterDropdown } from '@/components/shared/mobile-filter-dropdown';
import { ProjectSelector } from '@/components/projects/project-selector';
import { VATCodeSelect } from '@/components/shared/vat-code-select';
import {
  FileText,
  Plus,
  Search,
  X,
  ChevronDown,
  ChevronRight,
  Loader2,
  CalendarDays,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Pencil,
  Trash2,
  Scale,
  BookOpen,
  FileCheck,
  FilePen,
  ArrowRightLeft,
  Info,
  RotateCcw,
  Lightbulb,
  UserCircle,
} from 'lucide-react';
import { useDataVersion } from '@/hooks/use-data-version';
import { useDraftSync } from '@/hooks/use-draft-sync';
import { useWarnOnUnsaved } from '@/hooks/use-warn-unsaved';
import { readDraft } from '@/lib/draft-store';
import { ClearFormButton } from '@/components/ui/clear-form-button';
import { getCurrencySymbol } from '@/lib/currency-utils';

// ─── Types ───────────────────────────────────────────────────────────────────

interface AccountOption {
  id: string;
  number: string;
  name: string;
  type: string;
  postingGuide?: string | null;
}

interface JournalLine {
  id?: string;
  accountId: string;
  debit: number;
  credit: number;
  description?: string;
  vatCode?: string | null;
  account?: AccountOption;
  // Bank reconciliation matches — populated by /api/journal-entries GET
  // (includes bankMatches on each line). Used to show "Afstemt/Uafstemt".
  bankMatches?: { id: string }[];
}

interface JournalEntry {
  id: string;
  date: string;
  description: string;
  reference: string | null;
  voucherNumber?: string | null; // Fortløbende bilagsnummer (f.eks. BIL-2026-0001) — tildeles ved POSTED
  status: 'DRAFT' | 'POSTED' | 'CANCELLED';
  cancelled: boolean;
  cancelReason: string | null;
  currency?: string | null;
  exchangeRate?: number | string | null;
  // True hvis denne faktura er fuldt dækket af kreditnotaer (eller denne
  // kreditnota fuldt dækker dens oprindelige faktura). Sættes af backenden
  // via checkCreditNoteSettlement() — når true vises "Udlignet" badge.
  isSettledByCreditNote?: boolean;
  // True hvis en betalingspostering (reference = `{invoiceNumber}-IND`)
  // findes — sættes af backenden i /api/journal-entries. Bruges til at vise
  // "Betalt" badge uafhængigt af bank-afstemning (bankMatches).
  isPaid?: boolean;
  lines: JournalLine[];
  // Brugeren der bogførte posteringen — returneres af backenden via `user`
  // relation (R5 fix). Bruges til at vise "Bogført af" i entry-row + detaljeview.
  user?: {
    id: string;
    email: string;
    initials: string | null;
    displayName: string | null;
    businessName: string | null;
  } | null;
}

interface JournalLineInput {
  _key: string;
  accountId: string;
  debit: string;
  credit: string;
  description: string;
  // H7 fix (Erhvervsstyrelsen kolonne H): momskode pr. linje — også på
  // manuelle finansposteringer. "NONE" = ingen moms (gemmes som NULL).
  vatCode: string;
  warning?: string;
}

type StatusFilter = 'ALL' | 'DRAFT' | 'POSTED' | 'CANCELLED';

// Supported currencies for the manual journal entry form. Mirrors the
// transaction (purchase) form — kept in sync so users see the same picker
// everywhere. DKK is the base currency; everything else requires an
// exchange rate (auto-fetched from the ECB endpoint).
const CURRENCIES = ['DKK', 'EUR', 'USD', 'GBP', 'SEK', 'NOK'] as const;

// ─── Helpers ─────────────────────────────────────────────────────────────────

let lineKeyCounter = 0;
function generateLineKey(): string {
  lineKeyCounter += 1;
  return `line-${Date.now()}-${lineKeyCounter}`;
}

function createEmptyLine(): JournalLineInput {
  return {
    _key: generateLineKey(),
    accountId: '',
    debit: '',
    credit: '',
    description: '',
    vatCode: 'NONE',
  };
}

function getStatusBadgeStyle(status: string): string {
  switch (status) {
    case 'DRAFT':
      return 'bg-slate-500/10 text-slate-600 dark:bg-slate-500/20 dark:text-slate-400 border-slate-500/20';
    case 'POSTED':
      return 'bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 border-green-500/20';
    case 'CANCELLED':
      return 'bg-red-500/10 text-red-600 dark:bg-red-500/20 dark:text-red-400 border-red-500/20';
    default:
      return '';
  }
}

function getStatusLabel(status: string, isDanish: boolean): string {
  switch (status) {
    case 'DRAFT':
      return isDanish ? 'Ikke Bogført' : 'Not Posted';
    case 'POSTED':
      return isDanish ? 'Bogført' : 'Posted';
    case 'CANCELLED':
      return isDanish ? 'Annulleret' : 'Cancelled';
    default:
      return status;
  }
}

function formatDateStr(dateStr: string, language: string): string {
  try {
    const date = new Date(dateStr);
    return date.toLocaleDateString(
      language === 'da' ? 'da-DK' : 'en-GB',
      { day: '2-digit', month: '2-digit', year: 'numeric' }
    );
  } catch {
    return dateStr;
  }
}

function formatCurrencyValue(value: number, language: string): string {
  if (language === 'da') {
    return value.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ─── Component ───────────────────────────────────────────────────────────────

interface JournalEntriesPageProps {
  user: User;
}

export function JournalEntriesPage({ user }: JournalEntriesPageProps) {
  const journalEntriesVersion = useDataVersion('journal-entries');
  const { language } = useTranslation();
  const isDanish = language === 'da';
  const { handleMutationError } = useAccessErrorHandler();
  const { guardWriteAccess } = useWriteAccessGuard(user);

  // ─── State ──────────────────────────────────────────────────────────────
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  // ── Strict chronological view toggle ──────────────────────────────
  // OFF (default): payment entries (reference `{invoiceNumber}-IND`)
  // render indented beneath their invoice entry — related entries stay
  // together in the journal. ON: strict flat chronological order (each
  // entry at its own date position). Persisted per browser so the
  // preference survives reloads.
  const [strictChronological, setStrictChronological] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem('journal:strictChronological') === '1') {
        setStrictChronological(true);
      }
    } catch {
      /* localStorage unavailable — keep default */
    }
  }, []);
  const toggleStrictChronological = useCallback((checked: boolean) => {
    setStrictChronological(checked);
    try {
      localStorage.setItem('journal:strictChronological', checked ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, []);

  // Expanded entries
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  // Dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<JournalEntry | null>(null);
  const [dialogLoading, setDialogLoading] = useState(false);

  // Cancel dialog
  const [cancelTarget, setCancelTarget] = useState<JournalEntry | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);

  // Dialog form fields
  const [formDate, setFormDate] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formReference, setFormReference] = useState('');
  const [formLines, setFormLines] = useState<JournalLineInput[]>([createEmptyLine()]);
  const [formProjectId, setFormProjectId] = useState<string | null>(null);

  // ─── Foreign currency on the journal entry form ───
  // Mirrors the transaction (purchase) form: a currency picker + an
  // auto-fetched exchange rate. DKK is the default and never carries a rate.
  // For any other currency we hit /api/exchange-rate (ECB reference rates)
  // and let the user override the prefilled value if needed.
  const [formCurrency, setFormCurrency] = useState<string>('DKK');
  const [formExchangeRate, setFormExchangeRate] = useState<string>('');
  const [rateLoading, setRateLoading] = useState(false);
  const [rateDate, setRateDate] = useState<string | null>(null);
  // Tracks whether the user has manually edited the exchange rate field —
  // once true, we stop overwriting their value when the auto-fetch resolves.
  const exchangeRateManualRef = useRef(false);

  const fetchExchangeRate = useCallback(async (fromCurrency: string) => {
    setRateLoading(true);
    exchangeRateManualRef.current = false;
    try {
      const res = await fetch(`/api/exchange-rate?from=${fromCurrency}&to=DKK`);
      if (res.ok) {
        const data = await res.json();
        if (data.rate != null) {
          setFormExchangeRate(String(Math.round(data.rate * 10000) / 10000));
          setRateDate(data.date ?? null);
        } else {
          setFormExchangeRate('');
          setRateDate(null);
        }
      }
    } catch {
      setFormExchangeRate('');
      setRateDate(null);
    } finally {
      setRateLoading(false);
    }
  }, []);

  // ── Preview af næste bilagsnummer (GAP V-7 fix) ──
  // Vises readonly i formen så brugeren ved hvilket nummer deres bilag får
  // når det bogføres. Opdateres når dialogen åbnes (eller når user skifter).
  // Bemærk: dette er en PREDICTION — under concurrent load kan to brugere
  // se samme nummer, men kun den første commit får det.
  const [nextVoucherPreview, setNextVoucherPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!dialogOpen || !user?.activeCompanyId) {
      setNextVoucherPreview(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/company/next-voucher');
        if (res.ok) {
          const data = await res.json();
          if (!cancelled) setNextVoucherPreview(data.voucherNumber ?? null);
        }
      } catch {
        // Non-blocking — preview bare ikke vist
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dialogOpen, user?.activeCompanyId]);

  // ── Project Mode (FASE 4) ──
  // Defence-in-depth: force the journal entry's project to the active project
  // when in project mode, so a draft or stale state cannot attach the entry
  // to the tenant instead of the active project.
  useEffect(() => {
    if (user.isProjectMode && user.activeProjectId && formProjectId !== user.activeProjectId) {
      setFormProjectId(user.activeProjectId);
    }
  }, [user.isProjectMode, user.activeProjectId, formProjectId]);

  // Account options
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(false);

  // ─── Data Fetching ──────────────────────────────────────────────────────

  const fetchEntries = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (dateFrom) params.set('from', dateFrom);
      if (dateTo) params.set('to', dateTo);

      const response = await fetch(`/api/journal-entries?${params.toString()}`);
      if (!response.ok) throw new Error(isDanish ? 'Kunne ikke hente journalposter' : 'Failed to fetch journal entries');
      const data = await response.json();
      setEntries(data.journalEntries || []);
    } catch (err) {
      console.error('Failed to fetch entries:', err);
      setError(err instanceof Error ? err.message : (isDanish ? 'Ukendt fejl' : 'Unknown error'));
    } finally {
      setIsLoading(false);
    }
  }, [statusFilter, dateFrom, dateTo, isDanish]);

  const fetchAccounts = useCallback(async () => {
    setAccountsLoading(true);
    try {
      const response = await fetch('/api/accounts');
      if (response.ok) {
        const data = await response.json();
        setAccounts(data.accounts || []);
      }
    } catch (err) {
      console.error('Failed to fetch accounts:', err);
    } finally {
      setAccountsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEntries();
  }, [fetchEntries, journalEntriesVersion]);

  useEffect(() => {
    fetchAccounts();
  }, [fetchAccounts]);

  // Client-side search filter
  // ── Sets of references/voucher numbers that have been reversed (for visual dimming + pairing) ──
  //
  // Two complementary mechanisms, both required because the reversal reference
  // format changed in R4-fix:
  //
  //   1. `reversedOriginalRefs` — handles LEGACY reversals (pre-R4-fix) where the
  //      reversal reference was `REVERSAL-<id8>` and the original entry's
  //      `reference` field matched that 8-char id fragment. Used for entries
  //      created via the transactions flow (reference = `TX-<id8>`) and for
  //      invoices (reference = invoice number). Matches on `entry.reference`.
  //
  //   2. `reversedVoucherNumbers` — handles NEW reversals (R4-fix and later)
  //      where the reversal reference is `REVERSAL-<voucherNumber>`. Since
  //      manual JEs usually have `reference=null`, the only stable forward-link
  //      is the voucherNumber. Matches on `entry.voucherNumber`.
  //
  // The `isOriginalReversed` check below ORs both, so old + new reversals are
  // both correctly detected.
  const { reversedOriginalRefs, reversedVoucherNumbers } = useMemo(() => {
    const refs = new Set<string>();
    const vouchers = new Set<string>();
    for (const e of entries) {
      if (e.reference?.startsWith('REVERSAL-')) {
        // Extract the original identifier from the reference (everything
        // after "REVERSAL-").
        const originalRef = e.reference.slice('REVERSAL-'.length);
        // If it's a plain numeric string, it's a voucher number (R4-fix format).
        // Voucher numbers in AlphaFlow are bare integers ("1", "42", "100" ...).
        if (/^\d+$/.test(originalRef)) {
          vouchers.add(originalRef);
        }
        // Always also add to refs — covers the legacy `REVERSAL-<id8>` format
        // and the `REVERSAL-TX-<id8>` format used by transaction reversals.
        refs.add(originalRef);
      }
    }
    return { reversedOriginalRefs: refs, reversedVoucherNumbers: vouchers };
  }, [entries]);

  // ── Modpostering pairing (H3 fix — Erhvervsstyrelsen kolonne H, Bilag 1, 2) ──
  // "Modpostering Bilag 2 fremgår ikke af revisionsloggen. Det ses heller ikke
  // på Bilag 1 at denne er blevet modposteret." — UI'et viser nu KRYDS-
  // REFERENCERNE direkte: originalen viser "Modposteret som Bilag X" og
  // modposteringen viser "Modpostering af Bilag Y".
  const { reversalByOriginalVoucher, originalVoucherByReversalId } = useMemo(() => {
    const byVoucher = new Map<string, JournalEntry>();
    const origByReversalId = new Map<string, string>();
    const entryByVoucher = new Map<string, JournalEntry>();
    for (const e of entries) {
      if (e.voucherNumber) entryByVoucher.set(e.voucherNumber, e);
    }
    for (const e of entries) {
      if (!e.reference?.startsWith('REVERSAL-')) continue;
      const originalRef = e.reference.slice('REVERSAL-'.length);
      // R4-fix-format: REVERSAL-<voucherNumber> (rent tal). Fald tilbage til
      // id8-/reference-match for ældre modposteringer.
      const original = /^\d+$/.test(originalRef)
        ? entryByVoucher.get(originalRef)
        : entries.find(
            (x) => x.id.endsWith(originalRef) || (x.reference && x.reference === originalRef)
          );
      if (original?.voucherNumber) {
        byVoucher.set(original.voucherNumber, e);
        origByReversalId.set(e.id, original.voucherNumber);
      }
    }
    return { reversalByOriginalVoucher: byVoucher, originalVoucherByReversalId: origByReversalId };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    if (!searchQuery.trim()) return entries;
    const q = searchQuery.toLowerCase();
    return entries.filter(
      (e) =>
        e.description.toLowerCase().includes(q) ||
        e.reference?.toLowerCase().includes(q) ||
        e.lines.some(
          (l) =>
            l.description?.toLowerCase().includes(q) ||
            l.account?.number.includes(q) ||
            l.account?.name.toLowerCase().includes(q)
        )
    );
  }, [entries, searchQuery]);

  // ── Payment nesting: IND entries under their invoice ────────────
  // Purely PRESENTATIONAL grouping — data, ordering, voucher numbers and
  // the hash chain are untouched. A payment JE (reference
  // `{invoiceNumber}-IND`, e.g. "NE-2025-0018-IND") nests beneath its
  // invoice JE (reference = invoiceNumber) so the invoice and its
  // settlement travel together in the list. Each child keeps its OWN
  // real date + bilagsnr on the row, so the chronology stays fully
  // auditable.
  //
  // Guards:
  //   - Only pairs where BOTH sides are in the current filtered view nest
  //     together — otherwise the payment renders standalone at its own
  //     position (graceful degradation for date filters/search).
  //   - Invoice-number references never match the TX-/REVERSAL-TX- pattern,
  //     so these entries are always STANDALONE groups in
  //     groupByCancellation — the nesting never collides with the
  //     cancelled-pair collapsing.
  //   - Entirely bypassed when the strict-chronological toggle is ON.
  const { indChildrenMap, indChildEntryIds } = useMemo(() => {
    const parentByRef = new Map<string, JournalEntry>();
    for (const e of filteredEntries) {
      // Parents: entries whose reference is an invoice/credit-note number
      // (not itself a payment `-IND` reference)
      if (e.reference && !e.reference.endsWith('-IND')) {
        parentByRef.set(e.reference, e);
      }
    }
    const childrenMap = new Map<string, JournalEntry[]>();
    const childIds = new Set<string>();
    for (const e of filteredEntries) {
      const ref = e.reference;
      if (!ref || !ref.endsWith('-IND')) continue;
      const parentRef = ref.slice(0, -'-IND'.length);
      if (parentByRef.has(parentRef)) {
        const list = childrenMap.get(parentRef) ?? [];
        list.push(e);
        childrenMap.set(parentRef, list);
        childIds.add(e.id);
      }
    }
    // Children render oldest-first beneath their parent
    for (const [ref, list] of childrenMap) {
      list.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
      childrenMap.set(ref, list);
    }
    return { indChildrenMap: childrenMap, indChildEntryIds: childIds };
  }, [filteredEntries]);

  // Group entries into cancellation pairs (original + reversal collapsed together)
  // and standalone entries. This improves overview by not letting cancelled
  // entries + their reversals take up space from active entries.
  const groupedEntries = useMemo(
    () => groupByCancellation(filteredEntries, (e) => e.reference),
    [filteredEntries]
  );

  // Track which collapsed cancelled-pairs are expanded (to show both entries).
  const [expandedPairs, setExpandedPairs] = useState<Set<string>>(new Set());
  const togglePair = useCallback((key: string) => {
    setExpandedPairs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // ─── Stats ──────────────────────────────────────────────────────────────

  const stats = useMemo(() => {
    const total = entries.length;
    const posted = entries.filter((e) => e.status === 'POSTED').length;
    const draft = entries.filter((e) => e.status === 'DRAFT').length;
    const now = new Date();
    const thisMonth = entries.filter((e) => {
      const d = new Date(e.date);
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    }).length;
    return { total, posted, draft, thisMonth };
  }, [entries]);

  // ─── Dialog Operations ──────────────────────────────────────────────────

  const openNewDialog = useCallback(() => {
    guardWriteAccess(isDanish ? 'Opret postering' : 'Create journal entry', () => {
      setEditingEntry(null);
      // Restore the saved draft for "new journal entry" if one exists, otherwise
      // fall back to a fresh empty form (date = today, two empty lines).
      const draft = readDraft('journal-entry:new');
      const d = draft?.data as
        | {
            formDate?: unknown;
            formDescription?: unknown;
            formReference?: unknown;
            formProjectId?: unknown;
            formLines?: unknown;
            formCurrency?: unknown;
            formExchangeRate?: unknown;
          }
        | undefined;
      const todayStr = new Date().toISOString().split('T')[0];
      if (d) {
        setFormDate(typeof d.formDate === 'string' && d.formDate ? d.formDate : todayStr);
        setFormDescription(typeof d.formDescription === 'string' ? d.formDescription : '');
        setFormReference(typeof d.formReference === 'string' ? d.formReference : '');
        setFormProjectId(
          d.formProjectId === null || typeof d.formProjectId === 'string'
            ? (d.formProjectId as string | null)
            : null
        );
        // Currency draft restore — only valid currencies are accepted; default to DKK.
        const draftCurrency =
          typeof d.formCurrency === 'string' && (CURRENCIES as readonly string[]).includes(d.formCurrency)
            ? d.formCurrency
            : 'DKK';
        setFormCurrency(draftCurrency);
        setFormExchangeRate(
          draftCurrency !== 'DKK' && typeof d.formExchangeRate === 'string'
            ? d.formExchangeRate
            : ''
        );
        setRateDate(null);
        exchangeRateManualRef.current = false;
        if (Array.isArray(d.formLines) && d.formLines.length > 0) {
          // Regenerate stable _key per line (the persisted draft stripped them).
          setFormLines(
            d.formLines.map(
              (l: Record<string, unknown>): JournalLineInput => ({
                _key: generateLineKey(),
                accountId: typeof l.accountId === 'string' ? l.accountId : '',
                debit: typeof l.debit === 'string' ? l.debit : '',
                credit: typeof l.credit === 'string' ? l.credit : '',
                description: typeof l.description === 'string' ? l.description : '',
                vatCode: typeof l.vatCode === 'string' && l.vatCode ? l.vatCode : 'NONE',
              })
            )
          );
        } else {
          setFormLines([createEmptyLine(), createEmptyLine()]);
        }
      } else {
        setFormDate(todayStr);
        setFormDescription('');
        setFormReference('');
        setFormLines([createEmptyLine(), createEmptyLine()]);
        setFormProjectId(null);
        setFormCurrency('DKK');
        setFormExchangeRate('');
        setRateDate(null);
        exchangeRateManualRef.current = false;
      }
      setDialogOpen(true);
    });
  }, [guardWriteAccess, isDanish]);

  const openEditDialog = useCallback((entry: JournalEntry) => {
    setEditingEntry(entry);
    setFormDate(entry.date.split('T')[0]);
    setFormDescription(entry.description);
    setFormReference(entry.reference || '');
    setFormLines(
      entry.lines.map((l) => ({
        _key: generateLineKey(),
        accountId: l.accountId,
        debit: l.debit ? String(l.debit) : '',
        credit: l.credit ? String(l.credit) : '',
        description: l.description || '',
        // H7 fix: preindlæs linjens momskode (null/NONE → "NONE").
        vatCode: l.vatCode || 'NONE',
      }))
    );
    // Ensure at least 2 lines
    if (entry.lines.length < 2) {
      setFormLines((prev) => [...prev, createEmptyLine()]);
    }
    // Currency on edit: prefill from the entry so the user sees what was saved.
    const entryCurrency =
      typeof entry.currency === 'string' && entry.currency
        ? entry.currency
        : 'DKK';
    setFormCurrency(entryCurrency);
    setFormExchangeRate(
      entryCurrency !== 'DKK' && entry.exchangeRate != null
        ? String(Number(entry.exchangeRate))
        : ''
    );
    setRateDate(null);
    exchangeRateManualRef.current = false;
    setDialogOpen(true);
  }, []);

  const closeDialog = useCallback(() => {
    setDialogOpen(false);
    setEditingEntry(null);
    setFormProjectId(null);
    setFormCurrency('DKK');
    setFormExchangeRate('');
    setRateDate(null);
    exchangeRateManualRef.current = false;
  }, []);

  // ─── Draft persistence (input retention) ───
  // Only persist when creating a new entry — edit mode is intentionally excluded
  // so we never overwrite the server-loaded entry with a stale draft. Restore is
  // performed in openNewDialog via readDraft so that opening the dialog multiple
  // times reliably reapplies the draft (the hook's onRestore fires only once on
  // component mount — i.e. the page-load moment — not the dialog-open moment).
  const { clearDraft: clearJournalDraft } = useDraftSync(
    'journal-entry:new',
    {
      formDate,
      formDescription,
      formReference,
      formProjectId,
      formCurrency,
      formExchangeRate,
      // Strip the unstable _key before persisting — we regenerate keys on restore.
      formLines: formLines.map(({ _key: _k, ...rest }) => rest),
    },
    {
      label: 'New journal entry',
      disabled: !!editingEntry,
    }
  );

  // ─── Safety net: warn on unsaved changes ───
  // isDirty = the create/edit dialog is open AND any field has user input.
  const isJournalDirty =
    dialogOpen &&
    (formDescription.trim() !== '' ||
      formReference.trim() !== '' ||
      !!formProjectId ||
      formCurrency !== 'DKK' ||
      formExchangeRate.trim() !== '' ||
      formLines.some((l) => l.accountId || l.debit || l.credit || l.description));
  const journalGuard = useWarnOnUnsaved(isJournalDirty, {
    onConfirmDiscard: () => {
      if (!editingEntry) clearJournalDraft();
      closeDialog();
    },
    window: false,
  });

  // ─── Line Management ────────────────────────────────────────────────────

  const updateLine = useCallback((_key: string, field: keyof JournalLineInput, value: string) => {
    setFormLines((prev) =>
      prev.map((l) => {
        if (l._key !== _key) return l;
        const updated = { ...l, [field]: value };
        // Clear opposite field when entering debit/credit
        if (field === 'debit' && value && parseFloat(value) > 0) {
          updated.credit = '';
        }
        if (field === 'credit' && value && parseFloat(value) > 0) {
          updated.debit = '';
        }
        return updated;
      })
    );
  }, []);

  const addLine = useCallback(() => {
    setFormLines((prev) => [...prev, createEmptyLine()]);
  }, []);

  const removeLine = useCallback((_key: string) => {
    setFormLines((prev) => {
      if (prev.length <= 2) return prev; // Minimum 2 lines
      return prev.filter((l) => l._key !== _key);
    });
  }, []);

  // ─── Balance Calculation ───────────────────────────────────────────────

  const balanceInfo = useMemo(() => {
    let totalDebit = 0;
    let totalCredit = 0;
    for (const line of formLines) {
      const d = parseFloat(line.debit) || 0;
      const c = parseFloat(line.credit) || 0;
      totalDebit += d;
      totalCredit += c;
    }
    const diff = Math.abs(totalDebit - totalCredit);
    const isBalanced = diff < 0.005;
    const hasBothFields = formLines.some(
      (l) => l.debit && parseFloat(l.debit) > 0 && l.credit && parseFloat(l.credit) > 0
    );
    return { totalDebit, totalCredit, isBalanced, hasBothFields, diff };
  }, [formLines]);

  // ─── Foreign currency conversion preview (H2 fix) ────────────────────
  // Beløbene der indtastes i formen er i DEN VALGTE VALUTA. Backend konverterer
  // alle linjer til DKK med kursen før bogføring — her vises omregningen LIVE
  // (pr. linje + total) så brugeren altid ser hvad der lander i regnskabet.
  const formRateNum = parseFloat(formExchangeRate);
  const isForeignCurrency = formCurrency !== 'DKK' && !isNaN(formRateNum) && formRateNum > 0;
  const toDKK = useCallback(
    (value: string): number | null => {
      if (!isForeignCurrency) return null;
      const v = parseFloat(value) || 0;
      return Math.round(v * formRateNum * 100) / 100;
    },
    [isForeignCurrency, formRateNum]
  );

  const canSubmit = useMemo(() => {
    const hasDate = !!formDate;
    const hasDescription = formDescription.trim().length > 0;
    const validLines = formLines.filter(
      (l) => l.accountId && ((parseFloat(l.debit) > 0) || (parseFloat(l.credit) > 0))
    );
    return hasDate && hasDescription && validLines.length >= 2 && balanceInfo.isBalanced && !balanceInfo.hasBothFields;
  }, [formDate, formDescription, formLines, balanceInfo]);

  // ─── Submit ─────────────────────────────────────────────────────────────

  // ─── Post (bogfør) a draft directly from the list ─────────────────────
  const handlePostEntry = useCallback(async (entry: JournalEntry) => {
    try {
      const response = await fetch(`/api/journal-entries/${entry.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'POSTED' }),
      });
      if (!response.ok) {
        const isAccess = await handleMutationError(
          response,
          isDanish ? 'Bogfør postering' : 'Post entry'
        );
        if (isAccess) return;
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Post failed');
      }
      await fetchEntries();
    } catch (err) {
      console.error('Failed to post entry:', err);
    }
  }, [fetchEntries, handleMutationError, isDanish]);

  const handleSubmit = useCallback(async (asDraft: boolean) => {
    setDialogLoading(true);
    try {
      const payloadLines = formLines
        .filter((l) => l.accountId && ((parseFloat(l.debit) > 0) || (parseFloat(l.credit) > 0)))
        .map((l) => ({
          accountId: l.accountId,
          debit: parseFloat(l.debit) || 0,
          credit: parseFloat(l.credit) || 0,
          description: l.description || undefined,
          // H7 fix: send momskode pr. linje (NONE → udefineret → NULL i DB).
          vatCode: l.vatCode && l.vatCode !== 'NONE' ? l.vatCode : undefined,
          projectId: formProjectId || undefined,
        }));

      if (payloadLines.length < 2) return;

      // Currency payload: always send `currency`. For DKK we omit exchangeRate
      // (the backend clears it); for foreign currencies we send the numeric
      // rate the user (or auto-fetch) provided. Empty/invalid rate is treated
      // as "not provided" so the backend validation can surface a clear error.
      const currencyPayload: Record<string, unknown> = { currency: formCurrency };
      if (formCurrency !== 'DKK') {
        const rateNum = parseFloat(formExchangeRate);
        if (!isNaN(rateNum) && rateNum > 0) {
          currencyPayload.exchangeRate = rateNum;
        }
      }

      if (editingEntry) {
        // Update existing DRAFT entry
        const response = await fetch(`/api/journal-entries/${editingEntry.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            description: formDescription,
            reference: formReference || undefined,
            lines: payloadLines,
            status: asDraft ? undefined : 'POSTED',
            ...currencyPayload,
          }),
        });
        if (!response.ok) {
          const isAccess = await handleMutationError(
            response,
            isDanish ? 'Opdater postering' : 'Update entry'
          );
          if (isAccess) throw new Error('__access_denied__');
          const err = await response.json().catch(() => ({}));
          throw new Error(err.error || 'Update failed');
        }
      } else {
        // Create new entry
        const body: Record<string, unknown> = {
          date: formDate,
          description: formDescription,
          lines: payloadLines,
          status: asDraft ? 'DRAFT' : 'POSTED',
          ...currencyPayload,
        };
        if (formReference.trim()) body.reference = formReference.trim();

        const response = await fetch('/api/journal-entries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const isAccess = await handleMutationError(
            response,
            isDanish ? 'Opret postering' : 'Create entry'
          );
          if (isAccess) throw new Error('__access_denied__');
          const err = await response.json().catch(() => ({}));
          throw new Error(err.error || 'Create failed');
        }
      }

      // Clear the persisted draft only on a successful create (edit mode never persisted).
      if (!editingEntry) clearJournalDraft();
      closeDialog();
      await fetchEntries();
    } catch (err) {
      console.error('Failed to save entry:', err);
      if (err instanceof Error && err.message === '__access_denied__') return;
    } finally {
      setDialogLoading(false);
    }
  }, [editingEntry, formDate, formDescription, formReference, formLines, formProjectId, formCurrency, formExchangeRate, closeDialog, fetchEntries, handleMutationError, isDanish, clearJournalDraft]);

  // ─── Cancel Entry ──────────────────────────────────────────────────────

  const handleCancelEntry = useCallback(async () => {
    if (!cancelTarget || !cancelReason.trim()) return;
    setIsCancelling(true);
    try {
      const response = await fetch(`/api/journal-entries/${cancelTarget.id}?reason=${encodeURIComponent(cancelReason)}`, {
        method: 'DELETE',
      });
      if (!response.ok) throw new Error('Cancel failed');
      setCancelTarget(null);
      setCancelReason('');
      await fetchEntries();
    } catch (err) {
      console.error('Failed to cancel entry:', err);
    } finally {
      setIsCancelling(false);
    }
  }, [cancelTarget, cancelReason, fetchEntries]);

  // ─── Reverse (modpostering) Entry ──────────────────────────────────────
  // Per bogføringsloven §10-12 a POSTED entry cannot be deleted — it must be
  // neutralised by a counter-entry (modpostering). The backend creates the
  // counter-entry with swapped debit/credit + marks the original cancelled.

  const [reverseTarget, setReverseTarget] = useState<JournalEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [isReversing, setIsReversing] = useState(false);

  const handleReverseEntry = useCallback(async () => {
    if (!reverseTarget || !reverseReason.trim()) return;
    setIsReversing(true);
    try {
      const response = await fetch(`/api/journal-entries/${reverseTarget.id}/reverse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reverseReason.trim() }),
      });
      if (!response.ok) {
        const isAccess = await handleMutationError(
          response,
          isDanish ? 'Modpostering' : 'Reverse entry'
        );
        if (isAccess) return;
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Reverse failed');
      }
      setReverseTarget(null);
      setReverseReason('');
      await fetchEntries();
    } catch (err) {
      console.error('Failed to reverse entry:', err);
    } finally {
      setIsReversing(false);
    }
  }, [reverseTarget, reverseReason, fetchEntries, handleMutationError, isDanish]);

  // ─── Expand/Collapse ───────────────────────────────────────────────────

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const clearFilters = useCallback(() => {
    setStatusFilter('ALL');
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
  }, []);

  const hasActiveFilters = statusFilter !== 'ALL' || dateFrom || dateTo || searchQuery.trim() !== '';

  // ─── Loading Skeleton ───────────────────────────────────────────────────

  if (isLoading && entries.length === 0) {
    return (
      <div className="p-3 lg:p-6 space-y-4 lg:space-y-6">
        {/* Header skeleton */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <Skeleton className="h-8 w-56 mb-2" />
            <Skeleton className="h-4 w-80" />
          </div>
          <Skeleton className="h-10 w-40" />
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

        {/* List skeleton */}
        <Card className="stat-card border-0 shadow-lg dark:border dark:border-white/5">
          <CardContent className="p-0">
            <div className="p-4">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="flex items-center gap-4 py-3 border-b border-gray-100/50 last:border-0">
                  <Skeleton className="h-4 w-20 shrink-0" />
                  <Skeleton className="h-4 w-24 shrink-0" />
                  <Skeleton className="h-6 w-20 shrink-0" />
                  <Skeleton className="h-4 flex-1" />
                  <Skeleton className="h-8 w-8 shrink-0" />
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

      {/* Header */}
      <PageHeader
        title={isDanish ? 'Finansjournal' : 'Journal Entries'}
        description={isDanish
          ? 'Dobbeltpostering — registrer bilag med debet og kredit'
          : 'Double-entry bookkeeping — record vouchers with debits and credits'}
        action={
          <Button
            onClick={openNewDialog}
            className="bg-[#0d9488] hover:bg-[#0f766e] text-white border border-[#0d9488] font-medium gap-2 transition-all lg:bg-white/20 lg:hover:bg-white/30 lg:border-white/30 lg:backdrop-blur-sm"
          >
            <Plus className="h-4 w-4" />
            {isDanish ? 'Ny postering' : 'New Entry'}
          </Button>
        }
      />

      {/* Summary Stats */}
      {entries.length > 0 && (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Total Entries */}
        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-[#0d9488]/10 flex items-center justify-center">
                <BookOpen className="h-4 w-4 sm:h-5 sm:w-5 text-[#0d9488] dark:text-[#2dd4bf]" />
              </div>
              <Badge className="bg-[#0d9488]/10 text-[#0d9488] dark:bg-[#0d9488]/20 dark:text-[#2dd4bf] text-[10px] sm:text-xs">
                {stats.total}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'I alt' : 'Total'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.total}</p>
          </CardContent>
        </Card>

        {/* Posted */}
        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-green-500/10 flex items-center justify-center">
                <FileCheck className="h-4 w-4 sm:h-5 sm:w-5 text-green-600 dark:text-green-400" />
              </div>
              <Badge className="bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 text-[10px] sm:text-xs">
                {stats.posted}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'Bogførte' : 'Posted'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.posted}</p>
          </CardContent>
        </Card>

        {/* Draft */}
        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-amber-500/10 flex items-center justify-center">
                <FilePen className="h-4 w-4 sm:h-5 sm:w-5 text-amber-600 dark:text-amber-400" />
              </div>
              <Badge className="bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 text-[10px] sm:text-xs">
                {stats.draft}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'Kladder' : 'Drafts'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.draft}</p>
          </CardContent>
        </Card>

        {/* This Month */}
        <Card className="stat-card">
          <CardContent className="p-2.5 sm:p-4">
            <div className="flex items-center justify-between">
              <div className="h-8 w-8 sm:h-10 sm:w-10 rounded-full bg-sky-500/10 flex items-center justify-center">
                <CalendarDays className="h-4 w-4 sm:h-5 sm:w-5 text-sky-600 dark:text-sky-400" />
              </div>
              <Badge className="bg-sky-500/10 text-sky-600 dark:bg-sky-500/20 dark:text-sky-400 text-[10px] sm:text-xs">
                {stats.thisMonth}
              </Badge>
            </div>
            <p className="text-gray-500 dark:text-gray-400 text-[10px] sm:text-xs font-medium mt-1 sm:mt-2">
              {isDanish ? 'Denne måned' : 'This Month'}
            </p>
            <p className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">{stats.thisMonth}</p>
          </CardContent>
        </Card>
      </div>
      )}

      {/* Filter Bar */}
      {entries.length > 0 && (
      <>
      <div className="flex flex-col sm:flex-row gap-2 items-center">
            {/* Search - always visible */}
            <div className="relative flex-1 min-w-[140px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={
                  isDanish
                    ? 'Søg efter beskrivelse, bilagsnr. eller konto...'
                    : 'Search by description, reference, or account...'
                }
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
              />
            </div>

            {/* Filters - mobile dropdown / desktop inline */}
            <MobileFilterDropdown
              activeFilterCount={(statusFilter !== 'ALL' ? 1 : 0) + (dateFrom ? 1 : 0) + (dateTo ? 1 : 0)}
              language={isDanish ? 'da' : 'en'}
              onClearFilters={clearFilters}
            >
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
                <SelectTrigger className="shrink-0 w-auto min-w-[110px] bg-gray-50 dark:bg-white/5 border-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-white dark:bg-[#1a1f1e]" align="end">
                  <SelectItem value="ALL">{isDanish ? 'Alle' : 'All'}</SelectItem>
                  <SelectItem value="DRAFT">{isDanish ? 'Kladde' : 'Draft'}</SelectItem>
                  <SelectItem value="POSTED">{isDanish ? 'Bogført' : 'Posted'}</SelectItem>
                  <SelectItem value="CANCELLED">{isDanish ? 'Annulleret' : 'Cancelled'}</SelectItem>
                </SelectContent>
              </Select>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="shrink-0 w-auto min-w-[125px] bg-gray-50 dark:bg-white/5 border-0"
                aria-label={isDanish ? 'Fra dato' : 'From date'}
              />
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="shrink-0 w-auto min-w-[125px] bg-gray-50 dark:bg-white/5 border-0"
                aria-label={isDanish ? 'Til dato' : 'To date'}
              />
            </MobileFilterDropdown>

            {/* Strict chronological view toggle.
                OFF (default): indbetalinger (-IND) grupperes let indrykket
                under deres faktura — sammenhørende poster holdes sammen.
                ON: strengt kronologisk rækkefølge (poster på deres egen
                datoposition). Prefteringen gemmes i localStorage. */}
            <div
              className="flex items-center gap-2 shrink-0"
              title={
                isDanish
                  ? 'Strengt kronologisk: indbetalinger vises ved deres egen dato i stedet for grupperet under fakturaen'
                  : 'Strict chronological: payments shown at their own date instead of grouped under their invoice'
              }
            >
              <Switch
                id="journal-strict-chronological"
                checked={strictChronological}
                onCheckedChange={toggleStrictChronological}
                aria-label={isDanish ? 'Kronologisk visning' : 'Chronological view'}
              />
              <label
                htmlFor="journal-strict-chronological"
                className="text-xs text-gray-500 dark:text-gray-400 cursor-pointer select-none whitespace-nowrap"
              >
                {isDanish ? 'Kronologisk visning' : 'Chronological view'}
              </label>
            </div>
          </div>

          {/* Results count */}
          <div className="mt-3 text-sm text-gray-500 dark:text-gray-400">
            {isDanish ? 'Viser' : 'Showing'} {filteredEntries.length} {isDanish ? 'af' : 'of'} {entries.length} {isDanish ? 'poster' : 'entries'}
            {hasActiveFilters && (
              <span className="ml-2">
                ({isDanish ? 'filtret' : 'filtered'})
              </span>
            )}
          </div>
      </>
      )}

      {/* Entries List */}
      <Card className="stat-card border-0 shadow-lg dark:border dark:border-white/5">
        <CardContent className="p-0">
          {error ? (
            <div className="text-center py-12 text-red-500 dark:text-red-400">
              <AlertTriangle className="h-12 w-12 mx-auto mb-3 opacity-50" />
              <p className="font-medium">{error}</p>
              <Button
                variant="link"
                onClick={() => fetchEntries()}
                className="text-[#0d9488] mt-2"
              >
                <RotateCcw className="h-4 w-4 mr-1" />
                {isDanish ? 'Prøv igen' : 'Try Again'}
              </Button>
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="empty-state-container">
              <div className="empty-state-illustration">
                <div className="empty-state-icon h-16 w-16 rounded-2xl flex items-center justify-center">
                  <BookOpen className="h-8 w-8 text-[#0d9488] dark:text-[#2dd4bf]" />
                </div>
              </div>
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-1">
                {hasActiveFilters
                  ? (isDanish ? 'Ingen poster fundet' : 'No entries found')
                  : (isDanish ? 'Ingen journalposter endnu' : 'No journal entries yet')}
              </h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4 max-w-sm mx-auto">
                {hasActiveFilters
                  ? (isDanish ? 'Prøv at ændre dine filtre' : 'Try adjusting your filters')
                  : (isDanish
                    ? 'Opret din første journalpost for at komme i gang med dobbeltpostering.'
                    : 'Create your first journal entry to get started with double-entry bookkeeping.')}
              </p>
              {!hasActiveFilters && (
                <Button
                  onClick={openNewDialog}
                  className="bg-[#0d9488] hover:bg-[#0d9488]/90 text-white gap-2"
                >
                  <Plus className="h-4 w-4" />
                  {isDanish ? 'Opret første postering' : 'Create First Entry'}
                </Button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-gray-700/50">
              {groupedEntries.map((group) => {
                // Helper: render a single journal entry in full (header row +
                // expandable lines table). Used for standalone entries AND for
                // each entry inside an expanded cancelled pair.
                const renderEntry = (entry: JournalEntry) => {
                  const isExpanded = expandedIds.has(entry.id);
                  const entryTotalDebit = entry.lines.reduce((s, l) => s + Number(l.debit || 0), 0);
                  const entryTotalCredit = entry.lines.reduce((s, l) => s + Number(l.credit || 0), 0);
                  const isEntryBalanced = Math.abs(entryTotalDebit - entryTotalCredit) < 0.005;
                  const isEntryCancelled = !!entry.cancelled || entry.status === 'CANCELLED';
                  const isReversal = !!entry.reference?.startsWith('REVERSAL-');
                  // R4 fix: detect reversed originals via EITHER the legacy reference-match
                  // (reversedOriginalRefs) OR the new voucherNumber-match
                  // (reversedVoucherNumbers). The voucherNumber path is the one that
                  // actually fires for manual JEs, since their `reference` is null and
                  // the new reversal reference is `REVERSAL-<voucherNumber>`.
                  const isOriginalReversed = !isReversal && (
                    (!!entry.reference && reversedOriginalRefs.has(entry.reference)) ||
                    (!!entry.voucherNumber && reversedVoucherNumbers.has(entry.voucherNumber))
                  );
                  const isDimmed = isEntryCancelled || isReversal || isOriginalReversed;

                  return (
                    <div key={entry.id} className={isDimmed ? 'opacity-75 bg-gray-50/50 dark:bg-gray-800/30' : ''}>
                      {/* Entry Header Row */}
                      <div
                        className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 p-4 table-row-teal-hover transition-colors cursor-pointer"
                        onClick={() => toggleExpand(entry.id)}
                      >
                        {/* Expand Toggle */}
                        <button className="shrink-0 p-0.5 hover:bg-gray-200 dark:hover:bg-gray-600 rounded transition-colors" aria-label="Toggle">
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4 text-gray-400" />
                          ) : (
                            <ChevronRight className="h-4 w-4 text-gray-400" />
                          )}
                        </button>

                        {/* Date */}
                        <span className={`text-sm font-medium shrink-0 min-w-[90px] ${isDimmed ? 'text-gray-500 dark:text-gray-400' : 'text-gray-900 dark:text-white'}`}>
                          {formatDateStr(entry.date, language)}
                        </span>

                        {/* Reference (eksternt bilagsnr / leverandørfaktura-nr) */}
                        {entry.reference && (
                          <Badge variant="outline" className={`text-xs font-mono bg-gray-50 dark:bg-white/5 shrink-0 ${isDimmed ? 'text-gray-500 dark:text-gray-400' : 'text-gray-600 dark:text-gray-300'}`}>
                            {formatReferenceForDisplay(entry.reference, language)}
                          </Badge>
                        )}

                        {/* Description */}
                        <span className={`text-sm flex-1 truncate min-w-0 ${isDimmed ? 'text-gray-500 dark:text-gray-400' : 'text-gray-700 dark:text-gray-300'}`}>
                          {entry.description}
                        </span>

                        {/* Bogført af (booked by) — R5 fix + H4 fix. Viser initialer/navn for
                            den bruger der oprettede/bogførte posteringen. H4 fix (BEK 811):
                            businessName (virksomhedsnavnet) bruges ALDRIG som identifikator.
                            Initialer er systemtildelte (server-fallback via deriveInitials). */}
                        {entry.user && (
                          <span className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1 shrink-0">
                            <UserCircle className="h-3 w-3" />
                            <span className="hidden sm:inline">{isDanish ? 'Bogført af' : 'Booked by'}:</span>
                            <span className="font-medium">
                              {entry.user.initials || entry.user.displayName || entry.user.email?.split('@')[0] || (isDanish ? 'Ukendt' : 'Unknown')}
                            </span>
                          </span>
                        )}

                        {/* Reversal Badge */}
                        {isReversal && (
                          <Badge variant="outline" className="text-[10px] sm:text-xs font-medium shrink-0 bg-orange-500/10 text-orange-600 dark:bg-orange-500/20 dark:text-orange-400 border-orange-500/20 gap-1">
                            <RotateCcw className="h-3 w-3" />
                            {isDanish ? 'Modpostering' : 'Reversal'}
                          </Badge>
                        )}

                        {/* Original Reversed Badge — shown on the parent entry that was cancelled */}
                        {isOriginalReversed && (
                          <Badge variant="outline" className="text-[10px] sm:text-xs font-medium shrink-0 bg-red-500/10 text-red-500 dark:bg-red-500/20 dark:text-red-400 border-red-500/20 gap-1">
                            <XCircle className="h-3 w-3" />
                            {isDanish ? 'Annulleret' : 'Cancelled'}
                          </Badge>
                        )}

                        {/* Status Badge */}
                        <Badge
                          variant="outline"
                          className={`text-[10px] sm:text-xs font-medium shrink-0 ${getStatusBadgeStyle(entry.status)}`}
                        >
                          {getStatusLabel(entry.status, isDanish)}
                        </Badge>

                        {/* Reconciliation Status Badge — Afstemt / Uafstemt
                            (based on actual bank statement matching via bankMatches).
                            Reconciliation is independent of payment status. */}
                        {entry.status === 'POSTED' && !isEntryCancelled && (() => {
                          const isReconciled = entry.lines.some(
                            (line) => line.bankMatches && line.bankMatches.length > 0
                          );
                          return (
                            <Badge
                              variant="outline"
                              className={isReconciled
                                ? "text-[10px] sm:text-xs font-medium shrink-0 bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 border-green-500/20 gap-1"
                                : "text-[10px] sm:text-xs font-medium shrink-0 bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 border-amber-500/20 gap-1"
                              }
                              title={isReconciled
                                ? (isDanish ? 'Afstemt med bank' : 'Matched to bank')
                                : (isDanish ? 'Ikke afstemt med bank' : 'Not matched to bank')
                              }
                            >
                              {isReconciled
                                ? (isDanish ? 'Afstemt' : 'Matched')
                                : (isDanish ? 'Uafstemt' : 'Unmatched')
                              }
                            </Badge>
                          );
                        })()}

                        {/* Payment Status Badge — Udlignet / Betalt / Ubetalt
                            Payment status is separate from reconciliation.
                            - Credit note settlement counts as a special "paid" (Udlignet)
                            - isPaid (from backend) = a payment JE ({ref}-IND) exists
                            - Reconciliation (bankMatches) is a separate badge above */}
                        {entry.status === 'POSTED' && !isEntryCancelled && (() => {
                          // Credit note settlement: hvis fakturaen er fuldt dækket af
                          // kreditnotaer (eller denne kreditnota fuldt dækker dens
                          // oprindelige faktura), vises "Udlignet" badge — det er en
                          // særlig form for "Betalt" hvor tilgodehavende er neutraliseret
                          // af en kreditnota i stedet for en bankbetaling.
                          if (entry.isSettledByCreditNote) {
                            return (
                              <Badge variant="outline" className="text-[10px] sm:text-xs font-medium shrink-0 bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 border-green-500/20 gap-1" title={isDanish ? 'Udlignet af kreditnota' : 'Settled by credit note'}>
                                <CheckCircle2 className="h-3 w-3" />
                                {isDanish ? 'Udlignet' : 'Settled'}
                              </Badge>
                            );
                          }
                          // Payment status comes from the backend's isPaid flag, which
                          // is true when a payment JE ({invoiceNumber}-IND) exists for
                          // this revenue JE. This is independent of bank reconciliation.
                          return entry.isPaid ? (
                            <Badge variant="outline" className="text-[10px] sm:text-xs font-medium shrink-0 bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 border-green-500/20 gap-1" title={isDanish ? 'Betalt (betaling bogført)' : 'Paid (payment booked)'}>
                              <CheckCircle2 className="h-3 w-3" />
                              {isDanish ? 'Betalt' : 'Paid'}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] sm:text-xs font-medium shrink-0 bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 border-amber-500/20 gap-1" title={isDanish ? 'Ubetalt' : 'Unpaid'}>
                              {isDanish ? 'Ubetalt' : 'Unpaid'}
                            </Badge>
                          );
                        })()}

                        {/* Balance Indicator + Foreign Currency Info */}
                        <div className="flex items-center gap-1.5 text-xs shrink-0">
                          {isEntryBalanced ? (
                            <CheckCircle2 className="h-4 w-4 text-green-500" />
                          ) : (
                            <AlertTriangle className="h-4 w-4 text-red-500" />
                          )}
                          <span className="hidden sm:inline text-gray-500 dark:text-gray-400">
                            {formatCurrencyValue(entryTotalDebit, language)} kr
                          </span>
                          {entry.currency && entry.currency !== 'DKK' && entry.exchangeRate && (
                            <Badge variant="outline" className="hidden sm:inline-flex text-[10px] font-mono bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-500/20 gap-0.5">
                              {getCurrencySymbol(entry.currency)}
                              <span className="text-blue-500 dark:text-blue-400/70">@</span>
                              {Number(entry.exchangeRate).toFixed(4)}
                            </Badge>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                          {entry.status === 'DRAFT' && (
                            <>
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => openEditDialog(entry)}
                                      className="text-gray-400 hover:text-[#0d9488] dark:hover:text-[#2dd4bf] h-8 w-8 p-0"
                                    >
                                      <Pencil className="h-4 w-4" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{isDanish ? 'Rediger' : 'Edit'}</p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>

                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => handlePostEntry(entry)}
                                      className="text-gray-400 hover:text-green-600 dark:hover:text-green-400 h-8 w-8 p-0"
                                    >
                                      <CheckCircle2 className="h-4 w-4" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{isDanish ? 'Bogfør' : 'Post'}</p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>

                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setCancelTarget(entry)}
                                      className="text-gray-400 hover:text-red-500 h-8 w-8 p-0"
                                    >
                                      <Trash2 className="h-4 w-4" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{isDanish ? 'Annuller postering' : 'Cancel Entry'}</p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            </>
                          )}

                          {/* Modpostering (reversal) — only for POSTED entries that
                              are not already cancelled/reversed. Per bogføringsloven
                              §10-12 a POSTED entry cannot be deleted; it must be
                              neutralised by a counter-entry that swaps debit/credit.
                              R4 fix: knappen har nu en synlig tekstlabel ("Modpostering"
                              / "Reverse") ved siden af ikonet, så den er nemmere at
                              opdage — før var den kun et ikon (RotateCcw). */}
                          {entry.status === 'POSTED' && !isEntryCancelled && !isReversal && !isOriginalReversed && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setReverseTarget(entry)}
                                    className="text-orange-600 hover:text-orange-700 hover:bg-orange-50 dark:text-orange-400 dark:hover:text-orange-300 dark:hover:bg-orange-950/20 gap-1.5 h-8 px-2"
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                    <span className="hidden sm:inline">{isDanish ? 'Modpostering' : 'Reverse'}</span>
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>{isDanish ? 'Modpostering (annuller bogført)' : 'Reverse (cancel posted)'}</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          )}
                        </div>
                      </div>

                      {/* Expanded Lines */}
                      {isExpanded && (
                        <div className="px-4 pb-4 sm:px-14 journal-entry-expand">
                          {/* Metadata strip — "Bogført af" + bilagsnummer, shown above the
                              lines table when expanded. R5 fix: viser hvem der bogførte
                              posteringen, samt det fortløbende bilagsnummer (= transaktionsnummer). */}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-2 text-xs text-gray-500 dark:text-gray-400">
                            {entry.user && (
                              <span className="flex items-center gap-1">
                                <UserCircle className="h-3.5 w-3.5" />
                                {isDanish ? 'Bogført af' : 'Booked by'}:{' '}
                                <span className="font-medium text-gray-700 dark:text-gray-300">
                                  {entry.user.initials || entry.user.displayName || entry.user.email?.split('@')[0] || (isDanish ? 'Ukendt' : 'Unknown')}
                                </span>
                              </span>
                            )}
                            {entry.voucherNumber && entry.status === 'POSTED' && (
                              <span className="flex items-center gap-1" title={isDanish ? 'Fortløbende bilagsnummer (= transaktionsnummer)' : 'Sequential voucher number (= transaction number)'}>
                                <FileText className="h-3.5 w-3.5" />
                                {isDanish ? 'Bilagsnr.' : 'Voucher no.'}:{' '}
                                <span className="font-mono font-medium text-gray-700 dark:text-gray-300">
                                  {entry.voucherNumber}
                                </span>
                              </span>
                            )}
                          </div>

                          <div className="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                            {/* Table Header — inkluderer subtilt bilagsnummer i højre hjørne (hvor pilen peger på screenshot) */}
                            <div className="relative grid grid-cols-12 gap-2 px-3 py-2 bg-gray-50/50 dark:bg-white/5 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                              <div className="col-span-4 sm:col-span-5">
                                {isDanish ? 'Konto' : 'Account'}
                              </div>
                              <div className="col-span-3 sm:col-span-2 text-right">
                                {isDanish ? 'Debet' : 'Debit'}
                              </div>
                              <div className="col-span-3 sm:col-span-2 text-right">
                                {isDanish ? 'Kredit' : 'Credit'}
                              </div>
                              <div className="col-span-2 sm:col-span-3 hidden sm:block">
                                {isDanish ? 'Beskrivelse' : 'Description'}
                              </div>
                              {/* Subtilt bilagsnummer i tabellens header-højre-hjørne — kun for POSTED entries.
                                  Ikke en Badge (for subtilt, som brugeren ønskede), bare en lille grå tekst. */}
                              {entry.voucherNumber && entry.status === 'POSTED' && (
                                <span
                                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-gray-400 dark:text-gray-500 normal-case tracking-normal font-normal lowercase"
                                  title={isDanish ? 'Fortløbende bilagsnummer' : 'Sequential voucher number'}
                                >
                                  {isDanish ? 'bilag' : 'voucher'} {entry.voucherNumber}
                                </span>
                              )}
                            </div>

                            {/* Foreign currency info banner */}
                            {entry.currency && entry.currency !== 'DKK' && entry.exchangeRate && isExpanded && (
                              <div className="col-span-12 px-3 py-1.5 bg-blue-50/50 dark:bg-blue-500/5 border-b border-blue-100 dark:border-blue-500/10">
                                <span className="text-[11px] text-blue-600 dark:text-blue-400">
                                  {isDanish ? 'Konverteret fra' : 'Converted from'} {entry.currency} (kurs: {Number(entry.exchangeRate).toFixed(4)}) — {isDanish ? 'beløb i DKK' : 'amounts in DKK'}
                                </span>
                              </div>
                            )}

                            {/* Lines */}
                            {entry.lines.map((line, idx) => (
                              <div
                                key={line.id || idx}
                                className={`grid grid-cols-12 gap-2 px-3 py-2 text-sm border-t border-gray-100/50 dark:border-gray-800`}
                              >
                                {/* Account */}
                                <div className="col-span-4 sm:col-span-5">
                                  <span className={isDimmed ? 'font-medium text-gray-400 dark:text-gray-500' : 'font-medium text-gray-900 dark:text-white'}>
                                    {line.account?.number || '—'}
                                  </span>
                                  <span className="text-gray-500 dark:text-gray-400 ml-1.5 text-xs">
                                    {line.account?.name || ''}
                                  </span>
                                </div>
                                {/* Debit */}
                                <div className={isDimmed ? 'col-span-3 sm:col-span-2 text-right font-mono text-gray-400 dark:text-gray-500' : 'col-span-3 sm:col-span-2 text-right font-mono text-gray-900 dark:text-white'}>
                                  {line.debit ? formatCurrencyValue(Number(line.debit), language) : ''}
                                </div>
                                {/* Credit */}
                                <div className={isDimmed ? 'col-span-3 sm:col-span-2 text-right font-mono text-gray-400 dark:text-gray-500' : 'col-span-3 sm:col-span-2 text-right font-mono text-gray-900 dark:text-white'}>
                                  {line.credit ? formatCurrencyValue(Number(line.credit), language) : ''}
                                </div>
                                {/* Description + VAT Code */}
                                <div className="col-span-2 sm:col-span-3 text-xs text-gray-500 dark:text-gray-400 hidden sm:flex items-center gap-1.5 truncate">
                                  {line.vatCode && line.vatCode !== 'NONE' && (
                                    <span className="shrink-0 inline-flex items-center justify-center min-w-[1.75rem] px-1 py-0.5 rounded text-[9px] font-bold tracking-wide bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300 border border-teal-200 dark:border-teal-800 leading-none">
                                      {line.vatCode}
                                    </span>
                                  )}
                                  <span className="truncate">{line.description || ''}</span>
                                </div>
                              </div>
                            ))}

                            {/* Totals */}
                            <div className={`grid grid-cols-12 gap-2 px-3 py-2 bg-gray-50/30 dark:bg-white/5 border-t border-gray-200 dark:border-gray-700 font-semibold text-sm`}>
                              <div className="col-span-4 sm:col-span-5 text-gray-700 dark:text-gray-300">
                                {isDanish ? 'I alt' : 'Total'}
                              </div>
                              <div className={isDimmed ? 'col-span-3 sm:col-span-2 text-right font-mono text-gray-400 dark:text-gray-500' : 'col-span-3 sm:col-span-2 text-right font-mono text-gray-900 dark:text-white'}>
                                {entryTotalDebit > 0 ? formatCurrencyValue(entryTotalDebit, language) : ''}
                              </div>
                              <div className={isDimmed ? 'col-span-3 sm:col-span-2 text-right font-mono text-gray-400 dark:text-gray-500' : 'col-span-3 sm:col-span-2 text-right font-mono text-gray-900 dark:text-white'}>
                                {entryTotalCredit > 0 ? formatCurrencyValue(entryTotalCredit, language) : ''}
                              </div>
                              <div className="col-span-2 sm:col-span-3 hidden sm:flex items-center justify-end gap-1">
                                {isEntryBalanced ? (
                                  <span className="text-green-600 dark:text-green-400 text-xs flex items-center gap-1">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    {isDanish ? 'I balance' : 'Balanced'}
                                  </span>
                                ) : (
                                  <span className="text-red-500 text-xs flex items-center gap-1">
                                    <XCircle className="h-3.5 w-3.5" />
                                    {isDanish ? 'Ikke i balance' : 'Not balanced'}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Cancel reason — shown inside the collapsible field when expanded */}
                          {entry.cancelled && entry.cancelReason && isExpanded && (
                            <div className="mt-2 flex items-start gap-2 text-xs text-red-500 dark:text-red-400 bg-red-50 dark:bg-red-500/5 rounded-lg p-2.5">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                              <span>
                                {isDanish ? 'Annulleringsårsag: ' : 'Cancel reason: '}
                                {translateSystemReason(entry.cancelReason, isDanish ? 'da' : 'en')}
                              </span>
                            </div>
                          )}

                          {/* Reversal note — shown inside the collapsible field when expanded.
                              H3 fix: peger på originalens bilagsnummer (krydsreference).
                          */}
                          {isReversal && isExpanded && (() => {
                            const origVoucher = originalVoucherByReversalId.get(entry.id);
                            return (
                              <div className="mt-2 flex items-start gap-2 text-xs text-orange-600 dark:text-orange-400 bg-orange-50 dark:bg-orange-500/5 rounded-lg p-2.5">
                                <RotateCcw className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                                <span>
                                  {origVoucher
                                    ? (isDanish
                                      ? `Modpostering af Bilag ${origVoucher} — denne journalpost neutraliserer den annullerede postering (bogføringsloven §10-12)`
                                      : `Reversal of voucher ${origVoucher} — this journal entry neutralises the cancelled entry (Bookkeeping Act §10-12)`)
                                    : (isDanish
                                      ? 'Modpostering — denne journalpost neutraliserer en annulleret postering (bogføringsloven §10-12)'
                                      : 'Reversal entry — this journal entry neutralises a cancelled entry (Bookkeeping Act §10-12)')}
                                </span>
                              </div>
                            );
                          })()}

                          {/* Original reversed note — shown on the parent entry that was cancelled.
                              H3 fix: krydsreferencen til modposteringens bilagsnummer vises
                              explicit så sporbarheden original ↔ modpostering er synlig på
                              selve bilaget (ikke kun via parringen i listen). */}
                          {isOriginalReversed && isExpanded && (() => {
                            const reversalVoucher = entry.voucherNumber
                              ? reversalByOriginalVoucher.get(entry.voucherNumber)?.voucherNumber
                              : undefined;
                            return (
                              <div className="mt-2 flex items-start gap-2 text-xs text-red-500 dark:text-red-400 bg-red-50 dark:bg-red-500/5 rounded-lg p-2.5">
                                <XCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                                <span>
                                  {reversalVoucher
                                    ? (isDanish
                                      ? `Denne postering er annulleret — modposteret som Bilag ${reversalVoucher} (bogføringsloven §10-12)`
                                      : `This entry has been cancelled — reversed as voucher ${reversalVoucher} (Bookkeeping Act §10-12)`)
                                    : (isDanish
                                      ? 'Denne postering er annulleret — en modpostering har neutraliseret den (bogføringsloven §10-12)'
                                      : 'This entry has been cancelled — a reversal entry has neutralised it (Bookkeeping Act §10-12)')}
                                </span>
                              </div>
                            );
          })()}
                        </div>
                      )}
                    </div>
                  );
                };

                // ── Cancelled pair: render as a single collapsed row ──
                if (group.isCancelledPair && group.original && group.reversal) {
                  const isPairExpanded = expandedPairs.has(group.key);
                  const orig = group.original;
                  return (
                    <div key={group.key} className="opacity-75 bg-gray-50/50 dark:bg-gray-800/30">
                      {/* Collapsed summary row */}
                      <div
                        className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 p-4 table-row-teal-hover transition-colors cursor-pointer"
                        onClick={() => togglePair(group.key)}
                      >
                        <button className="shrink-0 p-0.5 hover:bg-gray-200 dark:hover:bg-gray-600 rounded transition-colors" aria-label="Toggle pair">
                          {isPairExpanded ? (
                            <ChevronDown className="h-4 w-4 text-gray-400" />
                          ) : (
                            <ChevronRight className="h-4 w-4 text-gray-400" />
                          )}
                        </button>
                        {/* Dimmed like the journal's other cancelled rows —
                            greyed text + red Annulleret badge + "netto 0"
                            carry the state; line-through was removed as
                            redundant visual noise. */}
                        <span className="text-sm font-medium shrink-0 min-w-[90px] text-gray-500 dark:text-gray-400">
                          {formatDateStr(orig.date, language)}
                        </span>
                        {orig.reference && (
                          <Badge variant="outline" className="text-xs font-mono bg-gray-50 dark:bg-white/5 shrink-0 text-gray-500 dark:text-gray-400">
                            {formatReferenceForDisplay(orig.reference, language)}
                          </Badge>
                        )}
                        <span className="text-sm flex-1 truncate min-w-0 text-gray-500 dark:text-gray-400">
                          {orig.description}
                        </span>
                        <Badge variant="outline" className="text-[10px] sm:text-xs font-medium shrink-0 bg-red-500/10 text-red-500 dark:bg-red-500/20 dark:text-red-400 border-red-500/20 gap-1">
                          <XCircle className="h-3 w-3" />
                          {isDanish ? 'Annulleret' : 'Cancelled'}
                        </Badge>
                        {/* H3 fix: krydsreferencer i den kollapsede par-række —
                            brugeren ser hvilke bilagsnumre parret består af. */}
                        <span className="text-xs text-gray-500 dark:text-gray-400 shrink-0">
                          {isDanish ? '2 poster · netto 0' : '2 entries · net 0'}
                          {orig.voucherNumber && group.reversal.voucherNumber && (
                            <span className="ml-1.5 font-mono">
                              · {isDanish ? 'bilag' : 'vouchers'} {orig.voucherNumber}+{group.reversal.voucherNumber}
                            </span>
                          )}
                        </span>
                        <span className="text-sm font-semibold tabular-nums text-gray-500 dark:text-gray-400 shrink-0">
                          {isDanish ? '0,00 kr' : '0.00 kr'}
                        </span>
                      </div>
                      {/* Expanded: show both original + reversal in full */}
                      {isPairExpanded && (
                        <div className="border-t border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700/50">
                          {renderEntry(group.original)}
                          {renderEntry(group.reversal)}
                        </div>
                      )}
                    </div>
                  );
                }

                // ── Standalone entry ──
                if (group.standalone) {
                  // Strict chronological mode: flat list — every entry
                  // renders at its own date position (no nesting).
                  if (strictChronological) {
                    return renderEntry(group.standalone);
                  }
                  // Grouped mode: a payment whose parent invoice is visible
                  // renders UNDER the parent — skip it here (it is emitted
                  // with its parent's group below).
                  if (indChildEntryIds.has(group.standalone.id)) return null;
                  // Parent invoice with payment(s): render the invoice +
                  // its IND children indented beneath it.
                  //
                  // Child design (per the owner's spec):
                  //   • a horizontal divider between parent and child(ren),
                  //     indented so its left edge aligns VERTICALLY with the
                  //     start of the parent's date column (desktop:
                  //     p-4 16px + chevron 20px + gap-4 16px = 52px; mobile
                  //     flex-col: the date starts at the row's content edge)
                  //   • NO connector line — the child row's indent
                  //     (chevron begins at the divider's left edge on
                  //     desktop: ml-9 36px + p-4 16px = 52px) + the indented
                  //     divider carry the hierarchy
                  const indChildren = group.standalone.reference
                    ? indChildrenMap.get(group.standalone.reference) ?? []
                    : [];
                  if (indChildren.length > 0) {
                    return (
                      <div key={`indgrp-${group.standalone.id}`}>
                        {renderEntry(group.standalone)}
                        {indChildren.map((child) => (
                          <div key={`ind-${child.id}`}>
                            {/* Horizontal divider between parent and child —
                                indented to the parent's date start. Same
                                hairline weight as the journal's other entry
                                dividers (divide-gray-100). */}
                            <div className="ml-4 sm:ml-[52px] border-t border-gray-100 dark:border-gray-700/50" />
                            {/* Child row — indented; on desktop its chevron
                                starts exactly at the divider's left edge */}
                            <div className="ml-6 sm:ml-9">{renderEntry(child)}</div>
                          </div>
                        ))}
                      </div>
                    );
                  }
                  return renderEntry(group.standalone);
                }

                return null;
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ─── New/Edit Journal Entry Dialog ───────────────────────────────── */}
      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) { if (!editingEntry) clearJournalDraft(); closeDialog(); } }}>
        <DialogContent className="bg-white dark:bg-[#1a1f1e] max-w-4xl max-h-[90vh] overflow-hidden flex flex-col" {...journalGuard.dialogProps}>
          <DialogHeader>
            <DialogTitle className="dark:text-white flex items-center justify-between gap-2 text-xl">
              <div className="flex items-center gap-2">
                <div className="h-9 w-9 rounded-xl bg-[#0d9488]/10 flex items-center justify-center shrink-0">
                  <FileText className="h-5 w-5 text-[#0d9488] dark:text-[#2dd4bf]" />
                </div>
                {editingEntry
                  ? (isDanish ? 'Rediger journalpost' : 'Edit Journal Entry')
                  : (isDanish ? 'Ny journalpost' : 'New Journal Entry')}
              </div>
              {!editingEntry && (
                <ClearFormButton
                  size="xs"
                  label={isDanish ? 'Ryd formular' : 'Clear form'}
                  isDirty={isJournalDirty}
                  onClear={() => {
                    const todayStr = new Date().toISOString().split('T')[0];
                    setFormDate(todayStr);
                    setFormDescription('');
                    setFormReference('');
                    setFormProjectId(null);
                    setFormLines([createEmptyLine(), createEmptyLine()]);
                    setFormCurrency('DKK');
                    setFormExchangeRate('');
                    setRateDate(null);
                    exchangeRateManualRef.current = false;
                    clearJournalDraft();
                  }}
                />
              )}
            </DialogTitle>
            <DialogDescription className="dark:text-gray-400">
              {isDanish
                ? 'Opret en dobbeltpostering med mindst to linjer. Total debet skal være lig med total kredit.'
                : 'Create a double-entry posting with at least two lines. Total debit must equal total credit.'}
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto -mx-6 px-6">
            <div className="space-y-4 py-4">
              {/* Form Header Fields — clean 2-row layout */}
              {/* Row 1: Dato + Eksternt bilagsnr. + Næste bilagsnr. (3 cols) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {/* Date */}
                <div className="space-y-1.5">
                  <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {isDanish ? 'Dato' : 'Date'} <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    type="date"
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    className="bg-gray-50 dark:bg-white/5"
                  />
                </div>

                {/* Reference / eksternt bilagsnr. — helper text moved to tooltip */}
                <div className="space-y-1.5">
                  <Label className="text-sm font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1">
                    {isDanish ? 'Ref.' : 'Ref.'}
                    <span className="text-gray-400 dark:text-gray-500 text-xs font-normal">({isDanish ? 'valgfrit' : 'optional'})</span>
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button type="button" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 cursor-help">
                            <Info className="h-3 w-3" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="top" className="max-w-xs">
                          <p className="text-xs">
                            {isDanish
                              ? 'Din egen reference til posteringen, f.eks. leverandørfaktura-nummer eller ordrenr.'
                              : 'Your own reference for this entry, e.g. supplier invoice number or order no.'}
                          </p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </Label>
                  <Input
                    value={formReference}
                    onChange={(e) => setFormReference(e.target.value)}
                    placeholder={isDanish ? 'KE-001' : 'KE-001'}
                    className="bg-gray-50 dark:bg-white/5"
                  />
                </div>

                {/* Næste bilagsnummer preview */}
                {nextVoucherPreview && !editingEntry ? (
                  <div className="space-y-1.5">
                    <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {isDanish ? 'Næste bilagsnr.' : 'Next voucher no.'}
                    </Label>
                    <div className="px-3 py-2 rounded-md bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/5">
                      <span className="text-sm text-gray-600 dark:text-gray-300 font-medium">
                        {nextVoucherPreview}
                      </span>
                      <span className="ml-2 text-[10px] text-gray-400 dark:text-gray-500">
                        {isDanish ? '(auto)' : '(auto)'}
                      </span>
                    </div>
                  </div>
                ) : (
                  /* Placeholder when no preview — keeps grid stable */
                  <div className="space-y-1.5 invisible hidden sm:block">
                    <Label className="text-sm font-medium">&nbsp;</Label>
                    <div className="h-9" />
                  </div>
                )}
              </div>

              {/* Row 2: Beskrivelse (full width) */}
              <div className="space-y-1.5">
                <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  {isDanish ? 'Beskrivelse' : 'Description'} <span className="text-red-500">*</span>
                </Label>
                <Input
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder={isDanish ? 'f.eks. Betaling til leverandør' : 'e.g. Payment to supplier'}
                  className="bg-gray-50 dark:bg-white/5"
                />
              </div>

              {/* ── Currency + Exchange rate ──
                  Mirrors the transaction (purchase) form: a currency picker
                  + auto-fetched exchange rate. DKK is the base currency and
                  never carries a rate; for any other currency we hit the ECB
                  endpoint and let the user override the prefilled value. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {isDanish ? 'Valuta' : 'Currency'}
                  </Label>
                  <Select
                    value={formCurrency}
                    onValueChange={(val) => {
                      setFormCurrency(val);
                      if (val === 'DKK') {
                        setFormExchangeRate('');
                        setRateDate(null);
                      } else {
                        fetchExchangeRate(val);
                      }
                    }}
                  >
                    <SelectTrigger className="bg-gray-50 dark:bg-white/5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-white dark:bg-[#1a1f1e]">
                      {CURRENCIES.map((c) => (
                        <SelectItem key={c} value={c}>{c}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {formCurrency !== 'DKK' && (
                  <div className="space-y-1.5">
                    <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {isDanish ? 'Kurs' : 'Exchange rate'} ({formCurrency} → DKK)
                      {rateLoading && <Loader2 className="inline h-3 w-3 ml-1.5 animate-spin text-[#0d9488]" />}
                    </Label>
                    <Input
                      type="number"
                      step="0.0001"
                      min="0"
                      placeholder={rateLoading ? (isDanish ? 'Henter kurs…' : 'Fetching rate…') : '0.0000'}
                      value={formExchangeRate}
                      onChange={(e) => {
                        setFormExchangeRate(e.target.value);
                        exchangeRateManualRef.current = true;
                      }}
                      onBlur={(e) => {
                        const v = parseFloat(e.target.value);
                        if (!isNaN(v)) setFormExchangeRate(String(Math.round(v * 10000) / 10000));
                      }}
                      className="bg-gray-50 dark:bg-white/5"
                    />
                    {rateDate && !exchangeRateManualRef.current && (
                      <p className="text-[10px] text-gray-400 dark:text-gray-500 flex items-center gap-1">
                        <Info className="h-3 w-3" />
                        {isDanish ? `Kurs fra ECB reference: ${rateDate}` : `Rate from ECB reference: ${rateDate}`}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Project selector - applies to all lines */}
              <div className="space-y-1.5">
                <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  {isDanish ? 'Projekt' : 'Project'}
                  <span className="text-gray-400 dark:text-gray-500 ml-1">({isDanish ? 'valgfrit, gælder alle linjer' : 'optional, applies to all lines'})</span>
                </Label>
                <ProjectSelector
                  value={formProjectId || undefined}
                  onChange={setFormProjectId}
                  companyId={user.activeCompanyId || ''}
                />
              </div>

              <Separator className="dark:bg-gray-800" />

              {/* Lines Header */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ArrowRightLeft className="h-4 w-4 text-[#0d9488]" />
                  <span className="text-sm font-semibold text-gray-900 dark:text-white">
                    {isDanish ? 'Posteringslinjer' : 'Entry Lines'}
                  </span>
                  <Badge variant="outline" className="text-xs font-normal">
                    {formLines.length} {isDanish ? (formLines.length === 1 ? 'linje' : 'linjer') : (formLines.length === 1 ? 'line' : 'lines')}
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={addLine}
                  className="gap-1 text-[#0d9488] border-[#0d9488]/20 hover:bg-[#0d9488]/5 dark:border-[#0d9488]/30 dark:text-[#2dd4bf]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {isDanish ? 'Tilføj linje' : 'Add Line'}
                </Button>
              </div>

              {/* Double-entry info box */}
              <div className="flex items-start gap-2 text-xs text-gray-500 dark:text-gray-400 bg-[#0d9488]/5 dark:bg-[#0d9488]/10 rounded-lg p-2.5 border border-[#0d9488]/10 dark:border-[#0d9488]/20">
                <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#0d9488] dark:text-[#2dd4bf]" />
                <p>
                  {isDanish
                    ? 'Hver linje skal have enten debet eller kredit (ikke begge). Mindst to linjer er påkrævet, og total debet skal være lig med total kredit.'
                    : 'Each line should have either debit or credit (not both). At least two lines are required, and total debit must equal total credit.'}
                </p>
              </div>

              {/* Lines */}
              <div className="space-y-2">
                {/* Desktop header — wider amounts + text columns.
                    H7 fix: moms-kolonne tilføjet (m. momskode pr. linje). */}
                <div className="hidden sm:grid grid-cols-12 gap-2 px-3 py-1.5 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider bg-gray-50/50 dark:bg-white/5 rounded-md">
                  <div className="col-span-3">
                    {isDanish ? 'Konto' : 'Account'} <span className="text-red-500">*</span>
                  </div>
                  <div className="col-span-2 text-right">
                    {isDanish ? 'Debet' : 'Debit'}
                  </div>
                  <div className="col-span-2 text-right">
                    {isDanish ? 'Kredit' : 'Credit'}
                  </div>
                  <div className="col-span-2">
                    {isDanish ? 'Moms' : 'VAT'}
                  </div>
                  <div className="col-span-2">
                    {isDanish ? 'Tekst' : 'Note'}
                  </div>
                  <div className="col-span-1" />
                </div>

                {formLines.map((line, idx) => {
                  const hasBoth = line.debit && parseFloat(line.debit) > 0 && line.credit && parseFloat(line.credit) > 0;
                  return (
                    <div
                      key={line._key}
                      className={`grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-2 p-2 sm:p-0 rounded-lg sm:rounded-none transition-colors ${
                        hasBoth
                          ? 'bg-amber-50 dark:bg-amber-500/5 border border-amber-200 dark:border-amber-500/20'
                          : 'bg-gray-50 dark:bg-white/5 sm:bg-transparent sm:dark:bg-transparent'
                      }`}
                    >
                      {/* Account Select */}
                      <div className="sm:col-span-3 sm:px-1 min-w-0">
                        {idx === 0 && (
                          <Label className="sm:hidden text-[10px] text-gray-500 dark:text-gray-400 mb-0.5 block">
                            {isDanish ? 'Konto' : 'Account'} <span className="text-red-500">*</span>
                          </Label>
                        )}
                        <Select
                          value={line.accountId}
                          onValueChange={(v) => updateLine(line._key, 'accountId', v)}
                        >
                          <SelectTrigger className="bg-white dark:bg-[#1a1f1e] text-sm h-9">
                            <SelectValue placeholder={accountsLoading
                              ? (isDanish ? 'Indlæser...' : 'Loading...')
                              : (isDanish ? 'Vælg konto...' : 'Select account...')
                            } />
                          </SelectTrigger>
                          <SelectContent className="bg-white dark:bg-[#1a1f1e] max-h-60">
                            {accounts.map((acc) => (
                              <SelectItem key={acc.id} value={acc.id}>
                                <span className="font-mono text-xs mr-2 text-gray-500 dark:text-gray-400">{acc.number}</span>
                                {acc.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {/* Konteringsvejledning — vises når kontoen har en postingGuide */}
                        {(() => {
                          const selectedAccount = accounts.find(a => a.id === line.accountId);
                          if (selectedAccount?.postingGuide) {
                            return (
                              <div className="mt-1 px-2 py-1.5 rounded-md bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-800/30 flex items-start gap-1.5">
                                <Lightbulb className="h-3 w-3 text-amber-500 shrink-0 mt-0.5" />
                                <p className="text-[10px] text-amber-700 dark:text-amber-400 leading-tight">
                                  {selectedAccount.postingGuide}
                                </p>
                              </div>
                            );
                          }
                          return null;
                        })()}
                      </div>

                      {/* Debit */}
                      <div className="sm:col-span-2 sm:px-1 min-w-0">
                        {idx === 0 && (
                          <Label className="sm:hidden text-[10px] text-gray-500 dark:text-gray-400 mb-0.5 block">
                            {isDanish ? 'Debet' : 'Debit'}
                          </Label>
                        )}
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.debit}
                          onChange={(e) => updateLine(line._key, 'debit', e.target.value)}
                          placeholder="0,00"
                          className="bg-white dark:bg-[#1a1f1e] text-sm h-9 text-right font-mono"
                        />
                        {/* H2 fix: live DKK-omregning pr. linje */}
                        {(() => {
                          const dkk = toDKK(line.debit);
                          if (dkk === null || !(parseFloat(line.debit) > 0)) return null;
                          return (
                            <p className="mt-0.5 text-[10px] text-gray-500 dark:text-gray-400 text-right font-mono">
                              ≈ {formatCurrencyValue(dkk, language)} kr
                            </p>
                          );
                        })()}
                      </div>

                      {/* Credit */}
                      <div className="sm:col-span-2 sm:px-1 min-w-0">
                        {idx === 0 && (
                          <Label className="sm:hidden text-[10px] text-gray-500 dark:text-gray-400 mb-0.5 block">
                            {isDanish ? 'Kredit' : 'Credit'}
                          </Label>
                        )}
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.credit}
                          onChange={(e) => updateLine(line._key, 'credit', e.target.value)}
                          placeholder="0,00"
                          className="bg-white dark:bg-[#1a1f1e] text-sm h-9 text-right font-mono"
                        />
                        {/* H2 fix: live DKK-omregning pr. linje */}
                        {(() => {
                          const dkk = toDKK(line.credit);
                          if (dkk === null || !(parseFloat(line.credit) > 0)) return null;
                          return (
                            <p className="mt-0.5 text-[10px] text-gray-500 dark:text-gray-400 text-right font-mono">
                              ≈ {formatCurrencyValue(dkk, language)} kr
                            </p>
                          );
                        })()}
                      </div>

                      {/* Moms (H7 fix — Erhvervsstyrelsen: "Det skal være muligt at
                          vælge momskoder på alle slags posteringer") */}
                      <div className="sm:col-span-2 sm:px-1 min-w-0">
                        {idx === 0 && (
                          <Label className="sm:hidden text-[10px] text-gray-500 dark:text-gray-400 mb-0.5 block">
                            {isDanish ? 'Moms' : 'VAT'}
                          </Label>
                        )}
                        <VATCodeSelect
                          value={line.vatCode}
                          onValueChange={(code) => updateLine(line._key, 'vatCode', code)}
                          direction="all"
                          triggerClassName="h-9 bg-white dark:bg-[#1a1f1e] w-full"
                        />
                      </div>

                      {/* Description */}
                      <div className="sm:col-span-2 sm:px-1 min-w-0">
                        {idx === 0 && (
                          <Label className="sm:hidden text-[10px] text-gray-500 dark:text-gray-400 mb-0.5 block">
                            {isDanish ? 'Tekst' : 'Note'}
                          </Label>
                        )}
                        <Input
                          value={line.description}
                          onChange={(e) => updateLine(line._key, 'description', e.target.value)}
                          placeholder={isDanish ? 'Valgfrit' : 'Optional'}
                          className="bg-white dark:bg-[#1a1f1e] text-sm h-9"
                        />
                      </div>

                      {/* Remove Button */}
                      <div className="sm:col-span-1 flex items-center justify-end sm:justify-center">
                        {formLines.length > 2 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => removeLine(line._key)}
                            className="text-gray-400 hover:text-red-500 h-8 w-8 p-0"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        )}
                      </div>

                      {/* Warning: both debit and credit filled */}
                      {hasBoth && (
                        <div className="col-span-full sm:col-span-12 flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 px-1">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          {isDanish
                            ? 'Advarsel: Både debet og kredit er udfyldt. Normalt skal kun ét felt have et beløb.'
                            : 'Warning: Both debit and credit are filled. Usually only one field should have an amount.'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <Separator className="dark:bg-gray-800" />

              {/* Balance Indicator */}
              <div className={`rounded-lg border p-4 space-y-2 ${
                balanceInfo.isBalanced && !balanceInfo.hasBothFields
                  ? 'border-green-200 dark:border-green-500/20 bg-green-50 dark:bg-green-500/5'
                  : 'border-red-200 dark:border-red-500/20 bg-red-50 dark:bg-red-500/5'
              }`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Scale className="h-4 w-4 text-gray-500 dark:text-gray-400" />
                    <span className="text-sm font-semibold text-gray-900 dark:text-white">
                      {isDanish ? 'Balancekontrol' : 'Balance Check'}
                    </span>
                  </div>
                  {balanceInfo.isBalanced && !balanceInfo.hasBothFields ? (
                    <span className="text-sm font-medium text-green-600 dark:text-green-400 flex items-center gap-1">
                      <CheckCircle2 className="h-4 w-4" />
                      {isDanish ? 'I balance' : 'Balanced'}
                    </span>
                  ) : (
                    <span className="text-sm font-medium text-red-500 flex items-center gap-1">
                      <XCircle className="h-4 w-4" />
                      {isDanish ? 'Ikke i balance' : 'Not balanced'}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="text-right">
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      {isDanish ? 'Total Debet' : 'Total Debit'}
                    </span>
                    <p className={`text-lg font-bold font-mono ${
                      balanceInfo.isBalanced && !balanceInfo.hasBothFields
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-gray-900 dark:text-white'
                    }`}>
                      {formatCurrencyValue(balanceInfo.totalDebit, language)} kr
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      {isDanish ? 'Total Kredit' : 'Total Credit'}
                    </span>
                    <p className={`text-lg font-bold font-mono ${
                      balanceInfo.isBalanced && !balanceInfo.hasBothFields
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-gray-900 dark:text-white'
                    }`}>
                      {formatCurrencyValue(balanceInfo.totalCredit, language)} kr
                    </p>
                  </div>
                </div>
                {/* H2 fix: konverterede DKK-totaler ved fremmed valuta — brugeren
                    ser præcis hvad der bogføres i regnskabet (beløb i DKK). */}
                {isForeignCurrency && (
                  <div className="pt-2 border-t border-gray-200 dark:border-gray-700 grid grid-cols-2 gap-4">
                    <div className="text-right">
                      <span className="text-xs text-gray-500 dark:text-gray-400">
                        {isDanish ? 'Debet i DKK' : 'Debit in DKK'} ({formCurrency} {formRateNum})
                      </span>
                      <p className="text-sm font-semibold font-mono text-blue-600 dark:text-blue-400">
                        ≈ {formatCurrencyValue(toDKK(String(balanceInfo.totalDebit)) ?? 0, language)} kr
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="text-xs text-gray-500 dark:text-gray-400">
                        {isDanish ? 'Kredit i DKK' : 'Credit in DKK'} ({formCurrency} {formRateNum})
                      </span>
                      <p className="text-sm font-semibold font-mono text-blue-600 dark:text-blue-400">
                        ≈ {formatCurrencyValue(toDKK(String(balanceInfo.totalCredit)) ?? 0, language)} kr
                      </p>
                    </div>
                    <div className="col-span-2 text-[11px] text-gray-500 dark:text-gray-400">
                      {isDanish
                        ? 'Beløbene indtastes i ' + formCurrency + ' og bogføres automatisk omregnet til DKK med transaktionsdagens kurs.'
                        : 'Amounts are entered in ' + formCurrency + ' and automatically converted to DKK at the transaction-day rate when posted.'}
                    </div>
                  </div>
                )}
                {!balanceInfo.isBalanced && (balanceInfo.totalDebit > 0 || balanceInfo.totalCredit > 0) && (
                  <p className="text-xs text-red-500 text-center">
                    {isDanish
                      ? `Forskel: ${formatCurrencyValue(balanceInfo.diff, language)} kr`
                      : `Difference: ${formatCurrencyValue(balanceInfo.diff, language)} kr`}
                  </p>
                )}
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0 pt-2 border-t">
            <Button
              variant="outline"
              onClick={() => { if (!editingEntry) clearJournalDraft(); closeDialog(); }}
              disabled={dialogLoading}
              className="dark:bg-white/5 dark:text-gray-300"
            >
              {isDanish ? 'Annuller' : 'Cancel'}
            </Button>

            {/* Save as Draft — always visible */}
            <Button
              variant="outline"
              onClick={() => handleSubmit(true)}
              disabled={dialogLoading || formLines.filter((l) => l.accountId).length < 2}
              className="gap-1 dark:text-gray-300"
            >
              {dialogLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FilePen className="h-4 w-4" />
              )}
              {editingEntry
                ? (isDanish ? 'Opdater kladde' : 'Update Draft')
                : (isDanish ? 'Gem som kladde' : 'Save as Draft')}
            </Button>

            {/* Post (Bogfør) — creates or updates as POSTED */}
            <Button
              onClick={() => handleSubmit(false)}
              disabled={!canSubmit || dialogLoading}
              className="bg-[#0d9488] hover:bg-[#0d9488]/90 text-white gap-1"
            >
              {dialogLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileCheck className="h-4 w-4" />
              )}
              {isDanish ? 'Bogfør' : 'Post Entry'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Cancel Confirmation Dialog ─────────────────────────────────── */}
      <AlertDialog open={!!cancelTarget} onOpenChange={(open) => { if (!open) { setCancelTarget(null); setCancelReason(''); } }}>
        <AlertDialogContent className="bg-white dark:bg-[#1a1f1e] max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle className="dark:text-white flex items-center gap-2 text-xl">
              <div className="h-10 w-10 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />
              </div>
              {isDanish ? 'Annuller journalpost?' : 'Cancel Journal Entry?'}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 pt-2">
                <p className="text-gray-600 dark:text-gray-400">
                  {isDanish
                    ? 'Er du sikker på, at du vil annullere denne journalpost? I henhold til bogføringsloven slettes data ikke — posteringen markeres som annulleret og bevares i revisionsloggen.'
                    : 'Are you sure you want to cancel this journal entry? Per the Bookkeeping Act, data is never deleted — the entry is marked as cancelled and preserved in the audit log.'}
                </p>

                {cancelTarget && (
                  <div className="bg-red-50 dark:bg-red-900/10 border border-red-200 dark:border-red-800/50 rounded-lg p-3 space-y-1.5">
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-500 dark:text-gray-400">
                        {isDanish ? 'Dato' : 'Date'}:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {formatDateStr(cancelTarget.date, language)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-500 dark:text-gray-400">
                        {isDanish ? 'Beskrivelse' : 'Description'}:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white truncate max-w-[200px]">
                        {cancelTarget.description}
                      </span>
                    </div>
                  </div>
                )}

                {/* Reason input */}
                <div className="space-y-1.5">
                  <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {isDanish ? 'Årsag til annullering' : 'Reason for cancellation'} <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder={isDanish ? 'Angiv årsag (obligatorisk)...' : 'Enter reason (required)...'}
                    className={`bg-gray-50 dark:bg-white/5 ${!cancelReason.trim() && cancelTarget ? 'border-red-300 dark:border-red-700 focus:border-red-500 focus:ring-red-500/20' : ''}`}
                  />
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel className="dark:bg-white/5 dark:text-gray-300" onClick={() => { setCancelTarget(null); setCancelReason(''); }}>
              {isDanish ? 'Tilbage' : 'Back'}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleCancelEntry}
              disabled={!cancelReason.trim() || isCancelling}
              className="bg-red-500 hover:bg-red-600 text-white"
            >
              {isCancelling ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  {isDanish ? 'Annullerer...' : 'Cancelling...'}
                </>
              ) : (
                <>
                  <Trash2 className="h-4 w-4 mr-2" />
                  {isDanish ? 'Annuller postering' : 'Cancel Entry'}
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ─── Reversal (Modpostering) Confirmation Dialog ──────────────── */}
      {/* Distinct from the cancel dialog: cancelling a POSTED entry cannot
          simply flip a flag — per bogføringsloven §10-12 we must create a
          counter-entry (modpostering) with swapped debit/credit. Both entries
          stay POSTED + visible in the journal and net to zero in every
          accounting figure. */}
      <AlertDialog open={!!reverseTarget} onOpenChange={(open) => { if (!open) { setReverseTarget(null); setReverseReason(''); } }}>
        <AlertDialogContent className="bg-white dark:bg-[#1a1f1e] max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle className="dark:text-white flex items-center gap-2 text-xl">
              <div className="h-10 w-10 rounded-full bg-orange-100 dark:bg-orange-900/30 flex items-center justify-center shrink-0">
                <RotateCcw className="h-5 w-5 text-orange-600 dark:text-orange-400" />
              </div>
              {isDanish ? 'Modpostering af journalpost?' : 'Reverse Journal Entry?'}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 pt-2">
                <p className="text-gray-600 dark:text-gray-400">
                  {isDanish
                    ? 'Denne postering er allerede bogført og kan ikke slettes. I stedet oprettes en modpostering (modpostering) med ombyttet debet/kredit, så de to poster neutraliserer hinanden. Begge poster forbliver synlige i journalen og udjævner hinanden i alle regnskaber (bogføringsloven §10-12).'
                    : 'This entry is already posted and cannot be deleted. Instead, a reversal entry (modpostering) with swapped debit/credit will be created so the two entries neutralise each other. Both entries stay visible in the journal and net to zero in all accounting figures (Bookkeeping Act §10-12).'}
                </p>

                {reverseTarget && (
                  <div className="bg-orange-50 dark:bg-orange-900/10 border border-orange-200 dark:border-orange-800/50 rounded-lg p-3 space-y-1.5">
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-500 dark:text-gray-400">
                        {isDanish ? 'Dato' : 'Date'}:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {formatDateStr(reverseTarget.date, language)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm">
                      <span className="text-gray-500 dark:text-gray-400">
                        {isDanish ? 'Beskrivelse' : 'Description'}:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white truncate max-w-[200px]">
                        {reverseTarget.description}
                      </span>
                    </div>
                    {reverseTarget.voucherNumber && (
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-500 dark:text-gray-400">
                          {isDanish ? 'Bilagsnr.' : 'Voucher no.'}:
                        </span>
                        <span className="font-medium text-gray-900 dark:text-white">
                          {reverseTarget.voucherNumber}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Reason input */}
                <div className="space-y-1.5">
                  <Label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {isDanish ? 'Årsag til modpostering' : 'Reason for reversal'} <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    value={reverseReason}
                    onChange={(e) => setReverseReason(e.target.value)}
                    placeholder={isDanish ? 'Angiv årsag (obligatorisk)...' : 'Enter reason (required)...'}
                    className={`bg-gray-50 dark:bg-white/5 ${!reverseReason.trim() && reverseTarget ? 'border-orange-300 dark:border-orange-700 focus:border-orange-500 focus:ring-orange-500/20' : ''}`}
                  />
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel className="dark:bg-white/5 dark:text-gray-300" onClick={() => { setReverseTarget(null); setReverseReason(''); }}>
              {isDanish ? 'Tilbage' : 'Back'}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleReverseEntry}
              disabled={!reverseReason.trim() || isReversing}
              className="bg-orange-500 hover:bg-orange-600 text-white"
            >
              {isReversing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  {isDanish ? 'Opretter modpostering...' : 'Reversing...'}
                </>
              ) : (
                <>
                  <RotateCcw className="h-4 w-4 mr-2" />
                  {isDanish ? 'Opret modpostering' : 'Create Reversal'}
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

'use client';

import { useMemo, useState } from 'react';
import { useLanguageStore } from '@/lib/language-store';
import { useTranslation } from '@/lib/use-translation';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/hermes-toast';
import { StatsCard } from '@/components/shared/stats-card';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from '@/components/ui/collapsible';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Inbox,
  FileMinus,
  CheckCircle,
  ArrowDownCircle,
  ArrowUpCircle,
  ChevronDown,
  Code2,
  FileCode2,
  Eye,
  Download,
  MoreVertical,
  Search,
  BookOpen,
  Wallet,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Info,
  Loader2,
  X,
} from 'lucide-react';

// Preview data for manual purchase invoices (fetched from /api/transactions/[id]/pdf data)
interface PurchasePreviewLine {
  accountNumber: string;
  accountName: string;
  debit: number;
  credit: number;
  vatCode?: string | null;
  description?: string | null;
}
interface PurchasePreviewData {
  supplierName: string;
  supplierInvoiceNumber?: string | null;
  date: string;
  description: string;
  currency: string;
  isCreditNote: boolean;
  /** true = the purchase's journal entry was neutralised by a modpostering
   *  (or the Transaction itself was cancelled). Drives the greyed-out
   *  receipt + red "ANNULLERET" overlay in the preview dialog. */
  cancelled?: boolean;
  cancelReason?: string | null;
  lines: PurchasePreviewLine[];
  subtotal: number;
  vatTotal: number;
  total: number;
  companyName: string;
  companyCvr: string;
}

export interface ReceivedInvoice {
  id: string;
  invoiceNumber: string;
  supplierName: string;
  supplierCvr: string | null;
  issueDate: string;
  dueDate: string | null;
  payableAmount: number | string;
  taxAmount: number | string;
  taxExclusiveAmount: number | string;
  currencyCode: string;
  format: string; // OIOUBL | PEPPOL_BIS
  documentType: string; // INVOICE | CREDIT_NOTE | CORRECTED | SELF_BILLED
  status: string; // POSTED | SETTLED (afregnet)
  journalEntryId: string | null;
  postedAt: string | null;
  settledAt: string | null; // when bank recon matched the payment
  createdAt: string;
  /** Raw XML received from Sproom (Peppol BIS / OIOUBL). Shown in "Rå XML" dialog. */
  rawXml?: string | null;
  /** Generated response XML (InvoiceResponse / ApplicationResponse / MLR). Shown in "Svar XML" dialog. */
  responseXml?: string | null;
  /** Type of the generated response: INVOICE_RESPONSE | APPLICATION_RESPONSE | MESSAGE_LEVEL_RESPONSE */
  responseType?: string | null;
  /** Origin of the record: 'manual' = locally created purchase/credit note
   *  (Transaction row mapped to this shape by PosteringerPage) or
   *  'einvoice' = received via Sproom/Peppol. Absent = e-invoice (the
   *  /api/invoices/received payload doesn't set the field). Drives the
   *  E-faktura / Manuelt source badge. */
  source?: 'manual' | 'einvoice';
  /** Receipt attachment path — only set for manual purchases. */
  receiptImage?: string | null;
  /** true = cancelled (manual purchase whose Transaction was cancelled, or
   *  whose journal entry was neutralised by a modpostering). The row is
   *  rendered greyed out + struck-through with a red "Annulleret" badge,
   *  exactly like the financial journal. */
  cancelled?: boolean;
  cancelReason?: string | null;
  /** E-invoices only: the linked JournalEntry was cancelled via a
   *  modpostering (ReceivedInvoice row itself stays POSTED/SETTLED).
   *  Set by /api/invoices/received. Same greyed-out treatment as
   *  `cancelled`. */
  journalCancelled?: boolean;
  journalCancelReason?: string | null;
}

interface PostedEInvoicesListProps {
  /** Pre-fetched + pre-filtered posted e-invoices to display.
   *  The parent (PosteringerPage) owns the fetch + filtering. */
  invoices: ReceivedInvoice[];
}

/** Signed amount helper — credit notes (reversals) are negative so the
 *  summary stats net out against purchases, matching the table display. */
function signedAmountOf(ri: ReceivedInvoice): number {
  const amount = Number(ri.payableAmount) || 0;
  const isCreditNote = ri.documentType === 'CREDIT_NOTE' || ri.documentType === 'SELF_BILLED';
  return isCreditNote ? -amount : amount;
}

/** Row-level cancellation state — manual purchases (cancelled flag set by
 *  manualPurchaseToUnified from Transaction.cancelled OR jeCancelled) plus
 *  e-invoices whose linked JournalEntry was cancelled via a modpostering
 *  (journalCancelled from /api/invoices/received). Cancelled rows render
 *  greyed out + struck-through with a red "Annulleret" badge, exactly
 *  like the financial journal — and are excluded from stats/chips. */
function isRowCancelled(ri: ReceivedInvoice): boolean {
  return !!ri.cancelled || !!ri.journalCancelled;
}

/** Trigger a browser download for an in-memory blob (mirrors the sales
 *  list's downloadFile helper). */
function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Table view for the UNIFIED purchase invoice list: posted received
 * e-invoices (Sproom) + manually created purchases (Transaction rows mapped
 * to the ReceivedInvoice shape by PosteringerPage). The parent owns the
 * fetch; this component renders summary stat cards + search + status filter
 * chips + the table/mobile cards with per-row actions (view / download /
 * more menu), matching the Salg & Faktura list look and feel.
 *
 * Green/red money-flow convention (both sources):
 *   - Købsfaktura (purchase):     red (money out)
 *   - Kreditnota (reversal):      green (money back in)
 */
export function PostedEInvoicesList({ invoices }: PostedEInvoicesListProps) {
  const { language } = useLanguageStore();
  const { tc, td } = useTranslation();
  const isDa = language === 'da';

  // State for the XML dialog — when set, shows a modal with Raw XML + Response XML
  const [xmlDialogInvoice, setXmlDialogInvoice] = useState<ReceivedInvoice | null>(null);
  const [previewData, setPreviewData] = useState<PurchasePreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Search + status filter (same pattern as the sales invoice list)
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'posted' | 'settled' | 'unpaid'>('all');

  // Row currently downloading (receipt image / XML) — shows a spinner like the sales list
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  // Sort by issue date descending
  const sorted = useMemo(
    () => [...invoices].sort(
      (a, b) => new Date(b.issueDate).getTime() - new Date(a.issueDate).getTime()
    ),
    [invoices]
  );

  // Summary stats for the cards above the table (signed amounts).
  // CANCELLED rows are excluded — a cancelled purchase is neutralised by
  // its modpostering and must not count towards Total/Ubetalt/Betalt.
  const stats = useMemo(() => {
    const active = sorted.filter((ri) => !isRowCancelled(ri));
    const total = active.reduce((sum, ri) => sum + signedAmountOf(ri), 0);
    const unpaid = active
      .filter((ri) => ri.status !== 'SETTLED')
      .reduce((sum, ri) => sum + signedAmountOf(ri), 0);
    const settled = active
      .filter((ri) => ri.status === 'SETTLED')
      .reduce((sum, ri) => sum + signedAmountOf(ri), 0);
    return { total, unpaid, settled };
  }, [sorted]);

  // Filter chip counts (from the full list, not the search-filtered one).
  // "Alle" counts everything incl. cancelled (they stay visible, greyed
  // out); the status chips count active documents only.
  const counts = useMemo(
    () => {
      const active = sorted.filter((ri) => !isRowCancelled(ri));
      return {
        all: sorted.length,
        posted: active.filter((ri) => ri.status === 'POSTED').length,
        settled: active.filter((ri) => ri.status === 'SETTLED').length,
        unpaid: active.filter((ri) => ri.status !== 'SETTLED').length,
      };
    },
    [sorted]
  );

  // Apply search (supplier name or invoice number, case-insensitive) + status filter.
  // Cancelled rows only appear in the "Alle" view — status chips focus on
  // active documents (a cancelled purchase is neither bogført/aktiv nor
  // betalt/afstemt in a meaningful sense).
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sorted.filter((ri) => {
      if (statusFilter !== 'all' && isRowCancelled(ri)) return false;
      if (statusFilter === 'posted' && ri.status !== 'POSTED') return false;
      if (statusFilter === 'settled' && ri.status !== 'SETTLED') return false;
      if (statusFilter === 'unpaid' && ri.status === 'SETTLED') return false;
      if (q) {
        const haystack = `${ri.supplierName ?? ''} ${ri.invoiceNumber ?? ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [sorted, searchQuery, statusFilter]);

  const clearFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
  };

  // ── Row actions (mirrors the sales invoice list) ──

  // Jump to the journal — deep-link with ?highlight={journalEntryId} when known.
  // Kept for the "more actions" dropdown; the Eye button on manual rows now
  // opens the purchase PDF instead.
  const handleViewJournalEntry = (ri: ReceivedInvoice) => {
    window.location.href = ri.journalEntryId
      ? `/journal?highlight=${encodeURIComponent(ri.journalEntryId)}`
      : '/journal';
  };

  // The manual row's id is `manual-{transactionId}` (PosteringerPage adds
  // the prefix to keep React keys unique vs. e-invoice cuids). Strip it
  // to recover the real Transaction id used by /api/transactions/[id]/pdf.
  const realTransactionId = (ri: ReceivedInvoice) => ri.id.replace(/^manual-/, '');

  // View details: e-invoices open the XML dialog (existing behavior);
  // manual purchases open the generated purchase PDF in a new tab.
  const handleView = async (ri: ReceivedInvoice) => {
    if (ri.source === 'manual') {
      // Fetch purchase data from the dedicated preview endpoint
      // (uses the same JE lookup logic as the PDF route — correct TX-<id8> reference)
      setPreviewLoading(true);
      try {
        const txId = realTransactionId(ri);
        const res = await fetch(`/api/transactions/${txId}/preview`);
        if (!res.ok) throw new Error('Failed to fetch preview');
        const data = await res.json();
        setPreviewData(data);
      } catch {
        // Fallback: open PDF in new tab if data fetch fails
        window.open(`/api/transactions/${realTransactionId(ri)}/pdf`, '_blank');
      } finally {
        setPreviewLoading(false);
      }
    } else if (ri.rawXml || ri.responseXml) {
      setXmlDialogInvoice(ri);
    }
  };

  // Download: manual rows download the generated purchase PDF (server
  // renders it on demand via /api/transactions/[id]/pdf); e-invoices
  // download the raw XML (fallback: response XML).
  const handleDownload = async (ri: ReceivedInvoice) => {
    const isManual = ri.source === 'manual';
    try {
      setDownloadingId(ri.id);
      if (isManual) {
        const res = await fetch(`/api/transactions/${realTransactionId(ri)}/pdf`);
        if (!res.ok) throw new Error(`PDF fetch failed: ${res.status}`);
        const blob = await res.blob();
        const filename = `købsfaktura-${ri.invoiceNumber || ri.id}.pdf`;
        triggerBlobDownload(blob, filename);
        toast.info(isDa ? 'PDF downloadet' : 'PDF downloaded', { description: filename });
      } else {
        const xml = ri.rawXml || ri.responseXml;
        if (!xml) return;
        const filename = `${ri.invoiceNumber || ri.id}.xml`;
        triggerBlobDownload(new Blob([xml], { type: 'application/xml' }), filename);
        toast.info(isDa ? 'XML downloadet' : 'XML downloaded', { description: filename });
      }
    } catch (error) {
      console.error('Download failed:', error);
      toast.error(isDa ? 'Kunne ikke downloade filen' : 'Failed to download file');
    } finally {
      setDownloadingId(null);
    }
  };

  // Manually mark a posted e-invoice as paid ("Marker som betalt") or
  // unpaid ("Marker som ubetalt"). Mirrors the sales invoice mark-as-paid
  // dialog, but as a one-click dropdown action since the user already
  // knows the payment happened (e.g. cash, foreign transfer, or simply
  // recording intent before the bank recon matches it).
  //
  // Manual purchases (source === 'manual') are SKIPPED — their settlement
  // state is derived from bank reconciliation (bankReconciled in
  // manualPurchaseToUnified). Trying to manually settle them would have no
  // effect because the next /api/transactions fetch would re-derive
  // POSTED/SETTLED from the bankMatches state. We surface an info toast
  // instead so the user understands why nothing happened.
  const handleMarkPaid = async (ri: ReceivedInvoice, settled: boolean = true) => {
    const isManual = ri.source === 'manual';
    if (isManual) {
      toast.info(
        isDa
          ? 'Manuelle køb markeres via bankafstemning'
          : 'Manual purchases are settled via bank reconciliation'
      );
      return;
    }
    try {
      const res = await fetch(`/api/invoices/received/${ri.id}/settle`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settled }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `Failed (${res.status})`);
      }
      toast.success(
        settled
          ? (isDa ? 'Markeret som betalt' : 'Marked as paid')
          : (isDa ? 'Markeret som ubetalt' : 'Marked as unpaid')
      );
      // The parent (PosteringerPage) owns the fetch + filters via the
      // received-invoices data-sync scope, which the settle route bumps.
      // A full reload guarantees the unified list (e-invoices + manual
      // purchases) re-merges cleanly without any local-state race.
      window.location.reload();
    } catch (error) {
      console.error('Mark paid/unpaid failed:', error);
      toast.error(
        isDa ? 'Kunne ikke opdatere betalingsstatus' : 'Failed to update payment status'
      );
    }
  };

  if (sorted.length === 0) {
    return (
      <div className="p-3 lg:p-6">
        <Card className="stat-card">
          <CardContent className="p-0">
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <Inbox className="h-10 w-10 text-gray-300 dark:text-gray-600" />
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {isDa ? 'Ingen bogførte købsdokumenter' : 'No posted purchase documents'}
              </p>
              <p className="text-xs text-gray-400 dark:text-gray-500">
                {isDa
                  ? 'Bogførte e-fakturaer og manuelt oprettede køb vises her'
                  : 'Posted e-invoices and manually created purchases appear here'}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const filterChips: Array<{
    value: 'all' | 'posted' | 'settled' | 'unpaid';
    label: string;
    count: number;
  }> = [
    { value: 'all', label: isDa ? 'Alle' : 'All', count: counts.all },
    { value: 'posted', label: isDa ? 'Bogført' : 'Posted', count: counts.posted },
    { value: 'settled', label: isDa ? 'Betalt' : 'Paid', count: counts.settled },
    { value: 'unpaid', label: isDa ? 'Ubetalt' : 'Unpaid', count: counts.unpaid },
  ];

  return (
    <div className="p-3 lg:p-6 space-y-4">
      {/* ── Summary stat cards (matches the sales list style) ── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatsCard
          icon={Wallet}
          label={isDa ? 'Total' : 'Total'}
          value={stats.total}
          variant="primary"
          badge={isDa ? 'inkl. moms' : 'incl. VAT'}
          formatAsCurrency
        />
        <StatsCard
          icon={AlertTriangle}
          label={isDa ? 'Ubetalt' : 'Unpaid'}
          value={stats.unpaid}
          variant="amber"
          formatAsCurrency
        />
        <StatsCard
          icon={CheckCircle2}
          label={isDa ? 'Betalt' : 'Paid'}
          value={stats.settled}
          variant="green"
          formatAsCurrency
        />
      </div>

      {/* ── Search + status filter chips ── */}
      <div className="flex flex-col sm:flex-row gap-2 items-center">
        <div className="relative flex-1 min-w-[140px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input
            placeholder={isDa ? 'Søg leverandør eller fakturanummer...' : 'Search supplier or invoice no...'}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {filterChips.map((chip) => (
            <button
              key={chip.value}
              type="button"
              onClick={() => setStatusFilter(chip.value)}
              className={`
                inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium transition-all duration-200 cursor-pointer
                ${statusFilter === chip.value
                  ? 'bg-[#0d9488] text-white shadow-sm shadow-[#0d9488]/25'
                  : 'bg-gray-100 text-gray-600 hover:bg-teal-50 hover:text-[#0d9488] dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-[#1a2e2b] dark:hover:text-[#5eead4]'
                }
              `}
            >
              {chip.label}
              <span className={`
                inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold
                ${statusFilter === chip.value
                  ? 'bg-white/20 text-white'
                  : 'bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-500'
                }
              `}>
                {chip.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      <Card className="stat-card border-0 shadow-lg">
        <CardContent className="p-0">
          {filtered.length === 0 ? (
            /* No matches for the current search/filter */
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <Search className="h-10 w-10 text-gray-300 dark:text-gray-600" />
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {isDa ? 'Ingen købsdokumenter matcher' : 'No purchase documents match'}
              </p>
              <p className="text-xs text-gray-400 dark:text-gray-500">
                {isDa ? 'Prøv en anden søgning eller status' : 'Try a different search or status'}
              </p>
              <Button variant="outline" size="sm" className="gap-2 text-[#0d9488]" onClick={clearFilters}>
                <X className="h-4 w-4" />
                {isDa ? 'Ryd filtre' : 'Clear filters'}
              </Button>
            </div>
          ) : (
            <>
          {/* Desktop table */}
          <div className="hidden lg:block">
            <Table>
              <TableHeader>
                <TableRow className="bg-gray-50 dark:bg-gray-700/50">
                  <TableHead className="w-[50px]"></TableHead>
                  <TableHead>{isDa ? 'Leverandør' : 'Supplier'}</TableHead>
                  <TableHead>{isDa ? 'Nr.' : 'No.'}</TableHead>
                  <TableHead>{isDa ? 'Dato' : 'Date'}</TableHead>
                  <TableHead className="text-right">{isDa ? 'Beløb' : 'Amount'}</TableHead>
                  <TableHead>{isDa ? 'Kilde' : 'Source'}</TableHead>
                  <TableHead>{isDa ? 'Status' : 'Status'}</TableHead>
                  <TableHead className="w-[130px] text-right">{isDa ? 'Handlinger' : 'Actions'}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((ri) => {
                  const isCreditNote =
                    ri.documentType === 'CREDIT_NOTE' || ri.documentType === 'SELF_BILLED';
                  const isManual = ri.source === 'manual';
                  const rowCancelled = isRowCancelled(ri);
                  const rowCancelReason = ri.cancelReason || ri.journalCancelReason || null;
                  const signedAmount = signedAmountOf(ri);
                  const hasAnyXml = ri.rawXml || ri.responseXml;
                  const eyeTitle = isManual
                    ? (isDa ? 'Forhåndsvis købsfaktura' : 'Preview purchase invoice')
                    : hasAnyXml
                      ? (isDa ? 'Vis detaljer' : 'View details')
                      : (isDa ? 'Ingen XML tilgængelig' : 'No XML available');
                  const downloadTitle = isManual
                    ? (isDa ? 'Download PDF' : 'Download PDF')
                    : (hasAnyXml
                        ? (isDa ? 'Download XML' : 'Download XML')
                        : (isDa ? 'Ingen XML tilgængelig' : 'No XML available'));
                  return (
                    <TableRow
                      key={ri.id}
                      className={cn(
                        'border-b border-gray-50/50 table-row-teal-hover',
                        // Cancelled (modpostering) — dimmed exactly like the
                        // financial journal: greyed background + reduced opacity.
                        rowCancelled && 'opacity-60 bg-gray-50/50 dark:bg-gray-800/30'
                      )}
                    >
                      <TableCell>
                        {isCreditNote ? (
                          <div className="h-8 w-8 rounded-lg bg-green-50 dark:bg-green-900/20 flex items-center justify-center">
                            <ArrowUpCircle className="h-4 w-4 text-green-600 dark:text-green-400" />
                          </div>
                        ) : (
                          // Købsfaktura (received) — pile-ikonet er grønt (received = positivt signal).
                          // Beløb/text forbliver rød (styret af amount-klassen længere nede).
                          <div className="h-8 w-8 rounded-lg bg-green-50 dark:bg-green-900/20 flex items-center justify-center">
                            <ArrowDownCircle className="h-4 w-4 text-green-600 dark:text-green-400" />
                          </div>
                        )}
                      </TableCell>
                      <TableCell className={cn(
                        'font-medium text-gray-900 dark:text-white',
                        rowCancelled && 'text-gray-400 dark:text-gray-500 line-through'
                      )}>
                        {ri.supplierName}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {ri.invoiceNumber ? (
                          <span className={cn(
                            'font-mono text-xs inline-flex items-center gap-1.5',
                            rowCancelled && 'text-gray-400 dark:text-gray-500 line-through'
                          )}>
                            {isManual && (
                              <span className="text-[9px] px-1 py-0.5 rounded bg-gray-100 text-gray-500 dark:bg-white/5 dark:text-gray-400">
                                {isDa ? 'Ref.' : 'Ref.'}
                              </span>
                            )}
                            {ri.invoiceNumber}
                          </span>
                        ) : (
                          <span className="text-gray-400 dark:text-gray-500">—</span>
                        )}
                      </TableCell>
                      <TableCell className={cn('text-sm', rowCancelled && 'text-gray-400 dark:text-gray-500')}>{td(new Date(ri.issueDate))}</TableCell>
                      <TableCell className={cn(
                        'text-right font-semibold tabular-nums',
                        isCreditNote ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400',
                        rowCancelled && 'text-gray-400 dark:text-gray-500 line-through'
                      )}>
                        {tc(signedAmount)}
                      </TableCell>
                      <TableCell>
                        {isManual ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-600 dark:bg-white/5 dark:text-gray-400">
                            {isDa ? 'Manuelt' : 'Manual'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400">
                              {isCreditNote
                                ? (isDa ? 'E-kreditnota' : 'E-credit note')
                                : (isDa ? 'E-faktura' : 'E-invoice')}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {ri.format === 'PEPPOL_BIS' ? 'Peppol' : 'OIOUBL'}
                            </Badge>
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1 flex-wrap">
                          {rowCancelled ? (
                            /* Cancelled (modpostering) — red badge like the
                             * journal; payment/reconciliation badges are
                             * meaningless for a neutralised purchase. */
                            <Badge
                              variant="outline"
                              className="text-[10px] font-medium gap-1 bg-red-500/10 text-red-500 dark:bg-red-500/20 dark:text-red-400 border-red-500/20 shrink-0"
                              title={rowCancelReason ?? undefined}
                            >
                              <XCircle className="h-3 w-3" />
                              {isDa ? 'Annulleret' : 'Cancelled'}
                            </Badge>
                          ) : (
                            <>
                              <Badge className="bg-green-100 text-green-700 dark:bg-green-900/50 dark:text-green-300 text-[10px] gap-1 border-green-200 dark:border-green-500/20">
                                <CheckCircle className="h-3 w-3" />
                                {isDa ? 'Bogført' : 'Posted'}
                              </Badge>
                              {/* Payment status badge */}
                              {ri.status === 'SETTLED' ? (
                                <Badge className="bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 text-[10px] gap-1 border-green-500/20" title={ri.settledAt ? new Date(ri.settledAt).toLocaleDateString() : undefined}>
                                  {isDa ? 'Betalt' : 'Paid'}
                                </Badge>
                              ) : (
                                <Badge className="bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 text-[10px] gap-1 border-amber-500/20">
                                  {isDa ? 'Ubetalt' : 'Unpaid'}
                                </Badge>
                              )}
                              {/* Reconciliation status badge */}
                              {ri.status === 'SETTLED' ? (
                                <Badge className="bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 text-[10px] gap-1 border-green-500/20">
                                  {isDa ? 'Afstemt' : 'Matched'}
                                </Badge>
                              ) : (
                                <Badge className="bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 text-[10px] gap-1 border-amber-500/20">
                                  {isDa ? 'Uafstemt' : 'Unmatched'}
                                </Badge>
                              )}
                            </>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          {/* View: XML dialog (e-invoices) / purchase PDF (manual) */}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-gray-400 hover:text-[#0d9488]"
                            onClick={() => handleView(ri)}
                            disabled={!isManual && !hasAnyXml}
                            title={eyeTitle}
                            aria-label={eyeTitle}
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          {/* Download: purchase PDF (manual) / XML (e-invoice) */}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-gray-400 hover:text-[#0d9488]"
                            onClick={() => handleDownload(ri)}
                            disabled={downloadingId === ri.id || (!isManual && !hasAnyXml)}
                            title={downloadTitle}
                            aria-label={downloadTitle}
                          >
                            {downloadingId === ri.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Download className="h-4 w-4" />
                            )}
                          </Button>
                          {/* More actions */}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0 text-gray-400 hover:text-[#0d9488]"
                                title={isDa ? 'Flere handlinger' : 'More actions'}
                                aria-label={isDa ? 'Flere handlinger' : 'More actions'}
                              >
                                <MoreVertical className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48">
                              <DropdownMenuItem onClick={() => handleViewJournalEntry(ri)}>
                                <BookOpen className="h-4 w-4 mr-2" />
                                {isDa ? 'Se journalpostering' : 'View journal entry'}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => setXmlDialogInvoice(ri)}
                                disabled={isManual || !hasAnyXml}
                              >
                                <Code2 className="h-4 w-4 mr-2" />
                                {isDa ? 'Vis XML' : 'View XML'}
                              </DropdownMenuItem>
                              {/* Mark as paid / unpaid — manual purchases are
                                  settled via bank reconciliation, so we
                                  surface an info item instead of an action.
                                  Cancelled rows: payment state is locked
                                  (the modpostering neutralises everything). */}
                              {rowCancelled ? (
                                <DropdownMenuItem disabled>
                                  <XCircle className="h-4 w-4 mr-2 text-gray-400" />
                                  {isDa ? 'Annulleret — betaling låst' : 'Cancelled — payment locked'}
                                </DropdownMenuItem>
                              ) : isManual ? (
                                <DropdownMenuItem disabled>
                                  <Info className="h-4 w-4 mr-2 text-gray-400" />
                                  {isDa ? 'Betaling via bankafstemning' : 'Payment via bank reconciliation'}
                                </DropdownMenuItem>
                              ) : ri.status === 'SETTLED' ? (
                                <DropdownMenuItem onClick={() => handleMarkPaid(ri, false)}>
                                  <XCircle className="h-4 w-4 mr-2 text-amber-600" />
                                  {isDa ? 'Marker som ubetalt' : 'Mark as unpaid'}
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem onClick={() => handleMarkPaid(ri, true)}>
                                  <CheckCircle2 className="h-4 w-4 mr-2 text-green-600" />
                                  {isDa ? 'Marker som betalt' : 'Mark as paid'}
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {/* Mobile cards */}
          <div className="lg:hidden p-3 space-y-3">
            {filtered.map((ri) => {
              const isCreditNote =
                ri.documentType === 'CREDIT_NOTE' || ri.documentType === 'SELF_BILLED';
              const isManual = ri.source === 'manual';
              const rowCancelled = isRowCancelled(ri);
              const rowCancelReason = ri.cancelReason || ri.journalCancelReason || null;
              const signedAmount = signedAmountOf(ri);
              const hasAnyXml = ri.rawXml || ri.responseXml;
              const eyeTitle = isManual
                ? (isDa ? 'Forhåndsvis købsfaktura' : 'Preview purchase invoice')
                : hasAnyXml
                  ? (isDa ? 'Vis detaljer' : 'View details')
                  : (isDa ? 'Ingen XML tilgængelig' : 'No XML available');
              const downloadTitle = isManual
                ? (isDa ? 'Download PDF' : 'Download PDF')
                : (hasAnyXml
                    ? (isDa ? 'Download XML' : 'Download XML')
                    : (isDa ? 'Ingen XML tilgængelig' : 'No XML available'));
              return (
                <div
                  key={ri.id}
                  className={cn(
                    'bg-white dark:bg-[#1a1f1e] rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-white/5',
                    // Cancelled (modpostering) — dimmed like the journal
                    rowCancelled && 'opacity-60 bg-gray-50 dark:bg-gray-800/40'
                  )}
                  title={rowCancelled && rowCancelReason ? rowCancelReason : undefined}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <p className={cn(
                        'text-sm font-medium truncate text-gray-900 dark:text-white',
                        rowCancelled && 'text-gray-400 dark:text-gray-500 line-through'
                      )}>
                        {ri.supplierName}
                      </p>
                      {ri.invoiceNumber && (
                        <p className={cn(
                          'text-xs text-gray-500 dark:text-gray-400 font-mono',
                          rowCancelled && 'text-gray-400 dark:text-gray-500 line-through'
                        )}>
                          {ri.invoiceNumber}
                        </p>
                      )}
                      <div className="flex items-center gap-1 mt-1 flex-wrap">
                        {isManual ? (
                          <Badge className="text-[10px] px-1.5 py-0 border-0 gap-1 bg-gray-100 text-gray-600 dark:bg-white/5 dark:text-gray-400">
                            {isDa ? 'Manuelt' : 'Manual'}
                          </Badge>
                        ) : (
                          <Badge className={cn(
                            'text-[10px] px-1.5 py-0 border-0 gap-1',
                            isCreditNote
                              ? 'bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300'
                              : 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300'
                          )}>
                            {isCreditNote
                              ? (isDa ? <><FileMinus className="h-2.5 w-2.5" /> E-kreditnota</> : <><FileMinus className="h-2.5 w-2.5" /> E-credit note</>)
                              : (isDa ? <><ArrowDownCircle className="h-2.5 w-2.5" /> E-faktura</> : <><ArrowDownCircle className="h-2.5 w-2.5" /> E-invoice</>)}
                          </Badge>
                        )}
                        {!isManual && (
                          <Badge variant="outline" className="text-[10px]">
                            {ri.format === 'PEPPOL_BIS' ? 'Peppol' : 'OIOUBL'}
                          </Badge>
                        )}
                        {rowCancelled ? (
                          /* Cancelled (modpostering) — red badge like the
                           * journal; payment/reconciliation badges hidden. */
                          <Badge className="bg-red-500/10 text-red-500 dark:bg-red-500/20 dark:text-red-400 text-[10px] gap-1 border-red-500/20">
                            <XCircle className="h-3 w-3" />
                            {isDa ? 'Annulleret' : 'Cancelled'}
                          </Badge>
                        ) : (
                          <>
                            <Badge className="bg-green-100 text-green-700 dark:bg-green-900/50 dark:text-green-300 text-[10px] gap-1 border-green-200 dark:border-green-500/20">
                              {isDa ? 'Bogført' : 'Posted'}
                            </Badge>
                            {/* Payment status badge */}
                            {ri.status === 'SETTLED' ? (
                              <Badge className="bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 text-[10px] gap-1 border-green-500/20">
                                {isDa ? 'Betalt' : 'Paid'}
                              </Badge>
                            ) : (
                              <Badge className="bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 text-[10px] gap-1 border-amber-500/20">
                                {isDa ? 'Ubetalt' : 'Unpaid'}
                              </Badge>
                            )}
                            {/* Reconciliation status badge */}
                            {ri.status === 'SETTLED' ? (
                              <Badge className="bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 text-[10px] gap-1 border-green-500/20">
                                {isDa ? 'Afstemt' : 'Matched'}
                              </Badge>
                            ) : (
                              <Badge className="bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 text-[10px] gap-1 border-amber-500/20">
                                {isDa ? 'Uafstemt' : 'Unmatched'}
                              </Badge>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                    <div className="text-right">
                      <p className={cn(
                        'text-base font-bold tabular-nums',
                        isCreditNote ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400',
                        rowCancelled && 'text-gray-400 dark:text-gray-500 line-through'
                      )}>
                        {tc(signedAmount)}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                        {td(new Date(ri.issueDate))}
                      </p>
                    </div>
                  </div>
                  {/* Row actions (mirrors the desktop table) */}
                  <div className="mt-3 pt-3 border-t border-gray-100 dark:border-white/5 flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-gray-400 hover:text-[#0d9488]"
                      onClick={() => handleView(ri)}
                      disabled={!isManual && !hasAnyXml}
                      title={eyeTitle}
                      aria-label={eyeTitle}
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-gray-400 hover:text-[#0d9488]"
                      onClick={() => handleDownload(ri)}
                      disabled={downloadingId === ri.id || (!isManual && !hasAnyXml)}
                      title={downloadTitle}
                      aria-label={downloadTitle}
                    >
                      {downloadingId === ri.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                    </Button>
                    <div className="ml-auto">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-gray-400 hover:text-[#0d9488]"
                            title={isDa ? 'Flere handlinger' : 'More actions'}
                            aria-label={isDa ? 'Flere handlinger' : 'More actions'}
                          >
                            <MoreVertical className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          <DropdownMenuItem onClick={() => handleViewJournalEntry(ri)}>
                            <BookOpen className="h-4 w-4 mr-2" />
                            {isDa ? 'Se journalpostering' : 'View journal entry'}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => setXmlDialogInvoice(ri)}
                            disabled={isManual || !hasAnyXml}
                          >
                            <Code2 className="h-4 w-4 mr-2" />
                            {isDa ? 'Vis XML' : 'View XML'}
                          </DropdownMenuItem>
                          {/* Mark as paid / unpaid — manual purchases are
                              settled via bank reconciliation, so we
                              surface an info item instead of an action.
                              Cancelled rows: payment state is locked. */}
                          {rowCancelled ? (
                            <DropdownMenuItem disabled>
                              <XCircle className="h-4 w-4 mr-2 text-gray-400" />
                              {isDa ? 'Annulleret — betaling låst' : 'Cancelled — payment locked'}
                            </DropdownMenuItem>
                          ) : isManual ? (
                            <DropdownMenuItem disabled>
                              <Info className="h-4 w-4 mr-2 text-gray-400" />
                              {isDa ? 'Betaling via bankafstemning' : 'Payment via bank reconciliation'}
                            </DropdownMenuItem>
                          ) : ri.status === 'SETTLED' ? (
                            <DropdownMenuItem onClick={() => handleMarkPaid(ri, false)}>
                              <XCircle className="h-4 w-4 mr-2 text-amber-600" />
                              {isDa ? 'Marker som ubetalt' : 'Mark as unpaid'}
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem onClick={() => handleMarkPaid(ri, true)}>
                              <CheckCircle2 className="h-4 w-4 mr-2 text-green-600" />
                              {isDa ? 'Marker som betalt' : 'Mark as paid'}
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* XML Dialog — shows Raw XML + Response XML collapsibles */}
      <Dialog open={!!xmlDialogInvoice} onOpenChange={(open) => { if (!open) setXmlDialogInvoice(null); }}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          {xmlDialogInvoice && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 flex-wrap">
                  <FileCode2 className="h-5 w-5 text-emerald-600" />
                  <span>{xmlDialogInvoice.supplierName}</span>
                  <Badge variant="outline" className="text-[10px] font-mono">
                    {xmlDialogInvoice.invoiceNumber}
                  </Badge>
                </DialogTitle>
              </DialogHeader>

              <div className="space-y-3">
                {/* Meta info */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant="outline" className="text-[10px]">
                    {xmlDialogInvoice.format === 'PEPPOL_BIS' ? 'Peppol BIS 3.0' : 'OIOUBL 2.1'}
                  </Badge>
                  <Badge variant="outline" className="text-[10px]">
                    {xmlDialogInvoice.documentType === 'CREDIT_NOTE'
                      ? (isDa ? 'Kreditnota' : 'Credit note')
                      : (isDa ? 'Faktura' : 'Invoice')}
                  </Badge>
                  <span className="text-muted-foreground">
                    {td(new Date(xmlDialogInvoice.issueDate))}
                  </span>
                  <span className="text-muted-foreground">·</span>
                  <span className="font-semibold tabular-nums">
                    {tc(Number(xmlDialogInvoice.payableAmount) || 0)} {xmlDialogInvoice.currencyCode}
                  </span>
                </div>

                {/* Raw XML (received from Sproom) */}
                {xmlDialogInvoice.rawXml && (
                  <Collapsible defaultOpen={false}>
                    <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                      <ChevronDown className="h-3 w-3" />
                      {isDa ? 'Rå XML (modtaget)' : 'Raw XML (received)'}
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <pre className="mt-2 text-xs bg-muted rounded-lg p-3 overflow-auto max-h-64 font-mono whitespace-pre-wrap break-all">
                        {xmlDialogInvoice.rawXml}
                      </pre>
                    </CollapsibleContent>
                  </Collapsible>
                )}

                {/* Response XML (generated by AlphaFlow after posting) */}
                {xmlDialogInvoice.responseXml && (
                  <Collapsible defaultOpen={true}>
                    <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                      <ChevronDown className="h-3 w-3" />
                      {isDa ? 'Svar XML' : 'Response XML'}
                      {xmlDialogInvoice.responseType && (
                        <Badge variant="outline" className="text-[10px] ml-1 font-mono">
                          {xmlDialogInvoice.responseType}
                        </Badge>
                      )}
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <pre className="mt-2 text-xs bg-muted rounded-lg p-3 overflow-auto max-h-96 font-mono whitespace-pre-wrap break-all">
                        {xmlDialogInvoice.responseXml}
                      </pre>
                      <p className="mt-2 text-[11px] text-muted-foreground">
                        {isDa
                          ? 'Genereret af AlphaFlow ved bogføring (se src/lib/einvoice-response.ts).'
                          : 'Generated by AlphaFlow on posting (see src/lib/einvoice-response.ts).'}
                      </p>
                    </CollapsibleContent>
                  </Collapsible>
                )}

                {!xmlDialogInvoice.rawXml && !xmlDialogInvoice.responseXml && (
                  <p className="text-sm text-muted-foreground py-4 text-center">
                    {isDa ? 'Ingen XML tilgængelig for denne faktura.' : 'No XML available for this invoice.'}
                  </p>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Purchase invoice preview dialog (manual purchases) ── */}
      <Dialog open={!!previewData} onOpenChange={(open) => { if (!open) setPreviewData(null); }}>
        <DialogContent className="bg-white dark:bg-[#1a1f1e] dark:border-[#232740] max-w-[1100px] w-[95vw] sm:max-w-[1100px] flex flex-col items-center max-h-[90vh] overflow-y-auto">
          {previewLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-6 w-6 animate-spin text-[#0d9488]" />
            </div>
          ) : previewData && (
            <>
              <DialogHeader className="flex-shrink-0 space-y-0 w-full">
                <div className="flex items-center justify-between gap-2">
                  <DialogTitle className="dark:text-white text-base sm:text-lg">
                    {previewData.isCreditNote
                      ? (isDa ? 'Forhåndsvisning af købskreditnota' : 'Purchase credit note preview')
                      : (isDa ? 'Forhåndsvisning af købsfaktura' : 'Purchase invoice preview')}
                  </DialogTitle>
                  {previewData.cancelled && (
                    <Badge variant="outline" className="text-xs font-medium gap-1 bg-red-500/10 text-red-600 dark:bg-red-500/20 dark:text-red-400 border-red-500/20 shrink-0">
                      <XCircle className="h-3.5 w-3.5" />
                      {isDa ? 'Annulleret' : 'Cancelled'}
                    </Badge>
                  )}
                </div>
                {previewData.cancelled && (
                  <p className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1.5 mt-1 flex-wrap">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {isDa
                        ? 'Denne postering er annulleret — en modpostering har neutraliseret den (bogføringsloven §10-12). Data vises som historik.'
                        : 'This entry has been cancelled — a reversal entry has neutralised it (Bookkeeping Act §10-12). Data shown for history.'}
                    </span>
                    {previewData.cancelReason && !previewData.cancelReason.startsWith('SYSTEM:') && (
                      <span className="font-medium">({previewData.cancelReason})</span>
                    )}
                  </p>
                )}
              </DialogHeader>

              {/* Receipt-style content — 800px wide (same as sales invoice preview).
                  When cancelled: the original data is shown greyed out
                  (opacity + grayscale) with a bold semi-transparent red
                  "ANNULLERET" stamp across the preview. */}
              <div className="flex justify-center py-2">
                <div style={{ width: '800px' }} className="relative">
                  <div className={cn(
                    'border border-gray-200 dark:border-gray-700 rounded-xl p-8 bg-white dark:bg-[#1a1f1e]',
                    previewData.cancelled && 'opacity-60 grayscale'
                  )}>
                    {/* Header */}
                    <div className="flex justify-between items-start mb-6">
                      <div>
                        <h2 className="text-xl font-bold text-gray-900 dark:text-white">{previewData.companyName}</h2>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">CVR: {previewData.companyCvr}</p>
                      </div>
                      <div className="text-right">
                        <h1 className="text-2xl font-bold text-[#0d9488] dark:text-[#2dd4bf]">
                          {previewData.isCreditNote ? (isDa ? 'KØBSKREDITNOTA' : 'PURCHASE CREDIT NOTE') : (isDa ? 'KØBSFAKTURA' : 'PURCHASE INVOICE')}
                        </h1>
                        {previewData.supplierInvoiceNumber && (
                          <p className="text-sm font-semibold text-gray-700 dark:text-gray-300 mt-1">
                            {isDa ? 'Ref. nr.' : 'Ref. no.'}: {previewData.supplierInvoiceNumber}
                          </p>
                        )}
                        <p className="text-sm text-gray-500 dark:text-gray-400">{td(new Date(previewData.date))}</p>
                      </div>
                    </div>

                    {/* Leverandør info — receipt style */}
                    <div className="mb-6">
                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{isDa ? 'Leverandør' : 'Supplier'}</p>
                      <p className="font-semibold text-gray-900 dark:text-white">{previewData.supplierName}</p>
                      {previewData.supplierInvoiceNumber && (
                        <p className="text-sm text-gray-500 dark:text-gray-400">{isDa ? 'Fakturanr.' : 'Invoice no.'}: {previewData.supplierInvoiceNumber}</p>
                      )}
                    </div>

                    {/* Beskrivelse */}
                    {previewData.description && (
                      <div className="mb-6">
                        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">{isDa ? 'Beskrivelse' : 'Description'}</p>
                        <p className="text-sm text-gray-700 dark:text-gray-300">{previewData.description}</p>
                      </div>
                    )}

                    {/* Lines table — receipt style */}
                    <div className="mb-6">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-gray-200 dark:border-gray-700">
                            <th className="text-left py-2 px-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">{isDa ? 'Konto' : 'Account'}</th>
                            <th className="text-left py-2 px-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">{isDa ? 'Beskrivelse' : 'Description'}</th>
                            <th className="text-right py-2 px-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">{isDa ? 'Debet' : 'Debit'}</th>
                            <th className="text-right py-2 px-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">{isDa ? 'Kredit' : 'Credit'}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {previewData.lines.map((line, idx) => (
                            <tr key={idx} className="border-b border-gray-100 dark:border-gray-700/50">
                              <td className="py-2 px-1 font-mono text-xs text-gray-600 dark:text-gray-400">{line.accountNumber || '—'}</td>
                              <td className="py-2 px-1 text-gray-700 dark:text-gray-300">{line.description || line.accountName || '—'}</td>
                              <td className="py-2 px-1 text-right tabular-nums text-gray-700 dark:text-gray-300">{line.debit ? tc(line.debit) : '—'}</td>
                              <td className="py-2 px-1 text-right tabular-nums text-gray-700 dark:text-gray-300">{line.credit ? tc(line.credit) : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Totals — receipt style */}
                    <div className="flex justify-end mb-6">
                      <div className="w-64 space-y-1.5">
                        <div className="flex justify-between text-sm">
                          <span className="text-gray-500 dark:text-gray-400">{isDa ? 'Subtotal (exkl. moms)' : 'Subtotal (excl. VAT)'}</span>
                          <span className="tabular-nums text-gray-700 dark:text-gray-300">{tc(previewData.subtotal)}</span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-gray-500 dark:text-gray-400">{isDa ? 'Moms' : 'VAT'}</span>
                          <span className="tabular-nums text-gray-700 dark:text-gray-300">{tc(previewData.vatTotal)}</span>
                        </div>
                        <div className="border-t border-gray-200 dark:border-gray-700 pt-1.5 flex justify-between">
                          <span className="font-bold text-gray-900 dark:text-white">{isDa ? 'Total' : 'Total'}</span>
                          <span className="font-bold text-lg text-[#0d9488] dark:text-[#2dd4bf] tabular-nums">{tc(previewData.total)}</span>
                        </div>
                        {previewData.currency !== 'DKK' && (
                          <p className="text-xs text-gray-400 dark:text-gray-500 pt-1">{isDa ? 'Alle beløb i DKK' : 'All amounts in DKK'}</p>
                        )}
                      </div>
                    </div>

                    {/* Footer */}
                    <div className="border-t border-gray-200 dark:border-gray-700 pt-4 text-center">
                      <p className="text-xs text-gray-400 dark:text-gray-500">AlphaFlow Regnskab & Bogføring</p>
                    </div>
                  </div>

                  {/* ── ANNULLERET stamp — bold semi-transparent red text in
                      ALL CAPS across the preview (only when cancelled) ── */}
                  {previewData.cancelled && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none" aria-hidden="true">
                      <div className="-rotate-12 flex flex-col items-center gap-2">
                        <span
                          className="font-extrabold uppercase tracking-[0.18em] text-center leading-none text-6xl sm:text-7xl text-red-600/80 dark:text-red-500/80"
                          style={{ textShadow: '0 2px 24px rgba(220, 38, 38, 0.25)' }}
                        >
                          Annulleret
                        </span>
                        <span className="border-4 border-red-600/60 dark:border-red-500/60 rounded-md px-4 py-1 text-sm font-bold uppercase tracking-[0.3em] text-red-600/80 dark:text-red-500/80">
                          {isDa ? 'Neutraliseret af modpostering' : 'Neutralised by reversal'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

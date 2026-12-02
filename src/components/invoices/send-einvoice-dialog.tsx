'use client';

import { useState, useCallback, useEffect } from 'react';
import { useTranslation } from '@/lib/use-translation';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Send,
  Loader2,
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  Building2,
  FileText,
  ChevronDown,
  Globe,
  Settings,
  Link2,
  Zap,
  Mail,
} from 'lucide-react';
import { toast } from '@/lib/hermes-toast';

// ── Types ──────────────────────────────────────────────────────────

interface Invoice {
  id: string;
  invoiceNumber: string;
  customerName: string;
  customerAddress: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  customerCvr: string | null;
  issueDate: string;
  dueDate: string;
  lineItems: any;
  subtotal: number;
  vatTotal: number;
  total: number;
  status: string;
  notes: string | null;
  createdAt: string;
  /** 'INVOICE' (default) | 'CREDIT_NOTE' — drives button labels & dialog title */
  documentType?: string;
  // R9: linked contact's e-invoicing endpoint info. Used to pick the
  // correct routing scheme (CVR / GLN / SE / P-nummer) for the preflight
  // participant lookup and to relax the "missing CVR" gate to a
  // "missing ANY endpoint" gate.
  contact?: {
    id: string;
    gln: string | null;
    seNumber: string | null;
    pNumber: string | null;
    einvoiceEndpointScheme: string | null;
  } | null;
}

interface CompanyInfo {
  cvrNumber: string;
  address: string;
  phone: string;
  email: string;
  bankName: string;
  bankAccount: string;
  bankRegistration: string;
  bankIban: string | null;
}

interface EInvoiceConfig {
  enabled: boolean;
  defaultChannel: string | null;
  endpointId: string | null;
  gln: string | null;
  peppolAs4Id: string | null;
  registrationNo: string | null;
  autoSendOnFinalize: boolean;
  // Sproom (Access Point — Peppol + NemHandel)
  sproomChildCompanyId?: string | null;
  sproomConnectedAt?: string | null;
  sproomNemHandelRegistered?: boolean;
  sproomPeppolRegistered?: boolean;
  // Platform-resolved AP state. Sproom is the only AP, so 'simulation'
  // indicates Sproom isn't configured (no SPROOM_API_TOKEN
  // in .env) — sends will be simulated locally.
  activeAccessPoint?: 'sproom' | 'simulation';
}

interface SendEInvoiceDialogProps {
  invoice: Invoice | null;
  companyInfo: CompanyInfo | null;
  einvoiceConfig: EInvoiceConfig | null;
  onClose: () => void;
  onSuccess: () => void;
}

// ── Component ──────────────────────────────────────────────────────

export function SendEInvoiceDialog({
  invoice,
  companyInfo,
  einvoiceConfig,
  onClose,
  onSuccess,
}: SendEInvoiceDialogProps) {
  const { language, tc } = useTranslation();
  const isDa = language === 'da';

  // ── Document type ──
  // Determines whether labels say "Faktura"/"Invoice" or "Kreditnota"/"Credit Note".
  // The OIOUBL generator translates this to InvoiceTypeCode 380 (invoice) vs 381 (credit note).
  const isCreditNote = invoice?.documentType === 'CREDIT_NOTE';
  // Reusable noun for the document being sent — used in dialog title,
  // button labels, success/error toasts, etc.
  const docNounDa = isCreditNote ? 'kreditnota' : 'faktura';
  const docNounEn = isCreditNote ? 'credit note' : 'invoice';
  const docNounDaCap = isCreditNote ? 'Kreditnota' : 'Faktura';
  const docNounEnCap = isCreditNote ? 'Credit Note' : 'Invoice';

  // ── State ──
  const [channel, setChannel] = useState<string>(
    einvoiceConfig?.defaultChannel || 'SPROOM_AUTO'
  );
  const [isSending, setIsSending] = useState(false);
  const [isSent, setIsSent] = useState(false);
  const [sendResult, setSendResult] = useState<{
    messageId: string;
    channel: string;
    sentAt: string;
    status?: string;
  } | null>(null);
  const [xmlPreview, setXmlPreview] = useState<string | null>(null);
  const [showXmlPreview, setShowXmlPreview] = useState(false);
  const [isLoadingXml, setIsLoadingXml] = useState(false);

  // ── Pre-flight participant reachability check ──
  // Runs when an e-invoice channel (SPROOM_AUTO/PEPPOL) is selected and the
  // customer has an endpoint identifier. Always calls /api/sproom/participants
  // (Sproom is the only Access Point). If the recipient is NOT on the
  // Peppol/NemHandel network, we show a warning with a one-click switch
  // to PDF email.
  const [preflightResult, setPreflightResult] = useState<{ exists: boolean; checkedKey: string } | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightDismissed, setPreflightDismissed] = useState(false);

  // ── Active Access Point detection ──
  // Sproom is the only Access Point. apConnected is true when the
  // company has a Sproom child company (created via the settings UI).
  const apName = 'Sproom';
  const apConnected = !!einvoiceConfig?.sproomChildCompanyId;

  const isEmailChannel = channel === 'EMAIL';
  // Sproom is the only Access Point. Two e-invoice channels:
  //   - 'SPROOM_AUTO' = Sproom Auto (default — OIOUBL for DK, Peppol BIS for cross-border)
  //   - 'PEPPOL'      = Sproom Peppol (force Peppol BIS 3)
  // Both route through sproomClient.sendDocument() in processEInvoiceSend().
  const isEInvoiceChannel = channel === 'SPROOM_AUTO' || channel === 'PEPPOL';

  // ── R9: scheme-aware recipient endpoint ──
  // Erhvervsstyrelsen requires AlphaFlow to support all 4 endpoint types
  // (CVR, GLN/EAN, SE, P-nummer). The contact's preferred scheme
  // (contact.einvoiceEndpointScheme) determines which identifier we route
  // to. The user can override the scheme via the dropdown — e.g. send to
  // the GLN even though the contact defaults to CVR.
  //
  // We resolve the { scheme, identifier } pair from the contact's
  // preferred scheme, falling back to CVR (invoice.customerCvr) when no
  // contact is linked or the contact has no preference.
  const contactEndpointScheme = invoice?.contact?.einvoiceEndpointScheme || null;
  const [overrideScheme, setOverrideScheme] = useState<string | null>(null);
  const activeScheme = overrideScheme || contactEndpointScheme || 'DK:CVR';

  // Map the active scheme to the actual identifier value + a Peppol
  // ISO-6523 ICD code (for display) + a NHR lookup scheme (for the
  // preflight participant check).
  const endpointInfo = (() => {
    const cvr = invoice?.customerCvr || '';
    switch (activeScheme) {
      case 'DK:GLN':
        return {
          scheme: 'DK:GLN' as const,
          nhrScheme: 'DK:GLN',
          identifier: invoice?.contact?.gln || '',
          peppolIcd: '0088',
          label: 'GLN / EAN',
        };
      case 'DK:SE':
        return {
          scheme: 'DK:SE' as const,
          nhrScheme: 'DK:SE',
          identifier: invoice?.contact?.seNumber || '',
          peppolIcd: '9901',
          label: 'SE-nummer',
        };
      case 'DK:P':
        return {
          scheme: 'DK:P' as const,
          nhrScheme: 'DK:P',
          identifier: invoice?.contact?.pNumber || '',
          peppolIcd: '9904',
          label: 'P-nummer',
        };
      case 'DK:CVR':
      default:
        return {
          scheme: 'DK:CVR' as const,
          nhrScheme: 'DK:CVR',
          identifier: cvr,
          peppolIcd: '0184',
          label: 'CVR',
        };
    }
  })();

  // R9: the gate is now "missing ANY endpoint" — block sending only if
  // the resolved identifier for the active scheme is empty. The user can
  // switch schemes via the dropdown to find one that's populated.
  const hasEndpoint = !!endpointInfo.identifier && endpointInfo.identifier.trim() !== '';
  const missingEndpoint = isEInvoiceChannel && !hasEndpoint;
  const showPreflightWarning =
    isEInvoiceChannel &&
    preflightResult?.exists === false &&
    !preflightDismissed &&
    hasEndpoint &&
    apConnected;

  // ── Pre-flight: check if the recipient can receive e-invoices ──
  // Only runs for e-invoice channels (SPROOM_AUTO/PEPPOL) when Sproom is
  // connected and the customer has an endpoint identifier. Non-blocking:
  // if it fails or says "not reachable", the user can still force the send.
  const runPreflight = useCallback(async (nhrScheme: string, identifier: string) => {
    if (!identifier || !identifier.trim()) return;
    setPreflightLoading(true);
    setPreflightDismissed(false);
    const checkKey = `${nhrScheme}:${identifier.trim()}`;
    try {
      // R9: use the contact's preferred scheme (DK:CVR / DK:GLN / DK:SE /
      // DK:P) for the NHR participant lookup, instead of hardcoding
      // DK:CVR. The /api/sproom/participants route forwards the scheme
      // to Sproom's participant lookup.
      const res = await fetch('/api/sproom/participants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheme: nhrScheme,
          identifier: identifier.trim(),
          countryCode: 'DK',
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setPreflightResult({ exists: !!data.exists, checkedKey: checkKey });
      } else {
        // On error, don't block — just don't show the warning
        setPreflightResult(null);
      }
    } catch {
      setPreflightResult(null);
    } finally {
      setPreflightLoading(false);
    }
  }, []);

  // Run preflight when channel, invoice, or active scheme changes (only
  // for e-invoice channels). Re-runs when the resolved endpoint key
  // changes so switching schemes re-checks reachability.
  useEffect(() => {
    if (isEInvoiceChannel && hasEndpoint && apConnected) {
      const checkKey = `${endpointInfo.nhrScheme}:${endpointInfo.identifier.trim()}`;
      if (preflightResult?.checkedKey !== checkKey) {
        runPreflight(endpointInfo.nhrScheme, endpointInfo.identifier);
      }
    } else {
      // Reset when switching to EMAIL channel or no endpoint
      setPreflightResult(null);
      setPreflightDismissed(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, activeScheme, endpointInfo.identifier, endpointInfo.nhrScheme, isEInvoiceChannel, apConnected, hasEndpoint]);

  // ── Fetch XML preview (before early return) ──
  const handlePreviewXml = useCallback(async () => {
    if (!invoice || !companyInfo) return;
    setIsLoadingXml(true);
    setShowXmlPreview(true);
    try {
      const res = await fetch(
        `/api/invoices/${invoice.id}/oioubl?channel=${channel}`,
      );
      if (res.ok) {
        const text = await res.text();
        setXmlPreview(text);
      } else {
        setXmlPreview(null);
      }
    } catch {
      setXmlPreview(null);
    } finally {
      setIsLoadingXml(false);
    }
  }, [invoice, companyInfo, channel]);

  // ── Send (e-invoice or email, before early return) ──
  const handleSend = useCallback(async () => {
    if (!invoice) return;
    setIsSending(true);
    try {
      // EMAIL channel: use the legacy PDF email route (POST /api/invoices/{id}/send)
      // E-invoice channels: use the e-invoice queue route (POST /api/invoices/{id}/send-einvoice)
      const endpoint = isEmailChannel
        ? `/api/invoices/${invoice.id}/send`
        : `/api/invoices/${invoice.id}/send-einvoice`;
      const payload = isEmailChannel
        ? { language: isDa ? 'da' : 'en' }  // subject/message optional, defaults are fine
        : {
            channel,
            // R9: forward the user's scheme override (if any) so the
            // backend routes via the chosen endpoint type instead of the
            // contact's default. Only sent when the user explicitly picked
            // a different scheme in the dropdown.
            ...(overrideScheme && overrideScheme !== contactEndpointScheme
              ? { endpointScheme: overrideScheme }
              : {}),
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || (isDa ? `Kunne ikke sende ${docNounDa}` : `Failed to send ${docNounEn}`));
      }

      const data = await res.json();

      if (isEmailChannel) {
        // Email route returns { success, sentTo, invoiceNumber, logId }
        setSendResult({
          messageId: data.sentTo || '',  // reuse field for email address
          channel: 'EMAIL',
          sentAt: new Date().toISOString(),
        });
        setIsSent(true);
        toast.success(
          isDa ? 'Faktura sendt via e-mail!' : 'Invoice sent via email!',
          {
            description: isDa
              ? `${invoice.invoiceNumber} er sendt til ${data.sentTo}`
              : `${invoice.invoiceNumber} has been sent to ${data.sentTo}`,
          },
        );
      } else {
        // E-invoice route returns { sending: {...}, error?: string }
        // The API transmits to Sproom synchronously, so the status is
        // DELIVERED (success) or FAILED (error) by the time we get here —
        // not PENDING.
        const sendStatus = data.sending?.status as string | undefined;
        const transmissionError = data.error as string | undefined;

        setSendResult({
          messageId: data.sending?.messageId || data.messageId || '',
          channel,
          sentAt: new Date().toISOString(),
          status: data.sending?.status as string | undefined,
        });
        setIsSent(true);

        if (sendStatus === 'FAILED' || transmissionError) {
          toast.error(
            isDa ? `E-${docNounDa} kunne ikke sendes` : `E-${docNounEn} could not be sent`,
            {
              description: transmissionError || (isDa
                ? 'Afsendelsen fejlede. Se afsendelseshistorik for detaljer.'
                : 'Transmission failed. See send history for details.'),
            },
          );
        } else if (sendStatus === 'DELIVERED') {
          toast.success(
            isDa ? `E-${docNounDa} sendt!` : `E-${docNounEn} sent!`,
            {
              description: isDa
                ? `${invoice.invoiceNumber} er afleveret til ${apName}. Klik "Send-historik" for at se status.`
                : `${invoice.invoiceNumber} delivered to ${apName}. Click "Send history" to see status.`,
            },
          );
        } else {
          // Still PENDING or SENDING — fallback message
          toast.success(
            isDa ? `E-${docNounDa} afsendt!` : `E-${docNounEn} sent!`,
            {
              description: isDa
                ? `${invoice.invoiceNumber} sendes via ${channel === 'SPROOM_AUTO' ? `${apName} (Auto)` : `${apName} (Peppol)`}. Klik "Send-historik" for at se status.`
                : `${invoice.invoiceNumber} sending via ${channel === 'SPROOM_AUTO' ? `${apName} (Auto)` : `${apName} (Peppol)`}. Click "Send history" to see status.`,
            },
          );
        }
      }
      onSuccess();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : (isDa ? `Kunne ikke sende ${docNounDa}` : `Failed to send ${docNounEn}`),
      );
    } finally {
      setIsSending(false);
    }
  }, [invoice, channel, isEmailChannel, isDa, onSuccess]);

  // ── Close & reset ──
  const handleClose = useCallback(() => {
    setIsSent(false);
    setSendResult(null);
    setShowXmlPreview(false);
    setXmlPreview(null);
    setPreflightResult(null);
    setPreflightDismissed(false);
    onClose();
  }, [onClose]);

  // ── Early return ──
  if (!invoice) return null;

  const config = einvoiceConfig;

  // ── Warnings ──
  const isNotEnabled = !config?.enabled;
  // R9: For e-invoice channels, require ANY endpoint identifier
  // (CVR / GLN / SE / P-nummer) — not just CVR. `missingEndpoint` is
  // computed above from the active scheme + contact info. For EMAIL
  // channel: require email.
  const missingEmail = isEmailChannel && !invoice.customerEmail;
  // E-invoicing must be enabled only for e-invoice channels (EMAIL doesn't need it)
  const canSend = (isEmailChannel || !isNotEnabled) && !missingEndpoint && !missingEmail;

  return (
    <Dialog open={!!invoice} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent className="sm:max-w-lg w-[95vw] p-0 gap-0 overflow-hidden bg-white dark:bg-[#1a1f1e] rounded-2xl shadow-2xl border border-gray-200 dark:border-white/10">
        <div className="w-full overflow-hidden">
          {/* ── Header ── */}
          <div className="bg-gradient-to-r from-[#0d9488] to-[#14b8a6] dark:from-[#0f766e] dark:to-[#0d9488] px-6 py-5">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-white/20 flex items-center justify-center shrink-0">
                {isSent ? (
                  <CheckCircle2 className="h-5 w-5 text-white" />
                ) : (
                  <Send className="h-5 w-5 text-white" />
                )}
              </div>
              <div>
                <h2 className="text-lg font-semibold text-white">
                  {isSent
                    ? (isDa ? `E-${docNounDa} sendt` : `E-${docNounEn} sent`)
                    : (isDa ? `Send e-${docNounDa}` : `Send e-${docNounEn}`)
                  }
                </h2>
                <p className="text-sm text-white/80 mt-0.5">
                  {isDa
                    ? `${docNounDaCap} ${invoice.invoiceNumber} — ${invoice.customerName}`
                    : `${docNounEnCap} ${invoice.invoiceNumber} — ${invoice.customerName}`
                  }
                </p>
              </div>
            </div>
          </div>

          {/* ── Body ── */}
          <div className="p-6 space-y-4">
            {/* Not enabled warning */}
            {isNotEnabled && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 p-4 flex items-start gap-3">
                <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                    {isDa ? 'E-faktura er ikke aktiveret' : 'E-invoicing is not enabled'}
                  </p>
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                    {isDa
                      ? 'E-faktura er ikke aktiveret for denne virksomhed. Du skal konfigurere e-faktura-indstillinger først.'
                      : 'E-invoicing is not enabled for this company. You need to configure e-invoicing settings first.'
                    }
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3 border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/30 gap-2"
                    onClick={() => {
                      handleClose();
                      // Navigate to settings - parent component should handle this
                      window.location.hash = '#settings-einvoice';
                    }}
                  >
                    <Settings className="h-3.5 w-3.5" />
                    {isDa ? 'Åbn indstillinger' : 'Open settings'}
                  </Button>
                </div>
              </div>
            )}

            {/* Missing endpoint warning (e-invoice channels only) — R9 */}
            {missingEndpoint && !isNotEnabled && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 p-4 flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                    {isDa ? 'Modtager mangler e-faktura endpoint' : 'Recipient missing e-invoice endpoint'}
                  </p>
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                    {isDa
                      ? `E-faktura kræver et modtager-endpoint (CVR, GLN/EAN, SE eller P-nummer). Den valgte scheme "${activeScheme}" har ingen værdi på kunden. Tilføj et endpoint på kontakten, vælg en anden scheme, eller vælg "E-mail (PDF)" kanalen.`
                      : `E-invoicing requires a recipient endpoint (CVR, GLN/EAN, SE, or P-nummer). The selected scheme "${activeScheme}" has no value on the customer. Add an endpoint on the contact, choose a different scheme, or pick the "Email (PDF)" channel.`
                    }
                  </p>
                </div>
              </div>
            )}

            {/* Missing email warning (EMAIL channel only) */}
            {missingEmail && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 p-4 flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                    {isDa ? 'Modtager mangler e-mailadresse' : 'Recipient missing email address'}
                  </p>
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                    {isDa
                      ? 'E-mail-kanalen kræver en e-mailadresse på fakturaen eller kontakten.'
                      : 'The email channel requires an email address on the invoice or contact.'
                    }
                  </p>
                </div>
              </div>
            )}

            {/* Pre-flight: recipient not reachable on Peppol/NemHandel */}
            {showPreflightWarning && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 p-4 flex items-start gap-3">
                <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                    {isDa ? 'Modtager kan ikke modtage e-fakturaer' : 'Recipient cannot receive e-invoices'}
                  </p>
                  <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                    {isDa
                      ? `${endpointInfo.label} ${endpointInfo.identifier} er ikke registreret på Peppol/NemHandel-netværket. E-fakturaen vil blive afvist af ${apName}.`
                      : `${endpointInfo.label} ${endpointInfo.identifier} is not registered on the Peppol/NemHandel network. The e-invoice will be rejected by ${apName}.`
                    }
                  </p>
                  <div className="flex gap-2 mt-3">
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/30 gap-2"
                      onClick={() => setChannel('EMAIL')}
                    >
                      <Mail className="h-3.5 w-3.5" />
                      {isDa ? 'Send som PDF-e-mail i stedet' : 'Send as PDF email instead'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/30"
                      onClick={() => setPreflightDismissed(true)}
                    >
                      {isDa ? 'Send alligevel' : 'Send anyway'}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Success state */}
            {isSent && sendResult && (
              <div className="rounded-xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800/40 p-4 flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0 space-y-2">
                  <p className="text-sm font-semibold text-emerald-800 dark:text-emerald-300">
                    {sendResult.channel === 'EMAIL'
                      ? (isDa ? `${docNounDaCap} sendt via e-mail` : `${docNounEnCap} sent via email`)
                      : (isDa ? `E-${docNounDa} sat i kø` : `E-${docNounEn} queued`)
                    }
                  </p>
                  <div className="space-y-1 text-xs text-emerald-700 dark:text-emerald-400">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{isDa ? 'Kanal' : 'Channel'}</span>
                      <Badge variant="outline" className="text-[10px] px-2 border-emerald-300 dark:border-emerald-700">
                        {sendResult.channel === 'EMAIL' ? (isDa ? 'E-mail (PDF)' : 'Email (PDF)') : sendResult.channel === 'SPROOM_AUTO' ? `${apName} (Auto)` : `${apName} (Peppol)`}
                      </Badge>
                    </div>
                    {sendResult.messageId && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">
                          {sendResult.channel === 'EMAIL' ? (isDa ? 'Sendt til' : 'Sent to') : (isDa ? 'Besked-ID' : 'Message ID')}
                        </span>
                        {sendResult.channel === 'EMAIL'
                          ? <span className="truncate ml-2">{sendResult.messageId}</span>
                          : <code className="font-mono text-[10px]">{sendResult.messageId}</code>
                        }
                      </div>
                    )}
                    {sendResult.channel !== 'EMAIL' && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{isDa ? 'Status' : 'Status'}</span>
                        <span className="font-medium">
                          {sendResult.status === 'FAILED'
                            ? (isDa ? 'Fejlet — se Send-historik' : 'Failed — see Send history')
                            : sendResult.status === 'DELIVERED'
                              ? (isDa ? `Afleveret til ${apName}` : `Delivered to ${apName}`)
                              : (isDa ? 'Sendt — se Send-historik for status' : 'Sent — see Send history for status')}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{isDa ? 'Sendt' : 'Sent'}</span>
                      <span>{new Date(sendResult.sentAt).toLocaleString(isDa ? 'da-DK' : 'en-GB')}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Invoice info badges */}
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="text-xs font-medium gap-1 bg-[#0d9488]/10 text-[#0d9488] border border-[#0d9488]/20">
                <FileText className="h-3 w-3" />
                {invoice.invoiceNumber}
              </Badge>
              <Badge variant="secondary" className="text-xs font-medium gap-1">
                {tc(invoice.total)}
              </Badge>
            </div>

            {/* Recipient info */}
            <div className="rounded-lg bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 p-3">
              <div className="flex items-start gap-3">
                <Building2 className="h-4 w-4 text-gray-400 dark:text-gray-500 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0 space-y-1">
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {isDa ? 'Modtager' : 'Recipient'}
                  </p>
                  <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                    {invoice.customerName}
                  </p>
                  {invoice.customerCvr && (
                    <p className="text-xs text-muted-foreground">
                      {isDa ? 'CVR' : 'CVR'}: {invoice.customerCvr}
                    </p>
                  )}
                  {/* R9: show the contact's other endpoint identifiers */}
                  {invoice.contact?.gln && (
                    <p className="text-xs text-muted-foreground">
                      GLN/EAN: {invoice.contact.gln}
                    </p>
                  )}
                  {invoice.contact?.seNumber && (
                    <p className="text-xs text-muted-foreground">
                      {isDa ? 'SE-nr.' : 'SE'}: {invoice.contact.seNumber}
                    </p>
                  )}
                  {invoice.contact?.pNumber && (
                    <p className="text-xs text-muted-foreground">
                      {isDa ? 'P-nr.' : 'P-nummer'}: {invoice.contact.pNumber}
                    </p>
                  )}
                  {invoice.customerEmail && (
                    <p className="text-xs text-muted-foreground truncate">{invoice.customerEmail}</p>
                  )}
                </div>
              </div>
            </div>

            {/* R9: Endpoint scheme selector (e-invoice channels only) */}
            {!isSent && isEInvoiceChannel && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  {isDa ? 'Modtager-endpoint' : 'Recipient endpoint'}
                </label>
                <Select
                  value={activeScheme}
                  onValueChange={(val) => setOverrideScheme(val)}
                >
                  <SelectTrigger className="bg-white dark:bg-white/5 border-gray-200 dark:border-white/10">
                    <div className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-muted-foreground" />
                      <SelectValue />
                    </div>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="DK:CVR">
                      <span>
                        CVR{invoice.customerCvr ? ` — ${invoice.customerCvr}` : ''}
                      </span>
                    </SelectItem>
                    <SelectItem value="DK:GLN" disabled={!invoice.contact?.gln}>
                      <span>
                        GLN / EAN{invoice.contact?.gln ? ` — ${invoice.contact.gln}` : (isDa ? ' (ikke angivet)' : ' (not set)')}
                      </span>
                    </SelectItem>
                    <SelectItem value="DK:SE" disabled={!invoice.contact?.seNumber}>
                      <span>
                        SE-nummer{invoice.contact?.seNumber ? ` — ${invoice.contact.seNumber}` : (isDa ? ' (ikke angivet)' : ' (not set)')}
                      </span>
                    </SelectItem>
                    <SelectItem value="DK:P" disabled={!invoice.contact?.pNumber}>
                      <span>
                        P-nummer{invoice.contact?.pNumber ? ` — ${invoice.contact.pNumber}` : (isDa ? ' (ikke angivet)' : ' (not set)')}
                      </span>
                    </SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {isDa
                    ? `AlphaFlow understøtter alle 4 endpoint-typer (CVR, GLN/EAN, SE, P-nummer). Den valgte scheme bruges til routing på Peppol/NemHandel.${contactEndpointScheme ? ` Kontaktens standard er ${contactEndpointScheme}.` : ''}`
                    : `AlphaFlow supports all 4 endpoint types (CVR, GLN/EAN, SE, P-nummer). The selected scheme is used for Peppol/NemHandel routing.${contactEndpointScheme ? ` Contact default is ${contactEndpointScheme}.` : ''}`}
                </p>
              </div>
            )}

            {/* Channel selection */}
            {!isSent && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  {isDa ? 'Afsendelseskanal' : 'Sending channel'}
                </label>
                <Select value={channel} onValueChange={setChannel} disabled={isNotEnabled && !isEmailChannel}>
                  <SelectTrigger className="bg-white dark:bg-white/5 border-gray-200 dark:border-white/10">
                    <div className="flex items-center gap-2">
                      <Globe className="h-4 w-4 text-muted-foreground" />
                      <SelectValue />
                    </div>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="SPROOM_AUTO">
                      <div className="flex items-center gap-2">
                        <Link2 className="h-3.5 w-3.5 text-violet-500" />
                        <span>Sproom ({isDa ? 'Auto Peppol+NemHandel' : 'Auto Peppol+NemHandel'})</span>
                        {apConnected && (
                          <Badge className="bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 text-[8px] px-1 py-0">
                            <Zap className="h-2.5 w-2.5" />
                            {isDa ? 'FORBUNDET' : 'LIVE'}
                          </Badge>
                        )}
                      </div>
                    </SelectItem>
                    <SelectItem value="PEPPOL">
                      <div className="flex items-center gap-2">
                        <Globe className="h-3.5 w-3.5 text-blue-500" />
                        <span>Sproom ({isDa ? 'Peppol' : 'Peppol'})</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="EMAIL">
                      <div className="flex items-center gap-2">
                        <Mail className="h-3.5 w-3.5 text-blue-400" />
                        <span>{isDa ? 'E-mail (PDF)' : 'Email (PDF)'}</span>
                      </div>
                    </SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {channel === 'SPROOM_AUTO' && isDa && 'Standard. Sproom vælger automatisk OIOUBL for danske modtagere (NemHandel) og Peppol BIS 3 for internationale modtagere.'}
                  {channel === 'SPROOM_AUTO' && !isDa && 'Default. Sproom auto-selects OIOUBL for Danish recipients (NemHandel) and Peppol BIS 3 for international recipients.'}
                  {channel === 'PEPPOL' && isDa && 'Tving Peppol BIS 3-format. Brug kun til internationale sends hvor modtageren eksplicit kræver Peppol.'}
                  {channel === 'PEPPOL' && !isDa && 'Force Peppol BIS 3 format. Only use for international sends where the recipient explicitly requires Peppol.'}
                  {channel === 'EMAIL' && isDa && 'Sender fakturaen som PDF vedhæftning til kundens e-mailadresse. Kræver ikke Sproom/NemHandel.'}
                  {channel === 'EMAIL' && !isDa && 'Sends the invoice as a PDF attachment to the customer\'s email address. Does not require Sproom/NemHandel.'}
                </p>
                {channel === 'SPROOM_AUTO' && !apConnected && (
                  <div className="rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 p-2 mt-1.5 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {isDa
                      ? `${apName} er ikke forbundet. Afsendelse vil bruge simulationstilstand. Forbind ${apName} i indstillinger.`
                      : `${apName} is not connected. Sending will use simulation mode. Connect ${apName} in settings.`}
                  </div>
                )}
                {/* Pre-flight loading indicator */}
                {preflightLoading && isEInvoiceChannel && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {isDa ? 'Tjekker om modtager kan modtage e-fakturaer...' : 'Checking if recipient can receive e-invoices...'}
                  </div>
                )}
                {/* Pre-flight OK indicator */}
                {isEInvoiceChannel && preflightResult?.exists === true && !preflightLoading && (
                  <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 mt-1">
                    <CheckCircle2 className="h-3 w-3" />
                    {isDa ? 'Modtager er registreret på Peppol/NemHandel-netværket' : 'Recipient is registered on the Peppol/NemHandel network'}
                  </div>
                )}
              </div>
            )}

            {/* XML preview (collapsible) — hidden for EMAIL channel */}
            {!isSent && companyInfo && !isEmailChannel && (
              <Collapsible open={showXmlPreview} onOpenChange={setShowXmlPreview}>
                <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors w-full">
                  <ChevronDown className={`h-3 w-3 transition-transform ${showXmlPreview ? 'rotate-180' : ''}`} />
                  {isDa ? 'Forhåndsvis XML' : 'Preview XML'}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-2 space-y-2">
                    {!showXmlPreview ? null : isLoadingXml ? (
                      <div className="flex items-center justify-center py-8">
                        <Loader2 className="h-5 w-5 text-[#0d9488] animate-spin" />
                      </div>
                    ) : xmlPreview ? (
                      <pre className="text-xs bg-gray-50 dark:bg-white/5 rounded-lg p-3 overflow-auto max-h-64 font-mono whitespace-pre-wrap break-all text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-white/10">
                        {xmlPreview}
                      </pre>
                    ) : (
                      <p className="text-xs text-muted-foreground p-3">
                        {isDa
                          ? 'Kunne ikke indlæse XML-forhåndsvisning.'
                          : 'Could not load XML preview.'}
                      </p>
                    )}
                    {!showXmlPreview || xmlPreview ? null : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full"
                        onClick={handlePreviewXml}
                        disabled={isLoadingXml}
                      >
                        {isLoadingXml ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                        ) : null}
                        {isDa ? 'Indlæs XML-forhåndsvisning' : 'Load XML preview'}
                      </Button>
                    )}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}

            {/* Sender info */}
            {companyInfo && (
              <div className="rounded-lg bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 p-3">
                <div className="flex items-start gap-3">
                  <Building2 className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0 space-y-1">
                    <p className="text-xs text-muted-foreground">
                      {isDa ? 'Afsender' : 'Sender'}
                    </p>
                    <p className="text-sm font-medium text-gray-900 dark:text-white">
                      {companyInfo.address || ''} · CVR: {companyInfo.cvrNumber}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ── Footer ── */}
          <div className="px-6 py-4 bg-gray-50 dark:bg-white/[0.02] border-t border-gray-100 dark:border-white/5 flex items-center justify-end gap-2 rounded-b-2xl">
            <Button
              variant="ghost"
              onClick={handleClose}
              disabled={isSending}
              className="text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
            >
              {isDa ? (isSent ? 'Luk' : 'Annuller') : (isSent ? 'Close' : 'Cancel')}
            </Button>
            {!isSent && (
              <Button
                onClick={handleSend}
                disabled={isSending || !canSend}
                className="bg-[#0d9488] hover:bg-[#0f766e] text-white gap-2 min-w-[140px]"
              >
                {isSending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isEmailChannel ? (
                  <Mail className="h-4 w-4" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                {isSending
                  ? (isDa ? 'Sender...' : 'Sending...')
                  : isEmailChannel
                    ? (isDa ? 'Send e-mail' : 'Send email')
                    : (isDa ? `Send e-${docNounDa}` : `Send e-${docNounEn}`)
                }
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

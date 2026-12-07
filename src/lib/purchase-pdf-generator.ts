/**
 * Purchase Invoice PDF Generator
 *
 * Generates a professional PDF for manually created purchase invoices
 * (and purchase credit notes), showing all journal entry lines
 * (account number, account name, debit, credit, VAT code) plus totals.
 *
 * Layout mirrors src/lib/pdf-generator.ts (sales invoice) so the two
 * documents share the same teal-on-white visual identity.
 *
 * SERVER-SIDE ONLY — do not import on the client.
 */

import { PDFDocument, PDFPage, PDFFont, rgb, StandardFonts } from 'pdf-lib';
import { formatNumberForPDF, getCurrencyConfig } from './currency-utils';
import { logger } from '@/lib/logger';

// ── Types ────────────────────────────────────────────────────────────────────

export interface PurchaseInvoiceData {
  supplierName: string;
  /** Leverandørens fakturanummer — vises som "Ref. nr." */
  supplierInvoiceNumber?: string | null;
  date: Date | string;
  description: string;
  currency: string;
  exchangeRate?: number | null;
  isCreditNote: boolean;
  lines: Array<{
    accountNumber: string;
    accountName: string;
    debit: number;
    credit: number;
    vatCode?: string | null;
    description?: string | null;
  }>;
  subtotal: number;
  vatTotal: number;
  total: number;
  companyInfo: {
    companyName: string;
    address: string;
    cvrNumber: string;
    email: string;
    phone: string;
  };
}

// ── Colors (mirror pdf-generator.ts) ─────────────────────────────────────────

const C = {
  teal:       rgb(0.051, 0.58, 0.533),   // #0d9488
  tealDark:   rgb(0.059, 0.464, 0.431),  // #0f766e
  text:       rgb(0.122, 0.122, 0.122),  // #1f2937
  textMid:    rgb(0.420, 0.420, 0.420),  // #6b7280
  textMuted:  rgb(0.690, 0.659, 0.620),  // #b0a89e
  border:     rgb(0.898, 0.902, 0.906),  // #e5e7eb
  borderLt:   rgb(0.953, 0.953, 0.953),  // #f3f4f6
  headerBg:   rgb(0.976, 0.976, 0.976),  // #f9fafb
  notesBg:    rgb(1.0, 0.992, 0.922),    // #fefce8
  white:      rgb(1, 1, 1),
};

// ── Layout (mirror pdf-generator.ts) ─────────────────────────────────────────

const PW = 595.28;
const PH = 841.89;
const ML = 50;
const MR = 50;
const CW = PW - ML - MR;
const MT = 72;
const MB = 50;
const COL_GAP = 40;
const HALF = (CW - COL_GAP) / 2;

// ── Main ─────────────────────────────────────────────────────────────────────

export async function generatePurchasePDF(
  data: PurchaseInvoiceData
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fR = await doc.embedFont(StandardFonts.Helvetica);
  const fB = await doc.embedFont(StandardFonts.HelveticaBold);
  const fI = await doc.embedFont(StandardFonts.HelveticaOblique);

  // Journal entry lines are always stored in DKK (Danish bookkeeping
  // law — the JournalEntry.currency/exchangeRate fields capture the
  // original supplier currency metadata). The PDF displays amounts in
  // DKK so the line items and totals match exactly; the original
  // currency + exchange rate are surfaced in a small info note when
  // the purchase was in a foreign currency.
  const sym = 'kr.';
  const isForeign = !!data.currency && data.currency !== 'DKK';
  const co = data.companyInfo;
  const docTitle = data.isCreditNote ? 'KREDITNOTA' : 'KØBSFAKTURA';
  const dateLabel = data.isCreditNote ? 'Kreditnotadato' : 'Dato';

  let pg = doc.addPage([PW, PH]);
  let y = PH - MT;

  const RX = PW - MR;
  const C1 = ML;                        // left column X
  const C2 = ML + HALF + COL_GAP;       // right column X

  // ══════════════════════════════════════════════════════════
  //  HEADER — company name (left) + doc title + ref. nr. (right)
  // ══════════════════════════════════════════════════════════

  let headerBottom = y;

  // Company name (left side — no logo support for purchase invoices,
  // the company name is the header anchor and matches the sales layout
  // when no logo is configured)
  if (co?.companyName) {
    txt(pg, co.companyName, ML, y - 16, fB, 20, C.text);
    headerBottom = y - 36;
  }

  // Date below company name
  txt(pg, `${dateLabel}: ${fmtDate(data.date)}`, ML, headerBottom - 10, fR, 9, C.textMid);

  // ── Right side: KØBSFAKTURA / KREDITNOTA + ref. nr. ──

  const tY = y - 18;
  txt(pg, docTitle, RX, tY, fB, 28, C.teal, 'right');

  // Teal underline
  const tw = fB.widthOfTextAtSize(docTitle, 28);
  pg.drawLine({
    start: { x: RX - tw, y: tY - 6 },
    end:   { x: RX, y: tY - 6 },
    thickness: 2.5,
    color: C.teal,
  });

  // Supplier invoice number ("Ref. nr.") — the analog of the sales
  // invoice number. Right-aligned, below the doc title.
  if (data.supplierInvoiceNumber) {
    txt(pg, `Ref. nr. ${data.supplierInvoiceNumber}`, RX, tY - 28, fB, 16, C.text, 'right');
  }

  // Document type badge (Bogført) — small pill below the ref. nr.
  const badgeLabel = 'Bogført';
  const badgeW = fR.widthOfTextAtSize(badgeLabel, 9.5) + 20;
  const badgeY = tY - (data.supplierInvoiceNumber ? 46 : 28);
  pg.drawRectangle({
    x: RX - badgeW,
    y: badgeY - 5,
    width: badgeW,
    height: 17,
    color: rgb(0.863, 0.992, 0.906),
  });
  txt(pg, badgeLabel, RX - badgeW / 2, badgeY, fR, 9.5, rgb(0.086, 0.396, 0.204), 'center');

  // ══════════════════════════════════════════════════════════
  //  INFO GRID: KØBER (left, own company) / LEVERANDØR (right, supplier)
  // ══════════════════════════════════════════════════════════

  const gridTop = Math.min(headerBottom - 10, badgeY - 5) - 24;
  pg.drawLine({
    start: { x: ML, y: gridTop },
    end:   { x: RX, y: gridTop },
    thickness: 0.75,
    color: C.border,
  });

  y = gridTop - 18;
  const colStartY = y;

  // LEFT: KØBER (the buying company — AlphaFlow tenant)
  let ly = colStartY;
  txt(pg, 'KØBER', C1, ly, fB, 9, C.textMid); ly -= 15;
  txt(pg, co?.companyName || '', C1, ly, fB, 12, C.text); ly -= 13;
  const coInfo = [
    co?.address,
    co?.phone,
    co?.email,
    co?.cvrNumber ? `CVR: ${co.cvrNumber}` : null,
  ].filter(Boolean) as string[];
  for (const d of coInfo) {
    for (const line of d.split('\n').filter(Boolean)) {
      txt(pg, line, C1, ly, fR, 9, C.textMid);
      ly -= 11;
    }
  }

  // RIGHT: LEVERANDØR (the supplier — Transaction.description carries
  // the user-entered supplier/purpose text for manual purchases)
  let ry = colStartY;
  txt(pg, 'LEVERANDØR', C2, ry, fB, 9, C.textMid); ry -= 15;
  txt(pg, data.supplierName || '', C2, ry, fB, 12, C.text); ry -= 13;
  if (data.supplierInvoiceNumber) {
    txt(pg, `Ref. nr. ${data.supplierInvoiceNumber}`, C2, ry, fR, 9, C.textMid);
    ry -= 11;
  }
  if (data.description && data.description !== data.supplierName) {
    // Wrap the description so it doesn't overflow the right column.
    const descLines = wrap(data.description, fR, 9, HALF);
    for (const l of descLines) {
      txt(pg, l, C2, ry, fR, 9, C.textMid);
      ry -= 11;
    }
  }

  y = Math.min(ly, ry);

  // ══════════════════════════════════════════════════════════
  //  JOURNAL ENTRY LINES TABLE
  //  Columns: Konto | Kontonavn | Debet | Kredit | Moms
  // ══════════════════════════════════════════════════════════

  y -= 20;
  const TL = ML, TR = RX, TW = TR - TL;

  // Column widths (sum = 1.0)
  const cAcctNo   = TW * 0.12;   // account number
  const cAcctName = TW * 0.42;   // account name (wide — main descriptor)
  const cDebit    = TW * 0.16;   // debit
  const cCredit   = TW * 0.16;   // credit
  const cVat      = TW * 0.14;   // VAT code

  // Column edge X positions
  const xAcctName = TL + cAcctNo;
  const xDebit    = xAcctName + cAcctName;
  const xCredit   = xDebit + cDebit;
  const xVat      = xCredit + cCredit;

  // Header row
  const hH = 24;
  pg.drawRectangle({ x: TL, y: y - hH, width: TW, height: hH, color: C.headerBg });
  const hY = y - hH / 2 - 3;
  const hS = 8.5;

  txt(pg, 'Konto',    TL + 10,             hY, fB, hS, C.textMid);
  txt(pg, 'Kontonavn', xAcctName + 10,     hY, fB, hS, C.textMid);
  txt(pg, 'Debet',    xDebit + cDebit - 6, hY, fB, hS, C.textMid, 'right');
  txt(pg, 'Kredit',   xCredit + cCredit - 6, hY, fB, hS, C.textMid, 'right');
  txt(pg, 'Moms',     xVat + cVat / 2,     hY, fB, hS, C.textMid, 'center');

  pg.drawLine({ start: { x: TL, y: y - hH }, end: { x: TR, y: y - hH }, thickness: 1, color: C.border });
  y -= hH;

  // Data rows
  const RH = 22, iS = 9;
  const lines = data.lines?.length ? data.lines : [];
  for (let i = 0; i < lines.length; i++) {
    if (y - RH < MB + 100) {
      pg = doc.addPage([PW, PH]);
      y = PH - MT;
    }
    const ln = lines[i];

    if (i % 2 === 1) {
      pg.drawRectangle({ x: TL, y: y - RH, width: TW, height: RH, color: C.borderLt });
    }

    // Light bottom border for every row
    pg.drawLine({
      start: { x: TL, y: y - RH },
      end:   { x: TR, y: y - RH },
      thickness: 0.5,
      color: C.borderLt,
    });

    const rY = y - RH / 2 - 3;
    // Use bold for the debit column (the expense/inventory line) is
    // overkill — keep all data rows uniform; the totals block carries
    // the visual weight.
    txt(pg, ln.accountNumber,             TL + 10,                 rY, fR, iS, C.text,    'left',   cAcctNo - 14);
    txt(pg, ln.accountName,               xAcctName + 10,          rY, fR, iS, C.text,    'left',   cAcctName - 14);
    txt(pg, ln.debit > 0 ? fmtNum(ln.debit) + ' ' + sym : '',      xDebit + cDebit - 6,    rY, fR, iS, C.text,    'right');
    txt(pg, ln.credit > 0 ? fmtNum(ln.credit) + ' ' + sym : '',    xCredit + cCredit - 6, rY, fR, iS, C.text,    'right');
    txt(pg, ln.vatCode || '',                                        xVat + cVat / 2,        rY, fR, iS, C.textMid, 'center');

    y -= RH;
  }

  pg.drawLine({ start: { x: TL, y }, end: { x: TR, y }, thickness: 1, color: C.border });

  // ══════════════════════════════════════════════════════════
  //  TOTALS (right-aligned block)
  // ══════════════════════════════════════════════════════════

  y -= 24;
  const tBlockW = 240;
  const tLabelX = TR - tBlockW;
  const tValX = TR - 6;

  // Subtotal (excl. moms)
  txt(pg, 'Subtotal (excl. moms)', tLabelX, y, fR, 10, C.textMid);
  txt(pg, `${fmtNum(data.subtotal)} ${sym}`, tValX, y, fR, 10, C.text, 'right');
  y -= 18;

  // Moms
  txt(pg, 'Moms', tLabelX, y, fR, 10, C.textMid);
  txt(pg, `${fmtNum(data.vatTotal)} ${sym}`, tValX, y, fR, 10, C.text, 'right');
  y -= 14;

  pg.drawLine({ start: { x: tLabelX, y }, end: { x: TR, y }, thickness: 0.5, color: C.border });
  y -= 16;

  // TOTAL (big)
  txt(pg, 'TOTAL', tLabelX, y, fB, 16, C.teal);
  txt(pg, `${fmtNum(data.total)} ${sym}`, tValX, y, fB, 16, C.teal, 'right');
  y -= 18;

  pg.drawLine({ start: { x: tLabelX, y }, end: { x: TR, y }, thickness: 0.5, color: C.border });
  y -= 14;

  // Date row (label/value) for symmetry with the sales PDF's "Forfaldsdato"
  txt(pg, 'Dato', tLabelX, y, fR, 10, C.textMid);
  txt(pg, fmtDate(data.date), tValX, y, fR, 10, C.text, 'right');

  // Foreign-currency info note — the journal entry lines and totals
  // above are in DKK (the legally authoritative posted currency). When
  // the supplier invoice was in a foreign currency, surface the
  // original currency + exchange rate here so the reader can reconcile
  // the PDF back to the supplier's document.
  if (isForeign && data.exchangeRate) {
    y -= 8;
    const origTotal = Number(data.total) / Number(data.exchangeRate);
    const origSym = getCurrencyConfig(data.currency!).symbol;
    txt(
      pg,
      `Originalvaluta: ${data.currency} · Kurs: ${Number(data.exchangeRate).toFixed(4)} · Originalt beløb: ${fmtNum(origTotal)} ${origSym}`,
      ML,
      y,
      fI,
      8,
      C.textMid
    );
  }

  // ══════════════════════════════════════════════════════════
  //  DESCRIPTION (between totals and footer, full-width note box)
  // ══════════════════════════════════════════════════════════

  if (data.description) {
    const FOOTER_ZONE = MB + 30;
    const notesY = y;
    if (notesY - FOOTER_ZONE > 60) {
      const availableH = notesY - FOOTER_ZONE - 4;
      const lines = wrap(data.description, fR, 9, CW - 28);
      const neededH = lines.length * 13 + 24;

      const boxH = Math.min(neededH, availableH);
      pg.drawRectangle({
        x: ML,
        y: notesY - boxH,
        width: CW,
        height: boxH,
        color: C.notesBg,
        borderColor: rgb(0.95, 0.93, 0.80),
        borderWidth: 0.5,
      });

      let ny = notesY - boxH + 12;
      txt(pg, 'Beskrivelse:', ML + 14, ny, fB, 9, C.text);
      ny -= 13;
      for (const l of lines) {
        if (ny < FOOTER_ZONE + 4) break;
        txt(pg, l, ML + 14, ny, fR, 9, C.text);
        ny -= 13;
      }
    }
  }

  // ══════════════════════════════════════════════════════════
  //  FOOTER
  // ══════════════════════════════════════════════════════════

  // Teal accent line
  pg.drawLine({
    start: { x: ML, y: MB + 16 },
    end:   { x: RX, y: MB + 16 },
    thickness: 1,
    color: C.teal,
  });

  txt(pg, 'AlphaFlow Regnskab & Bogføring', PW / 2, MB + 6, fB, 8, C.teal, 'center');

  const genStr = `Genereret: ${new Date().toLocaleDateString('da-DK', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
  txt(pg, genStr, PW / 2, MB - 6, fR, 7, C.textMid, 'center');

  return doc.save();
}

// ── Helpers (mirror pdf-generator.ts) ────────────────────────────────────────

function txt(
  pg: PDFPage,
  text: string,
  x: number,
  y: number,
  font: PDFFont,
  size: number,
  color: typeof C.white,
  align?: 'left' | 'right' | 'center',
  maxW?: number
) {
  // Defensive: pdf-lib throws on characters outside WinAnsi (e.g. emoji,
  // some Unicode). Strip anything we can't encode so generation never
  // fails on user-entered text.
  const safe = sanitizeForPdf(text);
  if (!safe) return;

  const w = font.widthOfTextAtSize(safe, size);
  if (maxW && w > maxW) {
    let t = safe;
    while (font.widthOfTextAtSize(t + '...', size) > maxW && t.length > 0) {
      t = t.slice(0, -1);
    }
    if (t.length > 0) {
      const s = t + '...';
      const sw = font.widthOfTextAtSize(s, size);
      pg.drawText(s, {
        x: align === 'right' ? x - sw : align === 'center' ? x - sw / 2 : x,
        y,
        font,
        size,
        color,
      });
    }
    return;
  }
  pg.drawText(safe, {
    x: align === 'right' ? x - w : align === 'center' ? x - w / 2 : x,
    y,
    font,
    size,
    color,
  });
}

/** pdf-lib's StandardFonts (Helvetica) only encode WinAnsi — any char
 *  outside that range throws at drawText. Replace them with '?' so we
 *  never crash on user-entered supplier names or descriptions. */
function sanitizeForPdf(text: string): string {
  if (!text) return '';
  // eslint-disable-next-line no-control-regex
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) {
      out.push('');
      continue;
    }
    let cur = '';
    for (const word of raw.split(' ')) {
      const test = cur ? `${cur} ${word}` : word;
      if (font.widthOfTextAtSize(test, size) > maxW && cur) {
        out.push(cur);
        cur = word;
      } else {
        cur = test;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

function fmtNum(n: number, decimals?: number) {
  return formatNumberForPDF(n, decimals);
}

function fmtDate(d: Date | string): string {
  const v = typeof d === 'string' ? new Date(d) : d;
  return v.toLocaleDateString('da-DK', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

// Silence unused-import warning for logger — kept for parity with
// pdf-generator.ts so future enhancements (logo embed, etc.) drop in.
void logger;

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { auditCreate, auditCancel, requestMetadata } from '@/lib/audit';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { ensureInitialBackup } from '@/lib/backup-scheduler';
import { notifyDataChanges } from '@/lib/notify-data-change';
import { createCashReceiptJournalEntry } from './[id]/route';
// H9 fix (Erhvervsstyrelsen kolonne H): ALLE registreringer skal have et
// fortløbende bilagsnummer (bogføringsloven §9 + §14) — også modposteringer
// oprettet ved annullering af salgsfakturaer. Tidligere blev reversal-JE'er
// oprettet POSTED uden bilagsnummer og uden hash-sealing, hvilket betød at
// SAF-T-eksporten (som kræver bilagsnummer på hver transaktion) måtte
// springe dem over. Nu tildeler vi nummer + forsegler hash-kæden atomært.
import { assignVoucherNumberIfPosted } from '@/lib/voucher-number';
import { sealJournalEntry } from '@/lib/journal-hash-chain';

// GET /api/invoices - List all non-cancelled invoices
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx) => {
    try {
      const invoices = await db.invoice.findMany({
        // Include cancelled invoices so the UI can show them struck-through
        // + grayed-out. Danish bookkeeping law requires cancelled entries to
        // be preserved (not deleted), and showing them crossed-out gives the
        // user a clear audit trail.
        where: { ...tenantFilter(ctx) },
        orderBy: { createdAt: 'desc' },
        include: {
          // Include the project relation so the UI can gray-out invoices
          // that don't belong to the active project when in project mode.
          project: { select: { id: true, name: true, color: true, code: true } },
          // R9: include the linked contact's e-invoicing endpoint info so
          // the send-e-invoice dialog can pick the correct routing scheme
          // (CVR / GLN / SE / P-nummer) for preflight participant lookup
          // and for the "missing endpoint" gate.
          contact: {
            select: {
              id: true,
              gln: true,
              seNumber: true,
              pNumber: true,
              einvoiceEndpointScheme: true,
            },
          },
        },
      });

      // ── Self-healing: ensure cash receipt JEs exist for PAID invoices ──
      // For each PAID invoice missing its cash receipt entry (reference =
      // invoiceNumber-IND), create it now (idempotent, non-fatal). This
      // catches invoices whose Mark-Paid PAID transition failed to create
      // the cash receipt (transient DB error) — the user sees the invoice as
      // PAID in the list, and this backfills the missing closing entry so the
      // financial journal reflects the payment.
      const paidInvoices = invoices.filter((inv) => inv.status === 'PAID');
      if (paidInvoices.length > 0) {
        const accrualRefs = paidInvoices.map((inv) => inv.invoiceNumber);
        const cashRefs = paidInvoices.map((inv) => `${inv.invoiceNumber}-IND`);
        const existingJEs = await db.journalEntry.findMany({
          where: { ...tenantFilter(ctx), reference: { in: [...accrualRefs, ...cashRefs] }, cancelled: false },
          select: { reference: true },
        });
        const existingRefs = new Set(existingJEs.map((je) => je.reference));
        for (const inv of paidInvoices) {
          const accrualRef = inv.invoiceNumber;
          const cashRef = `${inv.invoiceNumber}-IND`;
          // Only create the cash receipt if the accrual entry exists — otherwise
          // crediting Receivables without the accrual's debit would make the
          // Receivables balance negative (inconsistent). A missing accrual is a
          // separate failure that needs its own backfill.
          if (!existingRefs.has(accrualRef)) {
            logger.warn(
              `[Invoices GET] Self-healing skipped for ${inv.invoiceNumber}: accrual entry missing (reference=${accrualRef}) — create the accrual first.`,
            );
            continue;
          }
          if (!existingRefs.has(cashRef)) {
            try {
              await createCashReceiptJournalEntry(ctx, inv, inv.paidDate ?? undefined);
            } catch (err) {
              logger.warn(`[Invoices GET] Self-healing cash receipt failed for ${inv.invoiceNumber}:`, err);
            }
          }
        }
      }

      // ── Reconciliation enrichment ──
      // For PAID invoices, check whether the payment JE's bank line
      // (the cash receipt entry with reference = `{invoiceNumber}-IND`) has
      // been reconciled against a bank statement line (bankMatches). This
      // drives the "Afstemt / Uafstemt" badge INDEPENDENTLY of the payment
      // status — a PAID invoice is always "Betalt" (payment JE exists), but
      // it's only "Afstemt" once the bank statement has been matched.
      //
      // We re-fetch the paid invoice list *after* the self-healing loop above
      // so newly created cash receipt JEs are also covered.
      const paidInvoiceNumbers = invoices
        .filter((inv) => inv.status === 'PAID')
        .map((inv) => inv.invoiceNumber);
      if (paidInvoiceNumbers.length > 0) {
        const paymentRefs = paidInvoiceNumbers.map((n) => `${n}-IND`);
        const reconciledJEs = await db.journalEntry.findMany({
          where: { reference: { in: paymentRefs }, ...tenantFilter(ctx) },
          include: {
            lines: {
              select: {
                bankMatches: { select: { id: true } },
              },
            },
          },
        });
        const reconciledSet = new Set<string>();
        for (const je of reconciledJEs) {
          const isReconciled = je.lines.some((l) => l.bankMatches && l.bankMatches.length > 0);
          if (isReconciled && je.reference) {
            // Reference pattern is `{invoiceNumber}-IND` — strip the suffix
            // to recover the original invoice number for the lookup set.
            const invNum = je.reference.replace(/-IND$/, '');
            reconciledSet.add(invNum);
          }
        }
        for (const inv of invoices) {
          (inv as { isReconciled?: boolean }).isReconciled =
            inv.status === 'PAID' ? reconciledSet.has(inv.invoiceNumber) : false;
        }
      }

      // ── Journal-cancellation enrichment ─────────────────────────────
      // An invoice whose accrual JournalEntry (reference = invoiceNumber)
      // has been cancelled via a modpostering from the financial journal
      // never gets status=CANCELLED on the Invoice row itself. The sales
      // list needs this flag to grey the row out like the journal does —
      // especially now that cancellation is journal-only (the "Annuller
      // faktura" action was removed from the sales list).
      const allInvoiceNumbers = invoices.map((inv) => inv.invoiceNumber);
      const journalCancelledNumbers = new Set<string>();
      if (allInvoiceNumbers.length > 0) {
        const cancelledAccrualJEs = await db.journalEntry.findMany({
          where: {
            ...tenantFilter(ctx),
            reference: { in: allInvoiceNumbers },
            cancelled: true,
          },
          select: { reference: true },
        });
        for (const je of cancelledAccrualJEs) {
          if (je.reference) journalCancelledNumbers.add(je.reference);
        }
      }
      for (const inv of invoices) {
        (inv as { journalCancelled?: boolean }).journalCancelled =
          journalCancelledNumbers.has(inv.invoiceNumber);
      }

      return NextResponse.json({ invoices });
    } catch (error) {
      logger.error('Failed to fetch invoices:', error);
      return NextResponse.json({ error: 'Failed to fetch invoices' }, { status: 500 });
    }
  }
);

// POST /api/invoices - Create a new invoice
export const POST = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.DATA_CREATE] },
  async (request, ctx) => {
    try {
      const body = await request.json();
      const {
        customerName,
        customerAddress,
        customerEmail,
        customerPhone,
        customerCvr,
        issueDate,
        dueDate,
        lineItems,
        notes,
        status,
        projectId,
        documentType,
        originalInvoiceId,
      } = body;

      // documentType defaults to INVOICE (regular sale). When 'CREDIT_NOTE',
      // the document is a credit note — it gets its own numbering series
      // (creditNotePrefix) and mirrored bookkeeping on status transitions.
      const isCreditNote = documentType === 'CREDIT_NOTE';
      const resolvedDocumentType = isCreditNote ? 'CREDIT_NOTE' : 'INVOICE';

      if (!customerName || !issueDate || !dueDate || !lineItems || !Array.isArray(lineItems) || lineItems.length === 0) {
        return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
      }

      for (const item of lineItems) {
        if (!item.description || !item.quantity || !item.unitPrice || item.vatPercent === undefined) {
          return NextResponse.json({ error: 'Invalid line item data' }, { status: 400 });
        }
      }

      // If a credit note references an original invoice, verify it belongs to
      // the same tenant and is not itself a credit note (you cannot credit a
      // credit note). A missing/blank originalInvoiceId means a freestanding
      // credit note (refunds/goodwill without a specific original).
      let resolvedOriginalInvoiceId: string | null = null;
      if (isCreditNote && originalInvoiceId) {
        const original = await db.invoice.findFirst({
          where: { id: originalInvoiceId, ...tenantFilter(ctx), documentType: 'INVOICE' },
          select: { id: true },
        });
        if (!original) {
          return NextResponse.json({ error: 'Original invoice not found or is not a valid invoice to credit' }, { status: 400 });
        }
        resolvedOriginalInvoiceId = original.id;
      }

      const subtotal = lineItems.reduce((sum: number, item: { quantity: number; unitPrice: number }) => {
        return sum + (Number(item.quantity) * Number(item.unitPrice));
      }, 0);

      const vatTotal = lineItems.reduce((sum: number, item: { quantity: number; unitPrice: number; vatPercent: number }) => {
        return sum + ((Number(item.quantity) * Number(item.unitPrice) * Number(item.vatPercent)) / 100);
      }, 0);

      const total = subtotal + vatTotal;

        const companyInfo = ctx.activeCompanyId
        ? await db.company.findUnique({
            where: { id: ctx.activeCompanyId },
            select: {
              id: true, name: true, cvrNumber: true, address: true, phone: true,
              email: true, invoicePrefix: true, nextInvoiceSequence: true, currentYear: true,
              creditNotePrefix: true, nextCreditNoteSequence: true,
              bankName: true, bankAccount: true, bankRegistration: true,
            },
          })
        : null;
      if (!companyInfo) {
        return NextResponse.json({ error: 'Company info not set up. Please set up company information first.' }, { status: 400 });
      }

      const currentYear = new Date().getFullYear();
      const yearRolled = companyInfo.currentYear !== currentYear;

      // ── Document numbering ──
      // Invoices use invoicePrefix + nextInvoiceSequence (e.g. INV-2026-0001).
      // Credit notes use creditNotePrefix + nextCreditNoteSequence (e.g.
      // KRE-2026-0001). Both sequences reset to 1 on a new calendar year.
      // The chosen number must be unique within the company; the separate
      // prefix guarantees no collision between invoices and credit notes.
      const nextSeq = yearRolled
        ? 1
        : (isCreditNote ? companyInfo.nextCreditNoteSequence : companyInfo.nextInvoiceSequence);
      const invoiceNumber = isCreditNote
        ? `${companyInfo.creditNotePrefix}-${currentYear}-${String(nextSeq).padStart(4, '0')}`
        : `${companyInfo.invoicePrefix}-${currentYear}-${String(nextSeq).padStart(4, '0')}`;

      const invoice = await db.$transaction(async (tx) => {
        const newInvoice = await tx.invoice.create({
          data: {
            invoiceNumber,
            documentType: resolvedDocumentType,
            originalInvoiceId: resolvedOriginalInvoiceId,
            customerName,
            customerAddress: customerAddress || null,
            customerEmail: customerEmail || null,
            customerPhone: customerPhone || null,
            customerCvr: customerCvr || null,
            issueDate: new Date(issueDate),
            dueDate: new Date(dueDate),
            lineItems,
            subtotal,
            vatTotal,
            total,
            status: 'DRAFT', // Always create as DRAFT; use PUT to change status
            notes: notes || null,
            projectId: projectId || null,
            userId: ctx.id,
            companyId: ctx.activeCompanyId!,
          },
        });

        // Bump the correct sequence (invoice vs credit-note) + sync currentYear.
        await tx.company.update({
          where: { id: companyInfo.id },
          data: isCreditNote
            ? { nextCreditNoteSequence: nextSeq + 1, currentYear }
            : { nextInvoiceSequence: nextSeq + 1, currentYear },
        });

        return newInvoice;
      });

      // Audit log
      await auditCreate(
        ctx.id,
        'Invoice',
        invoice.id,
        { invoiceNumber, customerName, total, status: status || 'DRAFT', documentType: resolvedDocumentType, originalInvoiceId: resolvedOriginalInvoiceId },
        requestMetadata(request),
        ctx.activeCompanyId
      );

      // Trigger initial backup on first tenant data input
      ensureInitialBackup(ctx.activeCompanyId!, ctx.id);

      notifyDataChanges([
        { scope: 'invoices', companyId: ctx.activeCompanyId!, action: 'create' },
        { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
      ]).catch(() => {});

      return NextResponse.json({ invoice }, { status: 201 });
    } catch (error) {
      logger.error('Failed to create invoice:', error);
      return NextResponse.json({ error: 'Failed to create invoice' }, { status: 500 });
    }
  }
);

// DELETE /api/invoices?id=xxx - Soft-delete (cancel) an invoice
export const DELETE = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.DATA_DELETE] },
  async (request, ctx) => {
    try {
      const { searchParams } = new URL(request.url);
      const id = searchParams.get('id');
      const reason = searchParams.get('reason') || 'SYSTEM:USER_REQUESTED';

      if (!id) {
        return NextResponse.json({ error: 'Invoice ID required' }, { status: 400 });
      }

      const invoice = await db.invoice.findFirst({
        where: { id, ...tenantFilter(ctx), cancelled: false },
      });

      if (!invoice) {
        return NextResponse.json({ error: 'Invoice not found or already cancelled' }, { status: 404 });
      }

      // Fetch company info (needed for credit-note numbering: creditNotePrefix + nextCreditNoteSequence)
      const companyInfo = await db.company.findUnique({
        where: { id: ctx.activeCompanyId! },
        select: {
          id: true, creditNotePrefix: true, nextCreditNoteSequence: true, currentYear: true,
        },
      });
      if (!companyInfo) {
        return NextResponse.json({ error: 'Company info not found' }, { status: 400 });
      }

      // ── Find the original journal entries (accrual + cash receipt if PAID) ──
      // Reference patterns: accrual = invoiceNumber, cash receipt = invoiceNumber-IND
      const originalJournalEntries = await db.journalEntry.findMany({
        where: {
          reference: { in: [invoice.invoiceNumber, `${invoice.invoiceNumber}-IND`] },
          ...tenantFilter(ctx),
          cancelled: false,
        },
        include: { lines: true },
      });

      // ── Create a credit note (kreditnota) automatically ──
      //
      // Per bogføringsloven §10-12 + god praksis for faktura-annullering:
      // Når en FAKTURA annulleres, oprettes en kreditnota (ikke blot en rå
      // modpostering). Kreditnotaen er det forbrugervendte dokument der
      // dokumenterer annulleringen over for kunden, mens reversal-JE'erne
      // (oprettet nedenfor) er den interne bogføringspostering der spejler
      // originalen med byttet debet/kredit.
      //
      // Kreditnotaens issueDate = originalInvoice.issueDate (samme transaktionsdato
      // — lander i rigtig periode jf. bogføringslovens god praksis).
      // Kreditnotaens createdAt (registreringsdato) er automatisk i dag.
      const currentYear = new Date().getFullYear();
      const yearRolled = companyInfo.currentYear !== currentYear;
      const nextSeq = yearRolled ? 1 : companyInfo.nextCreditNoteSequence;
      const creditNoteNumber = `${companyInfo.creditNotePrefix}-${currentYear}-${String(nextSeq).padStart(4, '0')}`;

      // Build credit-note line items as the negative mirror of the original invoice.
      // lineItems on the Invoice model is a JSON array; we negate quantity (and thus
      // subtotal/vatTotal/total) so the credit note documents the reversal of the sale.
      const originalLineItems = (invoice.lineItems as Array<{
        description: string;
        quantity: number;
        unitPrice: number;
        vatPercent: number;
      }>) || [];

      const cnLineItems = originalLineItems.map((item) => ({
        description: `Kreditnota – ${item.description || ''}`,
        quantity: -Math.abs(Number(item.quantity) || 0),
        unitPrice: Number(item.unitPrice) || 0,
        vatPercent: Number(item.vatPercent) || 0,
      }));

      const cnSubtotal = -Math.abs(Number(invoice.subtotal) || 0);
      const cnVatTotal = -Math.abs(Number(invoice.vatTotal) || 0);
      const cnTotal = -Math.abs(Number(invoice.total) || 0);

      // Create the credit note + bump sequence in a transaction
      const creditNote = await db.$transaction(async (tx) => {
        const cn = await tx.invoice.create({
          data: {
            invoiceNumber: creditNoteNumber,
            documentType: 'CREDIT_NOTE',
            originalInvoiceId: invoice.id,
            customerName: invoice.customerName,
            customerAddress: invoice.customerAddress,
            customerEmail: invoice.customerEmail,
            customerPhone: invoice.customerPhone,
            customerCvr: invoice.customerCvr,
            // issueDate = originalens issueDate (samme transaktionsdato — rigtig periode)
            issueDate: invoice.issueDate,
            dueDate: invoice.issueDate, // kreditnota har ingen forfaldsdato
            lineItems: cnLineItems,
            subtotal: cnSubtotal,
            vatTotal: cnVatTotal,
            total: cnTotal,
            status: 'SENT', // kreditnotaen er bogført + aktiv (reversal-JE'erne udgør bogføringen)
            notes: `Automatisk kreditnota ved annullering af ${invoice.invoiceNumber}. Årsag: ${reason}`,
            projectId: invoice.projectId,
            userId: ctx.id,
            companyId: ctx.activeCompanyId!,
          },
        });

        // Bump credit-note sequence + sync currentYear
        await tx.company.update({
          where: { id: companyInfo.id },
          data: { nextCreditNoteSequence: nextSeq + 1, currentYear },
        });

        return cn;
      });

      logger.info(
        `[INVOICE CANCEL] Created credit note ${creditNote.invoiceNumber} (id: ${creditNote.id}) for cancelled invoice ${invoice.invoiceNumber}`
      );

      // ── Mark the original invoice as cancelled ──
      await db.invoice.update({
        where: { id },
        data: {
          cancelled: true,
          cancelReason: reason,
          status: 'CANCELLED',
        },
      });

      // ── Create reversal journal entries (modposteringer) ──
      //
      // Per bogføringsloven §10-12: annullering af en bogført postering må IKKE
      // ske ved sletning/mutation — der oprettes en NY modpostering der
      // neutraliserer originalen. Begge posteringer forbliver POSTED + synlige
      // i finansjournalen; sammen netto de til nul.
      //
      // Transaktionsdato (date-feltet) = originalens dato (IKKE new Date()).
      // Dette er kritisk for periodebaserede rapporter (moms, P&L): hvis
      // modposteringen dateres på annulleringsdatoen og den falder i en anden
      // regnskabsperiode, ville originalen og modposteringen ikke netto til
      // nul inden for én periode. Registreringsdatoen (createdAt) er automatisk
      // i dag — det er helt i orden jf. bogføringslovens god praksis.
      //
      // Reference: `REVERSAL-<invoiceNumber>` kobler modposteringen til originalen.
      //
      // H9 fix: voucher-tildeling + hash-sealing sker nu i SAMME transaktion
      // som oprettelsen — samme mønster som /api/journal-entries/[id]/reverse.
      // Dermed kan en annullerings-modpostering aldrig eksistere som POSTED
      // uden bilagsnummer (bogføringsloven §9/§14) og altid forsegles i
      // hash-kæden (§10-12).
      const reversalAuditRefs: Array<{ id: string; voucherNumber: string | null; reference: string | null }> = [];
      for (const originalJE of originalJournalEntries) {
        const reversalJE = await db.$transaction(async (tx) => {
          const je = await tx.journalEntry.create({
            data: {
              // Korrekt transaktionsdato = originalens dato (lander i rigtig periode)
              date: originalJE.date,
              description: `Annullering – ${originalJE.description}`,
              reference: `REVERSAL-${originalJE.reference || invoice.invoiceNumber}`,
              status: 'POSTED',
              userId: ctx.id,
              companyId: ctx.activeCompanyId!,
              currency: originalJE.currency || 'DKK',
              exchangeRate: originalJE.exchangeRate ? Number(originalJE.exchangeRate) : null,
              lines: {
                create: originalJE.lines.map((line) => ({
                  companyId: line.companyId,
                  account: { connect: { id: line.accountId } },
                  // Swap debit ↔ credit to reverse the entry
                  debit: Number(line.credit) || 0,
                  credit: Number(line.debit) || 0,
                  description: `Annullering – ${line.description || ''}`,
                  vatCode: line.vatCode,
                  ...(line.projectId ? { project: { connect: { id: line.projectId } } } : {}),
                })),
              },
            },
          });

          // H9 fix: tildel fortløbende bilagsnummer (§9 + §14).
          await assignVoucherNumberIfPosted(tx, je.id, ctx.activeCompanyId!, 'POSTED');

          // Seal ind i hash-kæden (§10-12) — efter voucher-tildeling, så
          // bilagsnummeret indgår i den kanoniske hash.
          await sealJournalEntry(tx, je.id, ctx.activeCompanyId!);

          return je;
        });

        // Re-fetch for at få det tildelte bilagsnummer (create() returnerer det ikke).
        const reversalWithVoucher = await db.journalEntry.findUnique({
          where: { id: reversalJE.id },
          select: { voucherNumber: true },
        });
        reversalAuditRefs.push({
          id: reversalJE.id,
          voucherNumber: reversalWithVoucher?.voucherNumber ?? null,
          reference: reversalJE.reference,
        });

        // H3 fix: modposteringen får sit eget CREATE-indlæg i revisionsloggen
        // med direkte reference til originalens bilagsnummer, så sporbarheden
        // "original → modpostering" kan følges i loggen alene.
        await auditCreate(
          ctx.id,
          'JournalEntry',
          reversalJE.id,
          {
            description: reversalJE.description,
            reference: reversalJE.reference,
            voucherNumber: reversalWithVoucher?.voucherNumber ?? null,
            status: 'POSTED',
            date: originalJE.date.toISOString(),
            // Link tilbage til originalen — gør modposteringen oplag at følge
            // i revisionsloggen (Erhvervsstyrelsen kolonne H, Bilag 1, 2).
            isReversalOfInvoice: invoice.invoiceNumber,
            originalInvoiceId: id,
            originalVoucherNumbers: originalJournalEntries.map((je) => je.voucherNumber).filter((v): v is string => !!v),
          },
          requestMetadata(request),
          ctx.activeCompanyId
        );

        logger.info(
          `[INVOICE CANCEL] Created reversal journal entry ${reversalJE.id} (voucher: ${reversalWithVoucher?.voucherNumber ?? 'n/a'}, reference: ${reversalJE.reference}, date: ${originalJE.date.toISOString()}) for invoice ${invoice.invoiceNumber}`
        );
      }

      // Audit log
      await auditCancel(
        ctx.id,
        'Invoice',
        id,
        reason,
        {
          ...requestMetadata(request),
          // H3 fix: medtag modposteringernes bilagsnumre i annullerings-
          // indlægget, så "Annulleret"-hændelsen peger direkte på den/de
          // modposteringer der neutraliserede fakturaens posteringer.
          reversalJournalEntries: reversalAuditRefs,
        },
        ctx.activeCompanyId
      );

      notifyDataChanges([
        { scope: 'invoices', companyId: ctx.activeCompanyId!, action: 'delete' },
        { scope: 'dashboard', companyId: ctx.activeCompanyId!, action: 'update' },
      ]).catch(() => {});

      return NextResponse.json({
        success: true,
        message: 'Invoice cancelled — credit note created + reversal entries posted',
        creditNoteId: creditNote.id,
        creditNoteNumber: creditNote.invoiceNumber,
      });
    } catch (error) {
      logger.error('Failed to cancel invoice:', error);
      return NextResponse.json({ error: 'Failed to cancel invoice' }, { status: 500 });
    }
  }
);

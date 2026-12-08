import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { generateInvoicePDF } from '@/lib/pdf-generator';
import { sendInvoiceEmail } from '@/lib/email-service';
import { logger } from '@/lib/logger';
import { Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { assignVoucherNumberIfPosted } from '@/lib/voucher-number';
import { notifyDataChange } from '@/lib/notify-data-change';

// POST /api/invoices/[id]/send — Generate PDF, send email, mark as SENT
export const POST = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.DATA_EDIT] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };
      const body = await request.json();
      const { subject, message, language } = body as {
        subject?: string;
        message?: string;
        language?: string;
      };

      // Fetch invoice with contact
      const companyId = ctx.activeCompanyId!;
      const invoice = await db.invoice.findFirst({
        where: { id, companyId },
        include: {
          contact: {
            select: { email: true, name: true },
          },
        },
      });

      if (!invoice) {
        return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
      }

      if (invoice.status === 'CANCELLED') {
        return NextResponse.json({ error: 'Cannot send a cancelled invoice' }, { status: 400 });
      }

      // Determine recipient email: contact's live email > invoice's stored email
      const recipientEmail = invoice.contact?.email || invoice.customerEmail;
      if (!recipientEmail) {
        return NextResponse.json(
          { error: language === 'da' ? 'Ingen e-mailadresse fundet på fakturaen eller kontakten' : 'No email address found on the invoice or contact' },
          { status: 400 }
        );
      }

      // Fetch company info
      const company = await db.company.findUnique({ where: { id: companyId } });
      const companyName = company?.name || 'Unknown Company';

      // Build email defaults
      const lang = (language === 'en' ? 'en' : 'da') as 'da' | 'en';
      const emailSubject = subject?.trim() || (lang === 'da'
        ? `Faktura fra ${companyName}`
        : `Invoice from ${companyName}`);
      const emailMessage = message?.trim() || (lang === 'da'
        ? `Efter aftale.\nMvh. ${companyName}`
        : `As agreed.\nBest regards, ${companyName}`);

      // Generate PDF
      const invoiceWithDetails = {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerName: invoice.customerName,
        customerAddress: invoice.customerAddress,
        customerEmail: invoice.customerEmail,
        customerPhone: invoice.customerPhone,
        customerCvr: invoice.customerCvr,
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        lineItems: invoice.lineItems,
        subtotal: Number(invoice.subtotal),
        vatTotal: Number(invoice.vatTotal),
        total: Number(invoice.total),
        currency: invoice.currency || 'DKK',
        exchangeRate: invoice.exchangeRate ? Number(invoice.exchangeRate) : null,
        status: invoice.status,
        notes: invoice.notes,
        companyInfo: company
          ? {
              logo: company.logo,
              companyName: company.name,
              address: company.address,
              phone: company.phone,
              email: company.email,
              cvrNumber: company.cvrNumber,
              bankName: company.bankName,
              bankAccount: company.bankAccount,
              bankRegistration: company.bankRegistration,
              bankIban: company.bankIban,
              invoiceTerms: company.invoiceTerms,
            }
          : null,
      };

      const pdfBytes = await generateInvoicePDF(invoiceWithDetails);

      // Send email with PDF attachment
      const emailResult = await sendInvoiceEmail(
        recipientEmail,
        emailSubject,
        emailMessage,
        Buffer.from(pdfBytes),
        invoice.invoiceNumber,
        companyName,
        lang,
        companyId,
      );

      if (!emailResult.success) {
        return NextResponse.json(
          { error: lang === 'da' ? 'Kunne ikke sende e-mail' : 'Failed to send email' },
          { status: 500 }
        );
      }

      // Update invoice status to SENT (triggers accrual journal entry via existing PUT logic)
      if (invoice.status === 'DRAFT') {
        await db.invoice.update({
          where: { id },
          data: { status: 'SENT' },
        });

        // Create accrual journal entry using the existing logic from PUT
        // We replicate it here since the send endpoint handles the full flow
        const lineItems = invoice.lineItems as Array<{
          description: string;
          quantity: number;
          unitPrice: number;
          vatPercent: number;
          vatCode?: string;
          accountId?: string;
        }>;

        // Credit-note detection (mirrors createAccrualJournalEntry in PUT
        // /api/invoices/[id]): documentType is the canonical source; fall
        // back to the creditNotePrefix for old data created before the
        // documentType field existed. WITHOUT this detection + the debit/
        // credit mirror below, a sent credit note is booked with the SAME
        // directions as an invoice (debit receivables, credit revenue + VAT)
        // — i.e. it INCREASES receivables/revenue/VAT instead of reversing
        // them (the credit note would double the receivable instead of
        // cancelling it).
        const isCreditNote =
          invoice.documentType === 'CREDIT_NOTE' ||
          (!!company?.creditNotePrefix &&
            invoice.invoiceNumber.startsWith(company.creditNotePrefix + '-'));

        const receivablesAccount = await db.account.findFirst({
          where: { companyId, number: '1200', isActive: true },
        });
        const outputVat25Account = await db.account.findFirst({
          where: { companyId, number: '4510', isActive: true },
        });
        const outputVat12Account = await db.account.findFirst({
          where: { companyId, number: '4520', isActive: true },
        });
        const defaultRevenueAccount = await db.account.findFirst({
          where: { companyId, number: '4100', isActive: true },
        });

        if (receivablesAccount) {
          const jeLines: Array<{
            accountId: string;
            debit: number;
            credit: number;
            description: string;
            vatCode?: string | null;
          }> = [];
          let totalGross = 0;
          const vatByRate: Record<number, number> = {};

          for (const item of lineItems) {
            if (!item.description.trim() || item.unitPrice <= 0) continue;
            const netAmount = Number(item.quantity) * Number(item.unitPrice);
            const vatAmount = (netAmount * Number(item.vatPercent)) / 100;
            const grossAmount = netAmount + vatAmount;

            const revenueAccountId = item.accountId || defaultRevenueAccount?.id;
            if (revenueAccountId) {
              // VAT CODE ON THE REVENUE LINE — mirrors createAccrualJournalEntry
              // (PUT /api/invoices/[id]): the line item's canonical vatCode is
              // stamped on the revenue line so the journal shows WHICH code was
              // used (including 0% codes — S23/SEU/S82… — where no VAT-account
              // line exists). VAT aggregators filter by account group, so coded
              // revenue lines never inflate VAT totals.
              const lineVatCode =
                item.vatCode && item.vatCode !== 'NONE' ? item.vatCode : null;
              jeLines.push({
                accountId: revenueAccountId,
                debit: 0,
                credit: netAmount,
                description: item.description,
                vatCode: lineVatCode,
              });
            }

            if (vatAmount > 0) {
              vatByRate[item.vatPercent] = (vatByRate[item.vatPercent] || 0) + vatAmount;
            }

            totalGross += grossAmount;
          }

          if (totalGross > 0) {
            jeLines.unshift({
              accountId: receivablesAccount.id,
              debit: totalGross,
              credit: 0,
              description: `${invoice.invoiceNumber} – ${invoice.customerName}`,
            });
          }

          if (vatByRate[25] && outputVat25Account) {
            jeLines.push({
              accountId: outputVat25Account.id,
              debit: 0,
              credit: vatByRate[25],
              description: `${invoice.invoiceNumber} – Udgående moms 25%`,
              vatCode: 'S25',
            });
          }
          if (vatByRate[12] && outputVat12Account) {
            jeLines.push({
              accountId: outputVat12Account.id,
              debit: 0,
              credit: vatByRate[12],
              description: `${invoice.invoiceNumber} – Udgående moms 12%`,
              vatCode: 'S12',
            });
          }

          // Credit note: mirror every line (swap debit ↔ credit) so the
          // entry REDUCES receivables + reverses revenue/VAT instead of
          // booking them again with invoice directions. Mirrors
          // createAccrualJournalEntry in PUT /api/invoices/[id]. Without
          // this swap, a credit note is posted as if it were another
          // invoice — doubling the receivable + revenue + VAT instead of
          // reversing them.
          if (isCreditNote) {
            for (const l of jeLines) {
              const d = l.debit;
              l.debit = l.credit;
              l.credit = d;
            }
          }

          const totalDebit = jeLines.reduce((s, l) => s + l.debit, 0);
          const totalCredit = jeLines.reduce((s, l) => s + l.credit, 0);

          if (jeLines.length >= 2 && Math.abs(totalDebit - totalCredit) < 0.01) {
            await db.$transaction(async (tx) => {
              const je = await tx.journalEntry.create({
                data: {
                  date: invoice.issueDate,
                  description: isCreditNote
                    ? `Kreditnota – ${invoice.invoiceNumber} – ${invoice.customerName}`
                    : `Tilgodehavende – Faktura ${invoice.invoiceNumber} – ${invoice.customerName}`,
                  reference: invoice.invoiceNumber,
                  status: 'POSTED',
                  userId: ctx.id,
                  companyId,
                  lines: {
                    create: jeLines.map(l => ({
                      companyId,
                      accountId: l.accountId,
                      debit: l.debit,
                      credit: l.credit,
                      description: l.description,
                      vatCode: (l.vatCode as any) ?? null,
                      // Propagate the invoice's project onto every journal
                      // line so the project detail's Transactions tab +
                      // Realiseret/Resultat KPIs reflect the invoice.
                      // Scalar syntax (matching accountId above).
                      projectId: invoice.projectId ?? null,
                    })),
                  },
                },
              });
              // Assign voucher number for POSTED journal entry
              await assignVoucherNumberIfPosted(tx, je.id, companyId, 'POSTED');
            });
          }
        }

        logger.warn(`[INVOICE-SEND] Invoice ${invoice.invoiceNumber} sent to ${recipientEmail}, status set to SENT, logId=${emailResult.logId}`);
      } else {
        logger.warn(`[INVOICE-SEND] Invoice ${invoice.invoiceNumber} re-sent to ${recipientEmail} (was already ${invoice.status}), logId=${emailResult.logId}`);
      }

      notifyDataChange({ scope: 'invoices', companyId, action: 'update' }).catch(() => {});

      return NextResponse.json({
        success: true,
        sentTo: recipientEmail,
        invoiceNumber: invoice.invoiceNumber,
        logId: emailResult.logId,
      });
    } catch (error) {
      logger.error('[INVOICE-SEND] Failed:', error);
      return NextResponse.json(
        { error: 'Failed to send invoice' },
        { status: 500 }
      );
    }
  }
);

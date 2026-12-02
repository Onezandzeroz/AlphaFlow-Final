import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { auditUpdate, auditCancel, requestMetadata } from '@/lib/audit';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { notifyDataChange } from '@/lib/notify-data-change';

// GET - Get a single contact
export const GET = withGuard(
  { auth: true, requireCompany: true, permissions: [Permission.DATA_READ] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };

      const contact = await db.contact.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!contact) {
        return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
      }

      return NextResponse.json({ contact });
    } catch (error) {
      logger.error('Get contact error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

// PUT - Update a contact
export const PUT = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.DATA_EDIT] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };
      const body = await request.json();
      const {
        name,
        cvrNumber,
        // R9: e-invoicing endpoint identifiers (CVR / GLN / SE / P-nummer).
        gln,
        seNumber,
        pNumber,
        einvoiceEndpointScheme,
        email,
        phone,
        address,
        city,
        postalCode,
        country,
        type,
        notes,
        isActive,
      } = body;

      const existing = await db.contact.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!existing) {
        return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
      }

      // R9: validate the preferred endpoint scheme (if provided).
      const ALLOWED_SCHEMES = ['DK:CVR', 'DK:GLN', 'DK:SE', 'DK:P'];
      if (einvoiceEndpointScheme !== undefined
        && einvoiceEndpointScheme
        && !ALLOWED_SCHEMES.includes(einvoiceEndpointScheme)) {
        return NextResponse.json(
          {
            error: `Ugyldigt endpoint scheme. Skal være en af: ${ALLOWED_SCHEMES.join(', ')}`,
          },
          { status: 400 }
        );
      }

      const updateData: Record<string, unknown> = {};
      if (name !== undefined) updateData.name = name;
      if (cvrNumber !== undefined) updateData.cvrNumber = cvrNumber || null;
      if (gln !== undefined) updateData.gln = gln || null;
      if (seNumber !== undefined) updateData.seNumber = seNumber || null;
      if (pNumber !== undefined) updateData.pNumber = pNumber || null;
      if (einvoiceEndpointScheme !== undefined) updateData.einvoiceEndpointScheme = einvoiceEndpointScheme || null;
      if (email !== undefined) updateData.email = email || null;
      if (phone !== undefined) updateData.phone = phone || null;
      if (address !== undefined) updateData.address = address || null;
      if (city !== undefined) updateData.city = city || null;
      if (postalCode !== undefined) updateData.postalCode = postalCode || null;
      if (country !== undefined) updateData.country = country;
      if (type !== undefined) updateData.type = type;
      if (notes !== undefined) updateData.notes = notes || null;
      if (isActive !== undefined) updateData.isActive = isActive;

      const contact = await db.contact.update({
        where: { id },
        data: updateData,
      });

      await auditUpdate(
        ctx.id,
        'Contact',
        id,
        { name: existing.name, cvrNumber: existing.cvrNumber, email: existing.email, phone: existing.phone, type: existing.type, isActive: existing.isActive },
        updateData as Record<string, unknown>,
        requestMetadata(request),
        ctx.activeCompanyId
      );

      notifyDataChange({ scope: 'contacts', companyId: ctx.activeCompanyId!, action: 'update' }).catch(() => {});

      return NextResponse.json({ contact });
    } catch (error) {
      logger.error('Update contact error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

// DELETE - Soft-delete (set isActive=false)
export const DELETE = withGuard(
  { auth: true, requireCompany: true, blockOversight: true, blockDemo: true, requireTokenPay: true, permissions: [Permission.DATA_DELETE] },
  async (request, ctx, context) => {
    try {
      const { id } = await context.params as { id: string };

      const existing = await db.contact.findFirst({
        where: { id, ...tenantFilter(ctx) },
      });

      if (!existing) {
        return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
      }

      const contact = await db.contact.update({
        where: { id },
        data: { isActive: false },
      });

      await auditCancel(
        ctx.id,
        'Contact',
        id,
        'Contact deactivated via DELETE',
        requestMetadata(request),
        ctx.activeCompanyId
      );

      notifyDataChange({ scope: 'contacts', companyId: ctx.activeCompanyId!, action: 'delete' }).catch(() => {});

      return NextResponse.json({ contact });
    } catch (error) {
      logger.error('Delete contact error:', error);
      return NextResponse.json(
        { error: 'Internal server error' },
        { status: 500 }
      );
    }
  }
);

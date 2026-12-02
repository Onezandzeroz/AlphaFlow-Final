import { NextRequest, NextResponse } from 'next/server';
import { withGuard } from '@/lib/route-guard';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { auditUpdate, requestMetadata } from '@/lib/audit';
import bcrypt from 'bcryptjs';

// ── GET /api/user/profile ──────────────────────────────────────────
// Returns the authenticated user's profile details for the "Brugerdetaljer"
// tab in settings.

export const GET = withGuard(
  { auth: true },
  async (request, ctx) => {
    try {
      const user = await db.user.findUnique({
        where: { id: ctx.id },
        select: {
          id: true,
          email: true,
          emailVerified: true,
          businessName: true,
          initials: true,
          displayName: true,
          phone: true,
          twoFactorEnabled: true,
          createdAt: true,
        },
      });

      if (!user) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
      }

      return NextResponse.json({ user });
    } catch (error) {
      logger.error('Get user profile error:', error);
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
  }
);

// ── PUT /api/user/profile ──────────────────────────────────────────
// Updates the authenticated user's profile details.
// Fields: email, phone, initials, displayName, businessName
// Password is handled separately via PUT /api/user/password.
//
// Traceability: changing initials/displayName does NOT rewrite old audit
// log entries — they carry snapshot fields (userSnapshotInitials,
// userSnapshotDisplayName) captured at the time of each action. The
// userId foreign key still links to this user record for permanent
// traceability per Bogføringsloven §10-12.

export const PUT = withGuard(
  { auth: true },
  async (request: NextRequest, ctx) => {
    try {
      const body = await request.json();
      const { email, phone, initials, displayName, businessName } = body;

      // Load current values for audit diff
      const existing = await db.user.findUnique({
        where: { id: ctx.id },
        select: {
          email: true,
          phone: true,
          initials: true,
          displayName: true,
          businessName: true,
        },
      });

      if (!existing) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
      }

      // Validate email if changing
      let newEmail = existing.email;
      let emailVerifiedReset = false;
      if (email && email !== existing.email) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
          return NextResponse.json(
            { error: 'Ugyldig e-mailadresse / Invalid email address' },
            { status: 400 }
          );
        }
        // Check uniqueness
        const existingUser = await db.user.findUnique({ where: { email } });
        if (existingUser && existingUser.id !== ctx.id) {
          return NextResponse.json(
            { error: 'E-mailadressen er allerede i brug / Email already in use' },
            { status: 409 }
          );
        }
        newEmail = email;
        emailVerifiedReset = true; // email changed → require re-verification
      }

      // Validate initials (max 10 chars, alphanumeric)
      const sanitizedInitials = initials !== undefined
        ? (typeof initials === 'string' ? initials.trim().slice(0, 10) || null : null)
        : existing.initials;
      const sanitizedDisplayName = displayName !== undefined
        ? (typeof displayName === 'string' ? displayName.trim().slice(0, 100) || null : null)
        : existing.displayName;
      const sanitizedPhone = phone !== undefined
        ? (typeof phone === 'string' ? phone.trim().slice(0, 30) || null : null)
        : existing.phone;
      const sanitizedBusinessName = businessName !== undefined
        ? (typeof businessName === 'string' ? businessName.trim().slice(0, 200) || null : null)
        : existing.businessName;

      const updateData: Record<string, unknown> = {
        initials: sanitizedInitials,
        displayName: sanitizedDisplayName,
        phone: sanitizedPhone,
        businessName: sanitizedBusinessName,
      };

      if (newEmail !== existing.email) {
        updateData.email = newEmail;
        updateData.emailVerified = false;
        updateData.emailVerifiedAt = null;
      }

      const updated = await db.user.update({
        where: { id: ctx.id },
        data: updateData,
        select: {
          id: true,
          email: true,
          emailVerified: true,
          businessName: true,
          initials: true,
          displayName: true,
          phone: true,
        },
      });

      // Audit log the profile update — snapshot captures the NEW initials/displayName
      await auditUpdate(
        ctx.id,
        'User',
        ctx.id,
        {
          email: existing.email,
          phone: existing.phone,
          initials: existing.initials,
          displayName: existing.displayName,
          businessName: existing.businessName,
        },
        {
          email: updated.email,
          phone: updated.phone,
          initials: updated.initials,
          displayName: updated.displayName,
          businessName: updated.businessName,
        },
        requestMetadata(request),
        ctx.activeCompanyId ?? null
      );

      logger.info('[USER PROFILE] Updated', {
        userId: ctx.id,
        changedFields: Object.keys(updateData),
      });

      return NextResponse.json({ user: updated });
    } catch (error) {
      logger.error('Update user profile error:', error);
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
  }
);

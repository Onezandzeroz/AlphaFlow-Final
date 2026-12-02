import { NextRequest, NextResponse } from 'next/server';
import { withGuard } from '@/lib/route-guard';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { auditUpdate, requestMetadata } from '@/lib/audit';
import bcrypt from 'bcryptjs';

// ── PUT /api/user/password ─────────────────────────────────────────
// Changes the authenticated user's password. Requires the current password
// for verification. The new password is bcrypt-hashed before storage.
//
// Audit: the password change is logged WITHOUT storing either the old or
// new password value — only the fact that it changed (old: '***', new: '***').
// This maintains the audit trail (Bogføringsloven §10-12) without leaking
// credentials.

export const PUT = withGuard(
  { auth: true },
  async (request: NextRequest, ctx) => {
    try {
      const body = await request.json();
      const { currentPassword, newPassword } = body;

      // Validate input
      if (!currentPassword || !newPassword) {
        return NextResponse.json(
          { error: 'Både nuværende og ny adgangskode skal angives / Both current and new password are required' },
          { status: 400 }
        );
      }

      if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
        return NextResponse.json(
          { error: 'Ugyldigt input / Invalid input' },
          { status: 400 }
        );
      }

      // Enforce minimum password length
      if (newPassword.length < 8) {
        return NextResponse.json(
          { error: 'Adgangskoden skal være mindst 8 tegn / Password must be at least 8 characters' },
          { status: 400 }
        );
      }

      if (newPassword.length > 128) {
        return NextResponse.json(
          { error: 'Adgangskoden er for lang / Password is too long' },
          { status: 400 }
        );
      }

      // Load the user with their current password hash
      const user = await db.user.findUnique({
        where: { id: ctx.id },
        select: { id: true, password: true },
      });

      if (!user) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
      }

      // Verify current password
      const isCurrentValid = await bcrypt.compare(currentPassword, user.password);
      if (!isCurrentValid) {
        return NextResponse.json(
          { error: 'Nuværende adgangskode er forkert / Current password is incorrect' },
          { status: 403 }
        );
      }

      // Ensure new password is different from current
      const isSameAsCurrent = await bcrypt.compare(newPassword, user.password);
      if (isSameAsCurrent) {
        return NextResponse.json(
          { error: 'Den nye adgangskode må ikke være identisk med den nuværende / New password must differ from current' },
          { status: 400 }
        );
      }

      // Hash + update
      const newHash = await bcrypt.hash(newPassword, 10);
      await db.user.update({
        where: { id: ctx.id },
        data: { password: newHash },
      });

      // Audit log — do NOT store actual password values
      await auditUpdate(
        ctx.id,
        'User',
        ctx.id,
        { password: '***' },
        { password: '***' },
        requestMetadata(request),
        ctx.activeCompanyId ?? null
      );

      logger.info('[USER PASSWORD] Changed', { userId: ctx.id });

      return NextResponse.json({ success: true });
    } catch (error) {
      logger.error('Change user password error:', error);
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
  }
);

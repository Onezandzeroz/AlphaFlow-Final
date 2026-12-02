'use client';

import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from '@/lib/use-translation';
import { User } from '@/lib/auth-store';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { toast } from '@/lib/hermes-toast';
import {
  UserCircle,
  Mail,
  Phone,
  KeyRound,
  AtSign,
  Save,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  Eye,
  EyeOff,
} from 'lucide-react';

interface UserDetailsTabProps {
  user: User;
}

interface UserProfile {
  id: string;
  email: string;
  emailVerified: boolean;
  businessName: string | null;
  initials: string | null;
  displayName: string | null;
  phone: string | null;
  twoFactorEnabled: boolean;
  createdAt: string;
}

export function UserDetailsTab({ user }: UserDetailsTabProps) {
  const { language } = useTranslation();
  const isDa = language === 'da';

  // ── Profile state ──
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  // Form fields
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [initials, setInitials] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [businessName, setBusinessName] = useState('');

  // ── Password state ──
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);

  // ── Load profile ──
  const fetchProfile = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/user/profile');
      if (!res.ok) throw new Error(isDa ? 'Kunne ikke hente profil' : 'Failed to load profile');
      const data = await res.json();
      setProfile(data.user);
      setEmail(data.user.email || '');
      setPhone(data.user.phone || '');
      setInitials(data.user.initials || '');
      setDisplayName(data.user.displayName || '');
      setBusinessName(data.user.businessName || '');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isDa ? 'Ukendt fejl' : 'Unknown error'));
    } finally {
      setIsLoading(false);
    }
  }, [isDa]);

  useEffect(() => {
    fetchProfile();
  }, [fetchProfile]);

  // ── Save profile ──
  const handleSaveProfile = async () => {
    setIsSaving(true);
    try {
      const res = await fetch('/api/user/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, phone, initials, displayName, businessName }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || (isDa ? 'Kunne ikke gemme' : 'Failed to save'));
      }
      const data = await res.json();
      setProfile(data.user);
      toast.success(isDa ? 'Brugerdetaljer opdateret' : 'User details updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isDa ? 'Ukendt fejl' : 'Unknown error'));
    } finally {
      setIsSaving(false);
    }
  };

  // ── Change password ──
  const handleChangePassword = async () => {
    if (newPassword !== confirmPassword) {
      toast.error(isDa ? 'Adgangskoderne er ikke ens' : 'Passwords do not match');
      return;
    }
    if (newPassword.length < 8) {
      toast.error(isDa ? 'Adgangskoden skal være mindst 8 tegn' : 'Password must be at least 8 characters');
      return;
    }
    setIsChangingPassword(true);
    try {
      const res = await fetch('/api/user/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || (isDa ? 'Kunne ikke ændre adgangskode' : 'Failed to change password'));
      }
      toast.success(isDa ? 'Adgangskode ændret' : 'Password changed');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (isDa ? 'Ukendt fejl' : 'Unknown error'));
    } finally {
      setIsChangingPassword(false);
    }
  };

  const hasProfileChanges =
    profile &&
    (email !== (profile.email || '') ||
      phone !== (profile.phone || '') ||
      initials !== (profile.initials || '') ||
      displayName !== (profile.displayName || '') ||
      businessName !== (profile.businessName || ''));

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* ── Profile Details Card ── */}
      <Card className="stat-card border-0 shadow-lg dark:border dark:border-white/5">
        <CardHeader className="pb-4">
          <CardTitle className="text-base sm:text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-[#14b8a6] to-[#0d9488] flex items-center justify-center shrink-0">
              <UserCircle className="h-4 w-4 text-white" />
            </div>
            {isDa ? 'Brugerdetaljer' : 'User Details'}
          </CardTitle>
          <CardDescription className="text-sm text-gray-500 dark:text-gray-400">
            {isDa
              ? 'Dine personlige oplysninger. Initialer og navn vises i kontrolsporet ved bogførte transaktioner.'
              : 'Your personal details. Initials and name are shown in the audit trail for booked transactions.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Email verification badge */}
          {profile && (
            <div className="flex items-center gap-2 pb-3">
              {profile.emailVerified ? (
                <Badge className="bg-green-500/10 text-green-600 dark:bg-green-500/20 dark:text-green-400 border-green-500/20 gap-1">
                  <ShieldCheck className="h-3 w-3" />
                  {isDa ? 'E-mail bekræftet' : 'Email verified'}
                </Badge>
              ) : (
                <Badge className="bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400 border-amber-500/20 gap-1">
                  <ShieldAlert className="h-3 w-3" />
                  {isDa ? 'E-mail ikke bekræftet' : 'Email not verified'}
                </Badge>
              )}
              {profile.twoFactorEnabled && (
                <Badge className="bg-[#0d9488]/10 text-[#0d9488] dark:bg-[#0d9488]/20 dark:text-[#2dd4bf] border-[#0d9488]/20 gap-1">
                  <KeyRound className="h-3 w-3" />
                  {isDa ? '2FA aktiveret' : '2FA enabled'}
                </Badge>
              )}
            </div>
          )}

          {/* Email */}
          <div className="space-y-1.5">
            <Label htmlFor="profile-email" className="text-sm font-medium flex items-center gap-1.5">
              <Mail className="h-3.5 w-3.5 text-muted-foreground" />
              {isDa ? 'E-mail' : 'Email'}
            </Label>
            <Input
              id="profile-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nav@virksomhed.dk"
              className="max-w-md"
            />
            <p className="text-xs text-muted-foreground">
              {isDa
                ? 'Bruges til login og notifikationer. Hvis du ændrer e-mail, skal den bekræftes igen.'
                : 'Used for login and notifications. If you change email, it must be re-verified.'}
            </p>
          </div>

          {/* Display Name + Initials (side by side) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
            <div className="space-y-1.5">
              <Label htmlFor="profile-display-name" className="text-sm font-medium flex items-center gap-1.5">
                <UserCircle className="h-3.5 w-3.5 text-muted-foreground" />
                {isDa ? 'Fuldt navn' : 'Display name'}
              </Label>
              <Input
                id="profile-display-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={isDa ? 'f.eks. Jess Martin Christoffersen' : 'e.g. Jess Martin Christoffersen'}
                maxLength={100}
              />
              <p className="text-xs text-muted-foreground">
                {isDa
                  ? 'Vises i kontrolsporet og på posteringer. Kan ændres — ældre transaktioner bevarer det gamle navn.'
                  : 'Shown in the audit trail and on transactions. Can be changed — old transactions retain the previous name.'}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="profile-initials" className="text-sm font-medium flex items-center gap-1.5">
                <AtSign className="h-3.5 w-3.5 text-muted-foreground" />
                {isDa ? 'Initialer' : 'Initials'}
              </Label>
              <Input
                id="profile-initials"
                type="text"
                value={initials}
                onChange={(e) => setInitials(e.target.value)}
                placeholder={isDa ? 'f.eks. JMC' : 'e.g. JMC'}
                maxLength={10}
                className="uppercase"
                style={{ textTransform: 'uppercase' }}
              />
              <p className="text-xs text-muted-foreground">
                {isDa
                  ? 'Korte initialer (2-4 tegn). Vises i kontrolsporet som "Bogført af: JMC".'
                  : 'Short initials (2-4 chars). Shown in the audit trail as "Booked by: JMC".'}
              </p>
            </div>
          </div>

          {/* Phone + Business Name (side by side) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
            <div className="space-y-1.5">
              <Label htmlFor="profile-phone" className="text-sm font-medium flex items-center gap-1.5">
                <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                {isDa ? 'Telefonnummer' : 'Phone number'}
              </Label>
              <Input
                id="profile-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+45 12 34 56 78"
                maxLength={30}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="profile-business-name" className="text-sm font-medium flex items-center gap-1.5">
                <UserCircle className="h-3.5 w-3.5 text-muted-foreground" />
                {isDa ? 'Virksomhedsnavn (personligt)' : 'Business name (personal)'}
              </Label>
              <Input
                id="profile-business-name"
                type="text"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder={isDa ? 'Dit navn / firmanavn' : 'Your name / company name'}
                maxLength={200}
              />
              <p className="text-xs text-muted-foreground">
                {isDa
                  ? 'Bruges som fallback i kontrolsporet hvis initialer/navn ikke er angivet.'
                  : 'Used as fallback in the audit trail if initials/name are not set.'}
              </p>
            </div>
          </div>

          {/* Traceability notice */}
          <div className="rounded-lg bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 p-3">
            <p className="text-xs text-blue-700 dark:text-blue-300 flex items-start gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                {isDa
                  ? 'Sporbarhed: Når du ændrer initialer eller navn, bevares det gamle navn på alle tidligere transaktioner i kontrolsporet. Dette sikrer at historiske posteringer altid kan spores tilbage til den person der udførte dem, som dengang var kendt (Bogføringsloven §10-12).'
                  : 'Traceability: When you change initials or name, the previous name is preserved on all past transactions in the audit trail. This ensures historical transactions can always be traced back to the person who performed them, as they were known at the time (Bookkeeping Act §10-12).'}
              </span>
            </p>
          </div>

          {/* Save button */}
          <div className="flex justify-end pt-2">
            <Button
              onClick={handleSaveProfile}
              disabled={!hasProfileChanges || isSaving}
              className="gap-2"
            >
              {isSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              {isSaving
                ? (isDa ? 'Gemmer...' : 'Saving...')
                : (isDa ? 'Gem ændringer' : 'Save changes')}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* ── Password Change Card ── */}
      <Card className="stat-card border-0 shadow-lg dark:border dark:border-white/5">
        <CardHeader className="pb-4">
          <CardTitle className="text-base sm:text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-gray-600 to-gray-700 flex items-center justify-center shrink-0">
              <KeyRound className="h-4 w-4 text-white" />
            </div>
            {isDa ? 'Skift adgangskode' : 'Change password'}
          </CardTitle>
          <CardDescription className="text-sm text-gray-500 dark:text-gray-400">
            {isDa
              ? 'Angiv din nuværende adgangskode for at bekræfte din identitet, vælg derefter en ny.'
              : 'Enter your current password to verify your identity, then choose a new one.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 max-w-md">
          {/* Current password */}
          <div className="space-y-1.5">
            <Label htmlFor="current-password" className="text-sm font-medium">
              {isDa ? 'Nuværende adgangskode' : 'Current password'}
            </Label>
            <div className="relative">
              <Input
                id="current-password"
                type={showCurrentPassword ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="••••••••"
                className="pr-10"
                autoComplete="current-password"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showCurrentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <Separator />

          {/* New password */}
          <div className="space-y-1.5">
            <Label htmlFor="new-password" className="text-sm font-medium">
              {isDa ? 'Ny adgangskode' : 'New password'}
            </Label>
            <div className="relative">
              <Input
                id="new-password"
                type={showNewPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={isDa ? 'Mindst 8 tegn' : 'At least 8 characters'}
                className="pr-10"
                autoComplete="new-password"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword(!showNewPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {newPassword && newPassword.length < 8 && (
              <p className="text-xs text-red-500">
                {isDa ? 'Adgangskoden skal være mindst 8 tegn' : 'Password must be at least 8 characters'}
              </p>
            )}
          </div>

          {/* Confirm password */}
          <div className="space-y-1.5">
            <Label htmlFor="confirm-password" className="text-sm font-medium">
              {isDa ? 'Bekræft ny adgangskode' : 'Confirm new password'}
            </Label>
            <Input
              id="confirm-password"
              type={showNewPassword ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete="new-password"
            />
            {confirmPassword && newPassword !== confirmPassword && (
              <p className="text-xs text-red-500">
                {isDa ? 'Adgangskoderne er ikke ens' : 'Passwords do not match'}
              </p>
            )}
            {confirmPassword && newPassword === confirmPassword && newPassword.length >= 8 && (
              <p className="text-xs text-green-500 flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" />
                {isDa ? 'Adgangskoder matcher' : 'Passwords match'}
              </p>
            )}
          </div>

          {/* Change password button */}
          <div className="flex justify-end pt-2">
            <Button
              onClick={handleChangePassword}
              disabled={!currentPassword || !newPassword || !confirmPassword || isChangingPassword || newPassword !== confirmPassword}
              variant="outline"
              className="gap-2"
            >
              {isChangingPassword ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              {isChangingPassword
                ? (isDa ? 'Ændrer...' : 'Changing...')
                : (isDa ? 'Skift adgangskode' : 'Change password')}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

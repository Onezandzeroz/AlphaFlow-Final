'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { toast } from '@/lib/hermes-toast';
import { WifiOff } from 'lucide-react';
import { useTranslation } from '@/lib/use-translation';

export function OfflineNotice() {
  const { t } = useTranslation();
  // Track whether the user has ACTUALLY been offline at least once during
  // this session. Without this, the "back online" toast fires on every
  // initial mount where navigator.onLine === true — including the very
  // first page load and any SPA re-render — which is excessive and
  // confusing (the user was never offline to begin with).
  const wasActuallyOffline = useRef(false);

  // Use useSyncExternalStore for hydration-safe online status
  const isOffline = useSyncExternalStore(
    (callback) => {
      window.addEventListener('online', callback);
      window.addEventListener('offline', callback);
      return () => {
        window.removeEventListener('online', callback);
        window.removeEventListener('offline', callback);
      };
    },
    () => !navigator.onLine,
    () => false // server snapshot - always assume online
  );

  useEffect(() => {
    if (isOffline) {
      // User is offline — mark that we've seen an offline state so the
      // "back online" toast can fire when connectivity returns.
      wasActuallyOffline.current = true;
      toast.warning(t('offlineTitle'), {
        description: t('offlineDescription'),
        icon: <WifiOff className="h-4 w-4" />,
        duration: Infinity,
        id: 'offline-notice',
      });
    } else {
      // Only show "back online" toast if the user was ACTUALLY offline
      // at some point in this session. This prevents the toast from
      // firing on initial mount / page load when the user was never
      // offline.
      if (wasActuallyOffline.current) {
        toast.success(t('onlineTitle'), {
          description: t('onlineDescription'),
          duration: 3000,
          id: 'online-notice',
        });
        wasActuallyOffline.current = false; // reset — only show once per offline episode
      }
      toast.dismiss('offline-notice');
    }
  }, [isOffline, t]);

  if (!isOffline) return null;

  return (
    <div
      className="fixed top-0 left-0 right-0 z-[100] bg-amber-500 text-white text-center text-sm py-2 px-4 flex items-center justify-center gap-2"
      role="alert"
      aria-live="assertive"
    >
      <WifiOff className="h-4 w-4 shrink-0" />
      <span>{t('offlineBanner')}</span>
    </div>
  );
}

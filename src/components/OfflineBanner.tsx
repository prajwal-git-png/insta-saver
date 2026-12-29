import {WifiOff} from 'lucide-react';
import {useOnlineStatus} from '../hooks/useOnlineStatus';

export function OfflineBanner() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-[var(--swiss-black)] text-[var(--swiss-white)] border-b border-[var(--swiss-tan)] px-5 py-2.5"
    >
      <div className="max-w-[72rem] mx-auto flex items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5">
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="tracking-[0.06em] uppercase font-medium">
            Offline
          </span>
          <span aria-hidden="true" className="text-[var(--swiss-grey)]">
            ·
          </span>
          <span>Saved videos in your vault play and export normally.</span>
        </div>
      </div>
    </div>
  );
}

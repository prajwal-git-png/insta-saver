import {Download, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  label?: string;
}

export function PWAInstallButton({
  compact = false,
  label = 'Install App',
}: PWAInstallButtonProps) {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    if (!showIOSGuide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowIOSGuide(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showIOSGuide]);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          compact
            ? 'button min-h-[40px] px-4 py-2 text-[11px] shrink-0'
            : 'button shrink-0'
        }
      >
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{label}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            compact
              ? 'button button--outline min-h-[40px] px-4 py-2 text-[11px] shrink-0'
              : 'button button--outline shrink-0'
          }
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{label}</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-6"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full max-w-md bg-[var(--swiss-white)] border-t-2 border-[var(--swiss-black)] p-6 pb-safe">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="eyebrow">iOS Safari</p>
                  <h2 id="ios-install-title" className="mt-2 text-2xl">
                    Add to Home Screen
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install instructions"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center border border-[var(--swiss-rule)] hover:border-[var(--swiss-black)] transition-colors"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <ol className="mt-6 space-y-4 text-sm text-[var(--swiss-text)] border-t border-[var(--swiss-rule)] pt-5">
                <li className="flex gap-4">
                  <span className="font-medium text-[var(--swiss-black)] tabular-nums shrink-0">
                    01
                  </span>
                  <span>
                    Tap the <strong className="text-[var(--swiss-black)]">Share</strong>{' '}
                    icon in the Safari toolbar.
                  </span>
                </li>
                <li className="flex gap-4">
                  <span className="font-medium text-[var(--swiss-black)] tabular-nums shrink-0">
                    02
                  </span>
                  <span>
                    Scroll down and choose{' '}
                    <strong className="text-[var(--swiss-black)]">
                      Add to Home Screen
                    </strong>
                    .
                  </span>
                </li>
                <li className="flex gap-4">
                  <span className="font-medium text-[var(--swiss-black)] tabular-nums shrink-0">
                    03
                  </span>
                  <span>
                    Tap <strong className="text-[var(--swiss-black)]">Add</strong> to
                    launch InstaSaver offline like a native app.
                  </span>
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="button mt-6 w-full"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

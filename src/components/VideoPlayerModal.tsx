import {Download, Share2, Trash2, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {
  buildSafeFilename,
  canShareFiles,
  formatBytes,
  formatDuration,
  getVaultMediaBlob,
  shareMediaFile,
  triggerBlobDownload,
} from '../lib/vaultDb';
import type {VaultItemMeta} from '../types/media';

interface VideoPlayerModalProps {
  item: VaultItemMeta | null;
  onClose: () => void;
  onDelete: (id: string) => Promise<void>;
}

export function VideoPlayerModal({
  item,
  onClose,
  onDelete,
}: VideoPlayerModalProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const shareSupported = canShareFiles();

  useEffect(() => {
    if (!item) {
      setObjectUrl(null);
      setBlob(null);
      setError(null);
      setConfirmDelete(false);
      setActionMessage(null);
      return;
    }

    let cancelled = false;
    let activeUrl: string | null = null;

    setLoading(true);
    setError(null);
    setConfirmDelete(false);
    setActionMessage(null);

    getVaultMediaBlob(item.id)
      .then((loadedBlob) => {
        if (cancelled) return;
        if (!loadedBlob) {
          setError('Media file could not be located in device storage.');
          setLoading(false);
          return;
        }
        activeUrl = URL.createObjectURL(loadedBlob);
        setBlob(loadedBlob);
        setObjectUrl(activeUrl);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setError('Could not load saved video from offline storage.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (activeUrl) {
        URL.revokeObjectURL(activeUrl);
      }
    };
  }, [item]);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onClose]);

  if (!item) return null;

  const filename = buildSafeFilename(item.title, item.author, item.mimeType);

  const handleDownload = () => {
    if (!blob) return;
    triggerBlobDownload(blob, filename);
    setActionMessage('File exported to your device downloads.');
  };

  const handleShare = async () => {
    if (!blob) return;
    const result = await shareMediaFile(blob, filename, item.title);
    if (result === 'shared') {
      setActionMessage('Shared successfully.');
    } else if (result === 'unsupported') {
      triggerBlobDownload(blob, filename);
      setActionMessage('Direct share unavailable — file downloaded instead.');
    }
  };

  const handleConfirmDelete = async () => {
    await onDelete(item.id);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vault-player-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl bg-[var(--swiss-white)] border-t-2 border-[var(--swiss-black)] sm:my-auto max-h-[95vh] flex flex-col">
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--swiss-rule)]">
          <div className="min-w-0">
            <p className="eyebrow">
              {item.sourceKind === 'instagram' ? 'Saved Offline' : 'Local Import'}
            </p>
            <h2
              id="vault-player-title"
              className="mt-1 text-xl sm:text-2xl truncate text-[var(--swiss-black)]"
            >
              {item.title}
            </h2>
            <p className="mt-1 text-xs text-[var(--swiss-text)] tabular-nums">
              <span>@{item.author}</span>
              <span aria-hidden="true"> · </span>
              <span>{item.qualityLabel}</span>
              {item.width > 0 && item.height > 0 && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>
                    {item.width}×{item.height}
                  </span>
                </>
              )}
              {item.durationSec !== null && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>{formatDuration(item.durationSec)}</span>
                </>
              )}
              <span aria-hidden="true"> · </span>
              <span>{formatBytes(item.sizeBytes)}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close player"
            className="min-h-[44px] min-w-[44px] shrink-0 flex items-center justify-center border border-[var(--swiss-rule)] hover:border-[var(--swiss-black)] transition-colors"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="bg-[var(--swiss-black)] flex items-center justify-center min-h-[240px] max-h-[58vh] overflow-hidden">
          {loading && (
            <p className="text-xs uppercase tracking-[0.1em] text-[var(--swiss-white)] py-16">
              Loading local media…
            </p>
          )}
          {!loading && error && (
            <p className="text-sm text-[var(--swiss-white)] px-6 py-12 text-center">
              {error}
            </p>
          )}
          {!loading && !error && objectUrl && item.type === 'video' && (
            <video
              src={objectUrl}
              controls
              playsInline
              autoPlay
              className="w-full max-h-[58vh] object-contain bg-black"
            />
          )}
          {!loading && !error && objectUrl && item.type === 'image' && (
            <img
              src={objectUrl}
              alt={item.title}
              className="w-full max-h-[58vh] object-contain bg-black"
            />
          )}
        </div>

        <div className="px-5 py-4 border-t border-[var(--swiss-rule)] pb-safe">
          {item.caption && (
            <p className="text-sm text-[var(--swiss-text)] line-clamp-2 mb-4">
              {item.caption}
            </p>
          )}

          {actionMessage && (
            <p className="text-xs text-[var(--swiss-black)] mb-3 pb-2 border-b border-[var(--swiss-tan)]">
              {actionMessage}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleDownload}
              disabled={!blob}
              className="button flex-1 sm:flex-none"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Export File</span>
            </button>

            {shareSupported && (
              <button
                type="button"
                onClick={() => void handleShare()}
                disabled={!blob}
                className="button button--outline flex-1 sm:flex-none"
              >
                <Share2 className="h-4 w-4" aria-hidden="true" />
                <span>Share</span>
              </button>
            )}

            <div className="ml-auto flex items-center gap-2">
              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  aria-label="Delete saved video"
                  className="min-h-[44px] min-w-[44px] px-3 flex items-center justify-center gap-2 border border-[var(--swiss-rule)] text-xs uppercase tracking-[0.08em] text-[var(--swiss-text)] hover:border-[var(--swiss-black)] hover:text-[var(--swiss-black)] transition-colors"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Delete</span>
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleConfirmDelete()}
                    className="min-h-[44px] px-4 bg-[var(--swiss-black)] text-[var(--swiss-white)] text-xs uppercase tracking-[0.08em]"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-[44px] px-3 border border-[var(--swiss-black)] text-xs uppercase tracking-[0.08em] text-[var(--swiss-black)]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

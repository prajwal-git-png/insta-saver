import {Check, Download, Edit3, Share2, Trash2, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {
  buildSafeFilename,
  canShareFiles,
  formatBytes,
  formatDuration,
  getVaultMediaBlob,
  shareMediaFile,
  triggerBlobDownload,
  updateVaultItemMeta,
} from '../lib/vaultDb';
import type {VaultItemMeta} from '../types/media';

interface VideoPlayerModalProps {
  item: VaultItemMeta | null;
  onClose: () => void;
  onDelete: (id: string) => Promise<void>;
  onUpdated: (item: VaultItemMeta) => void;
}

export function VideoPlayerModal({
  item,
  onClose,
  onDelete,
  onUpdated,
}: VideoPlayerModalProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftAuthor, setDraftAuthor] = useState('');
  const [draftNotes, setDraftNotes] = useState('');

  const shareSupported = canShareFiles();

  useEffect(() => {
    if (!item) {
      setObjectUrl(null);
      setBlob(null);
      setError(null);
      setConfirmDelete(false);
      setActionMessage(null);
      setEditing(false);
      return;
    }

    setDraftTitle(item.title);
    setDraftAuthor(item.author);
    setDraftNotes(item.notes || '');
    setEditing(false);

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
    setActionMessage('Saved copy to your device downloads.');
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

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    const updated = await updateVaultItemMeta(item.id, {
      title: draftTitle,
      author: draftAuthor,
      notes: draftNotes,
    });
    if (updated) {
      onUpdated(updated);
      setActionMessage('Details updated locally.');
    }
    setEditing(false);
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
          <div className="min-w-0 flex-1">
            <p className="eyebrow">Offline Copy</p>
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
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setEditing((prev) => !prev)}
              aria-label="Edit details"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center border border-[var(--swiss-rule)] hover:border-[var(--swiss-black)] transition-colors"
            >
              <Edit3 className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close player"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center border border-[var(--swiss-rule)] hover:border-[var(--swiss-black)] transition-colors"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="bg-[var(--swiss-black)] flex items-center justify-center min-h-[220px] max-h-[54vh] overflow-hidden">
          {loading && (
            <p className="text-xs uppercase tracking-[0.1em] text-[var(--swiss-white)] py-16">
              Loading media…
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
              className="w-full max-h-[54vh] object-contain bg-black"
            />
          )}
          {!loading && !error && objectUrl && item.type === 'image' && (
            <img
              src={objectUrl}
              alt={item.title}
              className="w-full max-h-[54vh] object-contain bg-black"
            />
          )}
        </div>

        <div className="px-5 py-4 border-t border-[var(--swiss-rule)] pb-safe overflow-y-auto">
          {editing ? (
            <form onSubmit={(e) => void handleSaveDetails(e)} className="space-y-3 mb-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-title" className="eyebrow block mb-1">
                    Title
                  </label>
                  <input
                    id="edit-title"
                    type="text"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    className="swiss-input min-h-[42px] text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="edit-author" className="eyebrow block mb-1">
                    Creator
                  </label>
                  <input
                    id="edit-author"
                    type="text"
                    value={draftAuthor}
                    onChange={(e) => setDraftAuthor(e.target.value)}
                    placeholder="username"
                    className="swiss-input min-h-[42px] text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="edit-notes" className="eyebrow block mb-1">
                  Note
                </label>
                <input
                  id="edit-notes"
                  type="text"
                  value={draftNotes}
                  onChange={(e) => setDraftNotes(e.target.value)}
                  placeholder="Optional caption or reminder"
                  className="swiss-input min-h-[42px] text-sm"
                />
              </div>
              <div className="flex gap-2">
                <button type="submit" className="button min-h-[42px] py-2 px-4">
                  <Check className="h-4 w-4" aria-hidden="true" />
                  <span>Save Details</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="button button--outline min-h-[42px] py-2 px-4"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            item.notes && (
              <p className="text-sm text-[var(--swiss-text)] mb-4">
                {item.notes}
              </p>
            )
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

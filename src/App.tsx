import {
  Archive,
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  HardDrive,
  Link2,
  Plus,
  Search,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {OfflineBanner} from './components/OfflineBanner';
import {PWAInstallButton} from './components/PWAInstallButton';
import {VaultCard} from './components/VaultCard';
import {VideoPlayerModal} from './components/VideoPlayerModal';
import {usePWAInstall} from './hooks/usePWAInstall';
import {
  clearVault,
  deleteVaultItem,
  extractLocalFileDetails,
  formatBytes,
  getStorageSummary,
  listVaultItems,
  loadSavedLinks,
  parseLinkInfo,
  persistSavedLinks,
  saveToVault,
} from './lib/vaultDb';
import type {
  AppView,
  SavedLink,
  StorageSummary,
  VaultItemMeta,
} from './types/media';

export default function App() {
  const {isInstalled} = usePWAInstall();

  const [view, setView] = useState<AppView>('save');
  const [vaultItems, setVaultItems] = useState<VaultItemMeta[]>([]);
  const [vaultLoading, setVaultLoading] = useState(true);
  const [storageSummary, setStorageSummary] = useState<StorageSummary>({
    usedBytes: 0,
    quotaBytes: 0,
    vaultBytes: 0,
    itemCount: 0,
  });

  const [savedLinks, setSavedLinks] = useState<SavedLink[]>(() =>
    loadSavedLinks(),
  );
  const [linkInput, setLinkInput] = useState('');
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [importing, setImporting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  const [vaultFilter, setVaultFilter] = useState<'all' | 'video' | 'image'>(
    'all',
  );
  const [vaultSearch, setVaultSearch] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [playingItem, setPlayingItem] = useState<VaultItemMeta | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshVault = useCallback(async () => {
    try {
      const items = await listVaultItems();
      setVaultItems(items);
      const summary = await getStorageSummary(items);
      setStorageSummary(summary);
    } catch {
      // IndexedDB unavailable in restricted private context
    } finally {
      setVaultLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshVault();
  }, [refreshVault]);

  const addLinkBookmark = useCallback(
    (raw: string) => {
      setLinkError(null);
      setLinkNotice(null);
      const parsed = parseLinkInfo(raw);
      if (!parsed) {
        setLinkError('Paste a valid web or Instagram link.');
        return;
      }

      setSavedLinks((prev) => {
        const deduped = prev.filter((item) => item.url !== parsed.url);
        const next: SavedLink[] = [
          {
            id: `lnk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            url: parsed.url,
            label: parsed.label,
            kind: parsed.kind,
            savedAt: Date.now(),
          },
          ...deduped,
        ].slice(0, 100);
        persistSavedLinks(next);
        return next;
      });

      setLinkInput('');
      setLinkNotice('Saved link locally on your device.');
    },
    [],
  );

  // Handle Android PWA Share Target launch query parameters (zero API)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedText =
      params.get('url') || params.get('text') || params.get('title') || '';
    if (!sharedText) return;
    window.history.replaceState({}, '', window.location.pathname);
    const parsed = parseLinkInfo(sharedText);
    if (parsed) {
      addLinkBookmark(parsed.url);
      setView('save');
    }
  }, [addLinkBookmark]);

  const saveFilesList = useCallback(
    async (files: FileList | File[]) => {
      const fileArray = Array.from(files).filter(
        (file) =>
          file.type.startsWith('video/') || file.type.startsWith('image/'),
      );
      if (fileArray.length === 0) {
        setErrorNotice('Please choose a video or image file.');
        return;
      }

      setImporting(true);
      setErrorNotice(null);
      setStatusNotice(null);

      let savedCount = 0;
      let totalBytes = 0;

      try {
        for (const file of fileArray) {
          const details = await extractLocalFileDetails(file);
          const isVideo = file.type.startsWith('video/');
          const qualityLabel =
            details.height >= 1080 || details.width >= 1920
              ? '1080p HD'
              : details.height >= 720 || details.width >= 1280
                ? '720p HD'
                : 'Original';

          const cleanTitle =
            file.name
              .replace(/\.[^.]+$/, '')
              .replace(/[_-]+/g, ' ')
              .trim() || (isVideo ? 'Saved Video' : 'Saved Photo');

          await saveToVault({
            id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            title: cleanTitle,
            author: 'device',
            notes: '',
            type: isVideo ? 'video' : 'image',
            qualityLabel,
            width: details.width,
            height: details.height,
            durationSec: details.durationSec,
            mimeType: file.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
            sizeBytes: file.size,
            sourceUrl: '',
            savedAt: Date.now(),
            hasThumbnail: Boolean(details.thumbnailBlob),
            mediaBlob: file,
            thumbnailBlob: details.thumbnailBlob,
          });
          savedCount += 1;
          totalBytes += file.size;
        }

        await refreshVault();
        setStatusNotice(
          `Saved ${savedCount} ${savedCount === 1 ? 'file' : 'files'} (${formatBytes(totalBytes)}) for offline playback.`,
        );
      } catch (err) {
        setErrorNotice(
          err instanceof Error
            ? err.message
            : 'Could not save the selected file.',
        );
      } finally {
        setImporting(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [refreshVault],
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void saveFilesList(e.target.files);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void saveFilesList(e.dataTransfer.files);
    }
  };

  const handlePasteLink = async () => {
    setLinkError(null);
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        setLinkError('Clipboard is empty. Copy a link first.');
        return;
      }
      setLinkInput(clip.trim());
    } catch {
      setLinkError('Long-press inside the field to paste.');
    }
  };

  const handleCopyLink = async (link: SavedLink) => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopiedId(link.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === link.id ? null : current));
      }, 1500);
    } catch {
      setLinkError('Copy blocked by browser.');
    }
  };

  const handleDeleteLink = (id: string) => {
    setSavedLinks((prev) => {
      const next = prev.filter((item) => item.id !== id);
      persistSavedLinks(next);
      return next;
    });
  };

  const handleDeleteItem = async (id: string) => {
    await deleteVaultItem(id);
    await refreshVault();
  };

  const handleUpdatedItem = (updated: VaultItemMeta) => {
    setVaultItems((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item)),
    );
    setPlayingItem(updated);
  };

  const handleClearVault = async () => {
    await clearVault();
    setConfirmClearAll(false);
    await refreshVault();
  };

  const filteredVault = useMemo(() => {
    const q = vaultSearch.trim().toLowerCase();
    return vaultItems.filter((item) => {
      if (vaultFilter !== 'all' && item.type !== vaultFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.author.toLowerCase().includes(q) ||
        (item.notes || '').toLowerCase().includes(q)
      );
    });
  }, [vaultItems, vaultFilter, vaultSearch]);

  const storagePercent =
    storageSummary.quotaBytes > 0
      ? Math.min(
          100,
          Math.max(
            storageSummary.usedBytes > 0 ? 1 : 0,
            Math.round(
              (storageSummary.usedBytes / storageSummary.quotaBytes) * 100,
            ),
          ),
        )
      : 0;

  return (
    <div className="min-h-screen flex flex-col bg-[var(--swiss-white)] text-[var(--swiss-black)]">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,image/*"
        multiple
        onChange={handleFileChange}
        className="sr-only"
      />

      {/* Sticky Top Header — Compact 56px Swiss 3-Zone Bar */}
      <header className="sticky top-0 z-40 h-14 bg-[var(--swiss-white)] border-b border-[var(--swiss-rule)] px-5 md:px-8">
        <div className="max-w-[72rem] mx-auto h-full flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setView('save');
              window.scrollTo({top: 0, behavior: 'smooth'});
            }}
            className="text-base font-medium tracking-[-0.01em] text-[var(--swiss-black)] whitespace-nowrap shrink-0"
          >
            InstaSaver
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-8 text-xs uppercase tracking-[0.1em]"
          >
            {(
              [
                ['save', 'Save'],
                ['vault', `Vault (${vaultItems.length})`],
                ['install', 'Install'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setView(key)}
                className={`h-14 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  view === key
                    ? 'border-[var(--swiss-black)] text-[var(--swiss-black)] font-medium'
                    : 'border-transparent text-[var(--swiss-text)] hover:text-[var(--swiss-black)]'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton compact label="Install" />
          </div>
        </div>
      </header>

      <OfflineBanner />

      <main id="top" className="flex-1 pb-20 md:pb-0">
        {view === 'save' && (
          <>
            {/* Section 1: Zero-API Local Video & Photo Saver */}
            <section className="bg-[var(--swiss-white)]">
              <div className="swiss-grid items-start">
                <div className="col-span-12 lg:col-span-5 lg:pr-4">
                  <p className="eyebrow">Offline Media Vault</p>
                  <h1 className="mt-4 text-[clamp(2.25rem,4.5vw,3.5rem)] text-[var(--swiss-black)]">
                    Save videos directly on your device.
                  </h1>
                  <p className="mt-5 text-[15px] text-[var(--swiss-text)] max-w-[38ch]">
                    Store reels, videos, and photos at original quality inside
                    your private offline vault. No API, no servers, no waiting.
                  </p>
                </div>

                <div className="col-span-12 lg:col-span-7">
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleDrop}
                    className={`card transition-colors ${
                      isDragging ? 'border-t-[var(--swiss-tan)] bg-[var(--swiss-paper)] px-5 pb-6' : ''
                    }`}
                  >
                    <p className="eyebrow">Add Media</p>
                    <h2 className="mt-2 text-2xl sm:text-3xl text-[var(--swiss-black)]">
                      {importing
                        ? 'Saving to device…'
                        : 'Select video or photo files'}
                    </h2>
                    <p className="mt-3 text-sm text-[var(--swiss-text)] max-w-[46ch]">
                      Choose one or more files from your phone gallery or
                      downloads folder. Original resolution is preserved with
                      instant offline playback and one-tap export.
                    </p>

                    <div className="mt-6 flex flex-col sm:flex-row gap-3">
                      <button
                        type="button"
                        disabled={importing}
                        onClick={() => fileInputRef.current?.click()}
                        className="button w-full sm:w-auto sm:min-w-[220px]"
                      >
                        <Upload className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {importing ? 'Saving…' : 'Choose Files'}
                        </span>
                      </button>

                      {vaultItems.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setView('vault')}
                          className="button button--outline w-full sm:w-auto"
                        >
                          <Archive className="h-4 w-4" aria-hidden="true" />
                          <span>Open Vault ({vaultItems.length})</span>
                        </button>
                      )}
                    </div>

                    <p className="mt-4 text-xs text-[var(--swiss-text)]">
                      Supports MP4, MOV, WebM, JPG, PNG, and WebP · Drag and
                      drop on desktop
                    </p>

                    {errorNotice && (
                      <div
                        role="alert"
                        className="mt-5 pt-4 border-t border-[var(--swiss-black)] text-sm text-[var(--swiss-black)]"
                      >
                        {errorNotice}
                      </div>
                    )}

                    {statusNotice && !errorNotice && (
                      <div
                        role="status"
                        className="mt-5 pt-4 border-t border-[var(--swiss-tan)] text-sm text-[var(--swiss-black)] flex items-center justify-between gap-3 flex-wrap"
                      >
                        <span className="flex items-center gap-2">
                          <Check
                            className="h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                          <span>{statusNotice}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setView('vault')}
                          className="text-xs uppercase tracking-[0.08em] underline underline-offset-4 hover:text-[var(--swiss-text)]"
                        >
                          View in Vault
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Section 2: Paper Band — Saved Links Queue & Metrics */}
            <section className="band">
              <div className="swiss-grid items-start">
                <div className="col-span-12 lg:col-span-7">
                  <div className="card">
                    <p className="eyebrow">Link Bookmarks</p>
                    <h2 className="mt-2 text-2xl text-[var(--swiss-black)]">
                      Keep Instagram links for later.
                    </h2>
                    <p className="mt-2 text-sm text-[var(--swiss-text)] max-w-[50ch]">
                      Paste any reel, post, or direct media link to bookmark it
                      offline in your list. On Android, you can also share links
                      straight from Instagram to InstaSaver.
                    </p>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        addLinkBookmark(linkInput);
                      }}
                      className="mt-5 flex flex-col sm:flex-row gap-3"
                      noValidate
                    >
                      <div className="relative flex-1">
                        <input
                          type="url"
                          inputMode="url"
                          autoComplete="off"
                          autoCapitalize="none"
                          value={linkInput}
                          onChange={(e) => setLinkInput(e.target.value)}
                          placeholder="https://www.instagram.com/reel/..."
                          aria-label="Instagram or media link"
                          className="swiss-input pr-11"
                        />
                        {linkInput && (
                          <button
                            type="button"
                            onClick={() => {
                              setLinkInput('');
                              setLinkError(null);
                            }}
                            aria-label="Clear link field"
                            className="absolute right-0 top-0 h-12 w-11 flex items-center justify-center text-[var(--swiss-text)] hover:text-[var(--swiss-black)]"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handlePasteLink()}
                          aria-label="Paste from clipboard"
                          className="button button--outline min-w-[48px] px-3.5"
                        >
                          <ClipboardPaste
                            className="h-4 w-4"
                            aria-hidden="true"
                          />
                        </button>
                        <button type="submit" className="button flex-1 sm:flex-none">
                          <Plus className="h-4 w-4" aria-hidden="true" />
                          <span>Save Link</span>
                        </button>
                      </div>
                    </form>

                    {linkError && (
                      <p
                        role="alert"
                        className="mt-3 text-xs text-[var(--swiss-black)]"
                      >
                        {linkError}
                      </p>
                    )}

                    {linkNotice && !linkError && (
                      <p
                        role="status"
                        className="mt-3 text-xs text-[var(--swiss-black)]"
                      >
                        {linkNotice}
                      </p>
                    )}

                    {savedLinks.length > 0 && (
                      <ul className="mt-6 divide-y divide-[var(--swiss-rule)] border-t border-[var(--swiss-rule)]">
                        {savedLinks.slice(0, 6).map((link) => (
                          <li
                            key={link.id}
                            className="py-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium text-[var(--swiss-black)] truncate flex items-center gap-2">
                                <Link2
                                  className="h-3.5 w-3.5 shrink-0 text-[var(--swiss-text)]"
                                  aria-hidden="true"
                                />
                                <span className="truncate">{link.label}</span>
                              </p>
                              <p className="text-xs text-[var(--swiss-text)] truncate mt-0.5">
                                {link.url}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <a
                                href={link.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Open ${link.label}`}
                                className="min-h-[40px] min-w-[40px] flex items-center justify-center border border-[var(--swiss-rule)] bg-[var(--swiss-white)] text-[var(--swiss-black)] hover:border-[var(--swiss-black)] transition-colors"
                              >
                                <ExternalLink
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                              </a>
                              <button
                                type="button"
                                onClick={() => void handleCopyLink(link)}
                                aria-label={`Copy ${link.label}`}
                                className="min-h-[40px] min-w-[40px] flex items-center justify-center border border-[var(--swiss-rule)] bg-[var(--swiss-white)] text-[var(--swiss-black)] hover:border-[var(--swiss-black)] transition-colors"
                              >
                                {copiedId === link.id ? (
                                  <Check
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Copy
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteLink(link.id)}
                                aria-label={`Remove ${link.label}`}
                                className="min-h-[40px] min-w-[40px] flex items-center justify-center border border-[var(--swiss-rule)] bg-[var(--swiss-white)] text-[var(--swiss-text)] hover:border-[var(--swiss-black)] hover:text-[var(--swiss-black)] transition-colors"
                              >
                                <Trash2
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="col-span-12 lg:col-span-5 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 gap-6">
                  <div className="card">
                    <p className="eyebrow">Saved Media</p>
                    <p className="mt-2 text-4xl font-light text-[var(--swiss-black)] tabular-nums">
                      {storageSummary.itemCount}
                    </p>
                  </div>
                  <div className="card">
                    <p className="eyebrow">Vault Storage</p>
                    <p className="mt-2 text-4xl font-light text-[var(--swiss-black)] tabular-nums">
                      {formatBytes(storageSummary.vaultBytes)}
                    </p>
                  </div>
                  <div className="card">
                    <p className="eyebrow">Saved Links</p>
                    <p className="mt-2 text-4xl font-light text-[var(--swiss-black)] tabular-nums">
                      {savedLinks.length}
                    </p>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 3: Recent Saved Media */}
            <section className="bg-[var(--swiss-white)]">
              <div className="swiss-grid">
                <div className="col-span-12 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div>
                    <p className="eyebrow">Recent Archive</p>
                    <h2 className="mt-2 text-3xl text-[var(--swiss-black)]">
                      Offline Vault
                    </h2>
                  </div>
                  {vaultItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setView('vault')}
                      className="button button--outline self-start sm:self-auto"
                    >
                      View All ({vaultItems.length})
                    </button>
                  )}
                </div>

                {vaultLoading ? (
                  <div className="col-span-12 py-10 text-sm text-[var(--swiss-text)]">
                    Loading offline vault…
                  </div>
                ) : vaultItems.length === 0 ? (
                  <div className="col-span-12 card">
                    <p className="text-base text-[var(--swiss-black)]">
                      Nothing saved yet.
                    </p>
                    <p className="mt-2 text-sm text-[var(--swiss-text)] max-w-[48ch]">
                      Tap Choose Files above to store your first video or photo
                      for offline playback.
                    </p>
                  </div>
                ) : (
                  <div className="col-span-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                    {vaultItems.slice(0, 3).map((item, idx) => (
                      <VaultCard
                        key={item.id}
                        item={item}
                        index={idx}
                        onPlay={setPlayingItem}
                      />
                    ))}
                  </div>
                )}
              </div>
            </section>
          </>
        )}

        {view === 'vault' && (
          <section className="bg-[var(--swiss-white)]">
            <div className="swiss-grid">
              <div className="col-span-12 flex flex-col md:flex-row md:items-end justify-between gap-6">
                <div>
                  <p className="eyebrow">Local Storage</p>
                  <h1 className="mt-3 text-[clamp(2rem,4vw,3rem)] text-[var(--swiss-black)]">
                    Offline Vault
                  </h1>
                  <p className="mt-2 text-sm text-[var(--swiss-text)] tabular-nums">
                    {storageSummary.itemCount}{' '}
                    {storageSummary.itemCount === 1 ? 'item' : 'items'} ·{' '}
                    {formatBytes(storageSummary.vaultBytes)} saved on device
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                    className="button"
                  >
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    <span>{importing ? 'Saving…' : 'Add Files'}</span>
                  </button>

                  {vaultItems.length > 0 && !confirmClearAll && (
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(true)}
                      className="min-h-[44px] px-4 border border-[var(--swiss-rule)] text-xs uppercase tracking-[0.08em] text-[var(--swiss-text)] hover:border-[var(--swiss-black)] hover:text-[var(--swiss-black)] transition-colors flex items-center gap-2"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>Clear All</span>
                    </button>
                  )}

                  {confirmClearAll && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleClearVault()}
                        className="min-h-[44px] px-4 bg-[var(--swiss-black)] text-[var(--swiss-white)] text-xs uppercase tracking-[0.08em]"
                      >
                        Confirm Clear
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearAll(false)}
                        className="min-h-[44px] px-3 border border-[var(--swiss-black)] text-xs uppercase tracking-[0.08em]"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="col-span-12 card">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                  <div className="flex items-center gap-2 flex-wrap">
                    {(
                      [
                        ['all', 'All'],
                        ['video', 'Videos'],
                        ['image', 'Images'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setVaultFilter(key)}
                        className={`min-h-[40px] px-4 text-xs uppercase tracking-[0.08em] border transition-colors cursor-pointer ${
                          vaultFilter === key
                            ? 'bg-[var(--swiss-black)] text-[var(--swiss-white)] border-[var(--swiss-black)]'
                            : 'bg-transparent text-[var(--swiss-black)] border-[var(--swiss-rule)] hover:border-[var(--swiss-black)]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full md:w-72">
                    <Search
                      className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--swiss-text)] pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={vaultSearch}
                      onChange={(e) => setVaultSearch(e.target.value)}
                      placeholder="Filter by title or creator"
                      aria-label="Filter saved media"
                      className="swiss-input pl-10 min-h-[44px] text-sm"
                    />
                  </div>
                </div>

                {storageSummary.quotaBytes > 0 && (
                  <div className="mt-5 pt-4 border-t border-[var(--swiss-rule)]">
                    <div className="flex items-center justify-between gap-4 text-xs text-[var(--swiss-text)] tabular-nums">
                      <span className="flex items-center gap-2">
                        <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Device storage used</span>
                      </span>
                      <span>
                        {formatBytes(storageSummary.usedBytes)} of{' '}
                        {formatBytes(storageSummary.quotaBytes)} ({storagePercent}
                        %)
                      </span>
                    </div>
                    <div className="mt-2 h-1 w-full bg-[var(--swiss-rule)]">
                      <div
                        className="h-full bg-[var(--swiss-black)]"
                        style={{width: `${storagePercent}%`}}
                      />
                    </div>
                  </div>
                )}
              </div>

              {filteredVault.length === 0 ? (
                <div className="col-span-12 py-12 text-center border-t border-[var(--swiss-rule)]">
                  <p className="text-base text-[var(--swiss-black)]">
                    {vaultItems.length === 0
                      ? 'No saved videos or photos yet.'
                      : 'No saved items match your filter.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      if (vaultItems.length === 0)
                        fileInputRef.current?.click();
                      else {
                        setVaultFilter('all');
                        setVaultSearch('');
                      }
                    }}
                    className="button button--outline mt-5"
                  >
                    {vaultItems.length === 0 ? 'Add First File' : 'Reset Filters'}
                  </button>
                </div>
              ) : (
                <div className="col-span-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                  {filteredVault.map((item, idx) => (
                    <VaultCard
                      key={item.id}
                      item={item}
                      index={idx}
                      onPlay={setPlayingItem}
                    />
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {view === 'install' && (
          <>
            <section className="bg-[var(--swiss-white)]">
              <div className="swiss-grid items-start">
                <div className="col-span-12 lg:col-span-5">
                  <p className="eyebrow">Progressive Web App</p>
                  <h1 className="mt-4 text-[clamp(2rem,4vw,3.25rem)] text-[var(--swiss-black)]">
                    Install InstaSaver on your phone.
                  </h1>
                  <p className="mt-4 text-[15px] text-[var(--swiss-text)] max-w-[40ch]">
                    Works completely offline with zero servers or APIs. Add it
                    to your home screen for instant vault playback and quick
                    link bookmarking.
                  </p>
                  <div className="mt-6">
                    {isInstalled ? (
                      <p className="inline-flex items-center gap-2 text-xs uppercase tracking-[0.1em] font-medium text-[var(--swiss-black)] border-b-2 border-[var(--swiss-tan)] pb-1">
                        <Check className="h-4 w-4" aria-hidden="true" />
                        <span>Already Installed on This Device</span>
                      </p>
                    ) : (
                      <PWAInstallButton label="Install InstaSaver" />
                    )}
                  </div>
                </div>

                <div className="col-span-12 lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-8">
                  <div className="card">
                    <p className="eyebrow">01 · iPhone & iPad</p>
                    <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                      Safari
                    </h2>
                    <ol className="mt-4 space-y-2.5 text-sm text-[var(--swiss-text)]">
                      <li>1. Open this page in Safari.</li>
                      <li>2. Tap the Share button in the toolbar.</li>
                      <li>3. Select Add to Home Screen.</li>
                      <li>4. Tap Add to launch offline anytime.</li>
                    </ol>
                  </div>

                  <div className="card">
                    <p className="eyebrow">02 · Android</p>
                    <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                      Chrome
                    </h2>
                    <ol className="mt-4 space-y-2.5 text-sm text-[var(--swiss-text)]">
                      <li>1. Tap Install above or open the Chrome menu.</li>
                      <li>2. Choose Install app or Add to Home screen.</li>
                      <li>
                        3. Share any link from Instagram to save it directly in
                        your bookmarks.
                      </li>
                    </ol>
                  </div>
                </div>
              </div>
            </section>

            <section className="band">
              <div className="swiss-grid">
                <div className="col-span-12 md:col-span-4 card">
                  <p className="eyebrow">01 · Original Quality</p>
                  <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                    Zero compression
                  </h2>
                  <p className="mt-2 text-sm text-[var(--swiss-text)]">
                    Files are stored bit-for-bit inside your browser IndexedDB
                    storage with full original resolution and crisp poster
                    thumbnails.
                  </p>
                </div>

                <div className="col-span-12 md:col-span-4 card">
                  <p className="eyebrow">02 · No API Required</p>
                  <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                    Always reliable
                  </h2>
                  <p className="mt-2 text-sm text-[var(--swiss-text)]">
                    No external servers, rate limits, or expired tokens. Saving,
                    playback, editing, and exporting all run locally on your
                    device.
                  </p>
                </div>

                <div className="col-span-12 md:col-span-4 card">
                  <p className="eyebrow">03 · Private</p>
                  <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                    Stays on your phone
                  </h2>
                  <p className="mt-2 text-sm text-[var(--swiss-text)]">
                    Your videos, photos, and bookmarked links never leave your
                    device. No account or cloud upload is ever needed.
                  </p>
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      <footer className="hidden md:block border-t border-[var(--swiss-rule)] bg-[var(--swiss-white)]">
        <div className="max-w-[72rem] mx-auto px-8 py-6 flex items-center justify-between gap-4 text-xs text-[var(--swiss-text)]">
          <span className="font-medium text-[var(--swiss-black)]">
            InstaSaver
          </span>
          <span>100% local & offline · Zero external APIs</span>
        </div>
      </footer>

      {/* Fixed Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[var(--swiss-white)] border-t border-[var(--swiss-rule)] pb-safe"
      >
        <div className="grid grid-cols-3 h-14">
          {(
            [
              {key: 'save', label: 'Save', Icon: Upload},
              {
                key: 'vault',
                label:
                  vaultItems.length > 0
                    ? `Vault (${vaultItems.length})`
                    : 'Vault',
                Icon: Archive,
              },
              {key: 'install', label: 'Install', Icon: Smartphone},
            ] as const
          ).map(({key, label, Icon}) => {
            const active = view === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setView(key);
                  window.scrollTo({top: 0, behavior: 'smooth'});
                }}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] border-t-2 transition-colors ${
                  active
                    ? 'border-[var(--swiss-black)] text-[var(--swiss-black)]'
                    : 'border-transparent text-[var(--swiss-text)]'
                }`}
              >
                <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                <span className="text-[10px] uppercase tracking-[0.08em] font-medium whitespace-nowrap">
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      <VideoPlayerModal
        item={playingItem}
        onClose={() => setPlayingItem(null)}
        onDelete={handleDeleteItem}
        onUpdated={handleUpdatedItem}
      />
    </div>
  );
}

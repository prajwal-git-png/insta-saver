import {
  Archive,
  Check,
  ClipboardPaste,
  Download,
  HardDrive,
  Link2,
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
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {usePWAInstall} from './hooks/usePWAInstall';
import {
  buildSafeFilename,
  clearVault,
  deleteVaultItem,
  extractLocalFileDetails,
  formatBytes,
  formatDuration,
  getStorageSummary,
  listVaultItems,
  saveToVault,
  triggerBlobDownload,
} from './lib/vaultDb';
import type {
  AppView,
  DownloadProgress,
  MediaVariant,
  ResolvedMediaItem,
  StorageSummary,
  VaultItemMeta,
} from './types/media';

function extractInstagramLinkFromText(text: string): string | null {
  const match = text.match(
    /https?:\/\/(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/[^\s"'<>]+/i,
  );
  return match ? match[0] : null;
}

function buildProxyVideoUrl(
  remoteUrl: string,
  filename?: string,
  download?: boolean,
): string {
  const params = new URLSearchParams({url: remoteUrl});
  if (filename) params.set('filename', filename);
  if (download) params.set('download', '1');
  return `/api/download?${params.toString()}`;
}

function buildProxyThumbUrl(remoteUrl: string): string {
  const params = new URLSearchParams({url: remoteUrl});
  return `/api/thumbnail?${params.toString()}`;
}

export default function App() {
  const isOnline = useOnlineStatus();
  const {isInstalled} = usePWAInstall();

  const [view, setView] = useState<AppView>('save');
  const [urlInput, setUrlInput] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolvedMediaItem | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [previewFailed, setPreviewFailed] = useState(false);

  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [activeAction, setActiveAction] = useState<'device' | 'vault' | null>(
    null,
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);

  const [vaultItems, setVaultItems] = useState<VaultItemMeta[]>([]);
  const [vaultLoading, setVaultLoading] = useState(true);
  const [storageSummary, setStorageSummary] = useState<StorageSummary>({
    usedBytes: 0,
    quotaBytes: 0,
    vaultBytes: 0,
    itemCount: 0,
  });
  const [vaultFilter, setVaultFilter] = useState<'all' | 'video' | 'image'>(
    'all',
  );
  const [vaultSearch, setVaultSearch] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [playingItem, setPlayingItem] = useState<VaultItemMeta | null>(null);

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

  // Cancel any in-flight stream on unmount
  useEffect(() => {
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  const selectedVariant: MediaVariant | null = useMemo(() => {
    if (!resolved || resolved.variants.length === 0) return null;
    return (
      resolved.variants.find((v) => v.id === selectedVariantId) ||
      resolved.variants[0]
    );
  }, [resolved, selectedVariantId]);

  const handleResolve = useCallback(
    async (explicitUrl?: string) => {
      const raw = (explicitUrl ?? urlInput).trim();
      setStatusNotice(null);
      setResolveError(null);
      setPreviewFailed(false);

      if (!raw) {
        setResolveError('Paste an Instagram reel or post link to continue.');
        return;
      }

      if (!isOnline) {
        setResolveError(
          'You are currently offline. Open the Vault to play saved videos, or reconnect to fetch new links.',
        );
        return;
      }

      const extracted = extractInstagramLinkFromText(raw) || raw;
      setUrlInput(extracted);
      setResolving(true);
      setResolved(null);

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 25_000);

      try {
        const response = await fetch('/api/resolve', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({url: extracted}),
          signal: controller.signal,
        });

        const contentType = (
          response.headers.get('content-type') || ''
        ).toLowerCase();
        if (!contentType.includes('application/json')) {
          setResolveError(
            `The media service returned an unexpected response (HTTP ${response.status}). Please redeploy or refresh and try again.`,
          );
          return;
        }

        const data = (await response.json()) as {
          media?: ResolvedMediaItem;
          error?: string;
        };

        if (!response.ok || !data.media) {
          setResolveError(
            data.error ||
              'Could not load media from this link. Check that the post is public and try again.',
          );
          return;
        }

        setResolved(data.media);
        setSelectedVariantId(data.media.variants[0]?.id || '');
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          setResolveError(
            'The request timed out while fetching the link. Please try again.',
          );
        } else {
          setResolveError(
            'Could not connect to the media service. Check your connection and try again.',
          );
        }
      } finally {
        window.clearTimeout(timeoutId);
        setResolving(false);
      }
    },
    [urlInput, isOnline],
  );

  // Handle Android PWA Share Target launch query parameters
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedUrl =
      params.get('url') || params.get('text') || params.get('title') || '';
    if (!sharedUrl) return;
    const found = extractInstagramLinkFromText(sharedUrl);
    if (found) {
      window.history.replaceState({}, '', window.location.pathname);
      setUrlInput(found);
      setView('save');
      if (navigator.onLine) {
        void handleResolve(found);
      }
    }
  }, [handleResolve]);

  const handlePaste = async () => {
    setResolveError(null);
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        setResolveError('Clipboard is empty. Copy an Instagram link first.');
        return;
      }
      const found = extractInstagramLinkFromText(clip) || clip.trim();
      setUrlInput(found);
    } catch {
      setResolveError(
        'Clipboard access was blocked. Long-press inside the field to paste.',
      );
    }
  };

  const handleCancelDownload = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setProgress(null);
    setActiveAction(null);
    setStatusNotice('Download cancelled.');
  };

  const streamVariantToBlob = async (
    variant: MediaVariant,
    filename: string,
    signal: AbortSignal,
  ): Promise<Blob> => {
    setProgress({
      loadedBytes: 0,
      totalBytes: 0,
      percent: null,
      speedBps: 0,
      phase: 'connecting',
    });

    const proxyUrl = buildProxyVideoUrl(variant.url, filename, false);
    const response = await fetch(proxyUrl, {signal});

    if (!response.ok) {
      let errMsg = 'Media download failed. Please resolve the link again.';
      try {
        const body = (await response.json()) as {error?: string};
        if (body?.error) errMsg = body.error;
      } catch {
        // Keep default message
      }
      throw new Error(errMsg);
    }

    const totalBytes = Number(response.headers.get('content-length') || 0);
    const contentType =
      response.headers.get('content-type') || variant.mimeType || 'video/mp4';

    if (!response.body) {
      const fallbackBlob = await response.blob();
      setProgress({
        loadedBytes: fallbackBlob.size,
        totalBytes: fallbackBlob.size,
        percent: 100,
        speedBps: 0,
        phase: 'saving',
      });
      return fallbackBlob;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loadedBytes = 0;
    const startedAt = performance.now();
    let lastUiUpdate = 0;

    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loadedBytes += value.byteLength;
        const now = performance.now();
        if (now - lastUiUpdate > 80) {
          lastUiUpdate = now;
          const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
          setProgress({
            loadedBytes,
            totalBytes,
            percent:
              totalBytes > 0
                ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100))
                : null,
            speedBps: loadedBytes / elapsedSec,
            phase: 'downloading',
          });
        }
      }
    }

    setProgress({
      loadedBytes,
      totalBytes: totalBytes || loadedBytes,
      percent: 100,
      speedBps: 0,
      phase: 'saving',
    });

    const parts: BlobPart[] = chunks.map(
      (c) =>
        c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength) as ArrayBuffer,
    );
    return new Blob(parts, {type: contentType});
  };

  const handleSave = async (target: 'device' | 'vault') => {
    if (!resolved || !selectedVariant) return;
    if (abortRef.current) abortRef.current.abort();

    const controller = new AbortController();
    abortRef.current = controller;
    setActiveAction(target);
    setResolveError(null);
    setStatusNotice(null);

    const filename = buildSafeFilename(
      resolved.title,
      resolved.author,
      selectedVariant.mimeType,
    );

    try {
      const mediaBlob = await streamVariantToBlob(
        selectedVariant,
        filename,
        controller.signal,
      );

      if (target === 'device') {
        triggerBlobDownload(mediaBlob, filename);
        setStatusNotice(
          `Saved ${filename} (${formatBytes(mediaBlob.size)}) to your device downloads.`,
        );
      } else {
        let thumbBlob: Blob | undefined;
        if (resolved.thumbnailUrl) {
          try {
            const thumbRes = await fetch(
              buildProxyThumbUrl(resolved.thumbnailUrl),
              {signal: controller.signal},
            );
            if (thumbRes.ok) {
              thumbBlob = await thumbRes.blob();
            }
          } catch {
            // Thumbnail is optional for offline saving
          }
        }

        const recordId = `ig-${resolved.shortcode}-${selectedVariant.id}-${Date.now()}`;
        await saveToVault({
          id: recordId,
          title: resolved.title,
          author: resolved.author,
          caption: resolved.caption,
          type: resolved.type,
          qualityLabel: selectedVariant.label,
          width: selectedVariant.width || resolved.width,
          height: selectedVariant.height || resolved.height,
          durationSec: resolved.durationSec,
          mimeType: mediaBlob.type || selectedVariant.mimeType,
          sizeBytes: mediaBlob.size,
          sourceUrl: resolved.sourceUrl,
          sourceKind: 'instagram',
          savedAt: Date.now(),
          hasThumbnail: Boolean(thumbBlob),
          mediaBlob,
          thumbnailBlob: thumbBlob,
        });
        await refreshVault();
        setStatusNotice(
          `Saved offline to Vault (${formatBytes(mediaBlob.size)}). Available without internet.`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      setResolveError(
        err instanceof Error
          ? err.message
          : 'Could not save this video. Please try again.',
      );
    } finally {
      abortRef.current = null;
      setProgress(null);
      setActiveAction(null);
    }
  };

  const handleImportFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setImporting(true);
    setStatusNotice(null);
    setResolveError(null);

    let savedCount = 0;
    try {
      for (const file of Array.from(files)) {
        if (!file.type.startsWith('video/') && !file.type.startsWith('image/')) {
          continue;
        }
        const details = await extractLocalFileDetails(file);
        const isVideo = file.type.startsWith('video/');
        const label =
          details.height >= 1080 || details.width >= 1920
            ? '1080p Local'
            : details.height >= 720 || details.width >= 1280
              ? '720p Local'
              : 'Original File';

        await saveToVault({
          id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          title: file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '),
          author: 'device',
          caption: '',
          type: isVideo ? 'video' : 'image',
          qualityLabel: label,
          width: details.width,
          height: details.height,
          durationSec: details.durationSec,
          mimeType: file.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
          sizeBytes: file.size,
          sourceUrl: '',
          sourceKind: 'local',
          savedAt: Date.now(),
          hasThumbnail: Boolean(details.thumbnailBlob),
          mediaBlob: file,
          thumbnailBlob: details.thumbnailBlob,
        });
        savedCount += 1;
      }
      await refreshVault();
      if (savedCount > 0) {
        setStatusNotice(
          `Imported ${savedCount} ${savedCount === 1 ? 'file' : 'files'} into your offline vault.`,
        );
      }
    } catch (err) {
      setResolveError(
        err instanceof Error
          ? err.message
          : 'Could not import the selected file.',
      );
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteItem = async (id: string) => {
    await deleteVaultItem(id);
    await refreshVault();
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
        item.caption.toLowerCase().includes(q)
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
                ['guide', 'Install'],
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
            {/* Section 1: Hero & Video Link Saver */}
            <section className="bg-[var(--swiss-white)]">
              <div className="swiss-grid items-start">
                <div className="col-span-12 lg:col-span-5 lg:pr-4">
                  <p className="eyebrow">Local Video Archive</p>
                  <h1 className="mt-4 text-[clamp(2.25rem,4.5vw,3.5rem)] text-[var(--swiss-black)]">
                    Save Instagram videos locally.
                  </h1>
                  <p className="mt-5 text-[15px] text-[var(--swiss-text)] max-w-[38ch]">
                    Paste any public reel, video, or post URL to download the
                    highest available MP4 directly to your device or store it
                    for offline playback.
                  </p>
                </div>

                <div className="col-span-12 lg:col-span-7">
                  <div className="card">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleResolve();
                      }}
                      noValidate
                    >
                      <label
                        htmlFor="insta-url-input"
                        className="eyebrow block mb-3"
                      >
                        Instagram URL
                      </label>

                      <div className="flex flex-col sm:flex-row gap-3">
                        <div className="relative flex-1">
                          <input
                            id="insta-url-input"
                            type="url"
                            inputMode="url"
                            autoComplete="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            value={urlInput}
                            onChange={(e) => setUrlInput(e.target.value)}
                            placeholder="https://www.instagram.com/reel/..."
                            className="swiss-input pr-11"
                          />
                          {urlInput && (
                            <button
                              type="button"
                              onClick={() => {
                                setUrlInput('');
                                setResolveError(null);
                                setResolved(null);
                                setStatusNotice(null);
                              }}
                              aria-label="Clear URL field"
                              className="absolute right-0 top-0 h-12 w-11 flex items-center justify-center text-[var(--swiss-text)] hover:text-[var(--swiss-black)]"
                            >
                              <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => void handlePaste()}
                          className="button button--outline sm:w-auto"
                        >
                          <ClipboardPaste
                            className="h-4 w-4"
                            aria-hidden="true"
                          />
                          <span>Paste</span>
                        </button>
                      </div>

                      <div className="mt-4 flex flex-col sm:flex-row gap-3">
                        <button
                          type="submit"
                          disabled={resolving || !isOnline}
                          className="button w-full sm:w-auto sm:min-w-[200px]"
                        >
                          <Link2 className="h-4 w-4" aria-hidden="true" />
                          <span>
                            {resolving ? 'Fetching…' : 'Fetch Media'}
                          </span>
                        </button>
                      </div>
                    </form>

                    {resolveError && (
                      <div
                        role="alert"
                        className="mt-5 pt-4 border-t border-[var(--swiss-black)] text-sm text-[var(--swiss-black)]"
                      >
                        <span className="font-medium uppercase tracking-[0.08em] text-xs mr-2">
                          Notice
                        </span>
                        <span className="text-[var(--swiss-text)]">
                          {resolveError}
                        </span>
                      </div>
                    )}

                    {statusNotice && !resolveError && (
                      <div
                        role="status"
                        className="mt-5 pt-4 border-t border-[var(--swiss-tan)] text-sm text-[var(--swiss-black)] flex items-start gap-2.5"
                      >
                        <Check
                          className="h-4 w-4 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <span>{statusNotice}</span>
                      </div>
                    )}

                    {/* Active Download Progress */}
                    {progress && (
                      <div className="mt-6 pt-5 border-t border-[var(--swiss-rule)]">
                        <div className="flex items-baseline justify-between gap-4 text-xs tabular-nums">
                          <span className="uppercase tracking-[0.08em] font-medium text-[var(--swiss-black)]">
                            {progress.phase === 'connecting'
                              ? 'Connecting to stream'
                              : progress.phase === 'saving'
                                ? 'Writing file'
                                : activeAction === 'vault'
                                  ? 'Saving offline'
                                  : 'Downloading MP4'}
                          </span>
                          <span className="text-[var(--swiss-text)]">
                            {progress.percent !== null
                              ? `${progress.percent}%`
                              : formatBytes(progress.loadedBytes)}
                            {progress.totalBytes > 0 &&
                              ` · ${formatBytes(progress.loadedBytes)} / ${formatBytes(progress.totalBytes)}`}
                            {progress.speedBps > 0 &&
                              ` · ${formatBytes(progress.speedBps)}/s`}
                          </span>
                        </div>
                        <div className="mt-2.5 h-1 w-full bg-[var(--swiss-rule)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--swiss-black)] transition-all duration-150"
                            style={{
                              width:
                                progress.percent !== null
                                  ? `${progress.percent}%`
                                  : '35%',
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleCancelDownload}
                          className="mt-3 text-xs uppercase tracking-[0.08em] text-[var(--swiss-black)] underline underline-offset-4 hover:text-[var(--swiss-text)] min-h-[36px]"
                        >
                          Cancel Transfer
                        </button>
                      </div>
                    )}

                    {/* Resolved Media Preview & High-Quality Output Controls */}
                    {resolved && selectedVariant && (
                      <div className="mt-8 pt-6 border-t-2 border-[var(--swiss-black)]">
                        <div className="flex flex-col sm:flex-row gap-6">
                          <div className="w-full sm:w-48 shrink-0 bg-[var(--swiss-black)] aspect-[4/5] overflow-hidden border border-[var(--swiss-rule)]">
                            {resolved.type === 'video' && !previewFailed ? (
                              <video
                                key={selectedVariant.url}
                                src={buildProxyVideoUrl(selectedVariant.url)}
                                poster={
                                  resolved.thumbnailUrl
                                    ? buildProxyThumbUrl(resolved.thumbnailUrl)
                                    : undefined
                                }
                                controls
                                playsInline
                                preload="metadata"
                                onError={() => setPreviewFailed(true)}
                                className="w-full h-full object-contain bg-black"
                              />
                            ) : resolved.thumbnailUrl ? (
                              <img
                                src={buildProxyThumbUrl(resolved.thumbnailUrl)}
                                alt={resolved.title}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-[var(--swiss-white)] text-xs uppercase tracking-[0.1em]">
                                Ready
                              </div>
                            )}
                          </div>

                          <div className="flex-1 min-w-0 flex flex-col justify-between">
                            <div>
                              <p className="eyebrow">
                                {resolved.type === 'video' ? 'Video' : 'Image'}{' '}
                                · @{resolved.author}
                              </p>
                              <h2 className="mt-2 text-2xl text-[var(--swiss-black)] leading-tight line-clamp-2">
                                {resolved.title}
                              </h2>
                              <p className="mt-2 text-xs text-[var(--swiss-text)] tabular-nums">
                                <span>{selectedVariant.label}</span>
                                {(selectedVariant.width > 0 ||
                                  resolved.width > 0) && (
                                  <>
                                    <span aria-hidden="true"> · </span>
                                    <span>
                                      {selectedVariant.width || resolved.width}×
                                      {selectedVariant.height ||
                                        resolved.height}
                                    </span>
                                  </>
                                )}
                                {resolved.durationSec !== null && (
                                  <>
                                    <span aria-hidden="true"> · </span>
                                    <span>
                                      {formatDuration(resolved.durationSec)}
                                    </span>
                                  </>
                                )}
                              </p>

                              {resolved.variants.length > 1 && (
                                <div className="mt-5">
                                  <p className="eyebrow mb-2">Output Quality</p>
                                  <div className="flex flex-wrap gap-2">
                                    {resolved.variants.map((variant) => {
                                      const active =
                                        variant.id === selectedVariant.id;
                                      return (
                                        <button
                                          key={variant.id}
                                          type="button"
                                          onClick={() => {
                                            setSelectedVariantId(variant.id);
                                            setPreviewFailed(false);
                                          }}
                                          className={`min-h-[40px] px-3.5 text-xs uppercase tracking-[0.06em] border transition-colors cursor-pointer ${
                                            active
                                              ? 'bg-[var(--swiss-black)] text-[var(--swiss-white)] border-[var(--swiss-black)]'
                                              : 'bg-transparent text-[var(--swiss-black)] border-[var(--swiss-rule)] hover:border-[var(--swiss-black)]'
                                          }`}
                                        >
                                          {variant.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>

                            <div className="mt-6 flex flex-col sm:flex-row gap-3">
                              <button
                                type="button"
                                disabled={Boolean(activeAction)}
                                onClick={() => void handleSave('device')}
                                className="button flex-1"
                              >
                                <Download
                                  className="h-4 w-4"
                                  aria-hidden="true"
                                />
                                <span>
                                  {activeAction === 'device'
                                    ? 'Downloading…'
                                    : 'Save to Device'}
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(activeAction)}
                                onClick={() => void handleSave('vault')}
                                className="button button--outline flex-1"
                              >
                                <Archive
                                  className="h-4 w-4"
                                  aria-hidden="true"
                                />
                                <span>
                                  {activeAction === 'vault'
                                    ? 'Saving…'
                                    : 'Save Offline'}
                                </span>
                              </button>
                            </div>
                            <a
                              href={buildProxyVideoUrl(
                                selectedVariant.url,
                                buildSafeFilename(
                                  resolved.title,
                                  resolved.author,
                                  selectedVariant.mimeType,
                                ),
                                true,
                              )}
                              download={buildSafeFilename(
                                resolved.title,
                                resolved.author,
                                selectedVariant.mimeType,
                              )}
                              className="mt-3 inline-block text-xs uppercase tracking-[0.08em] text-[var(--swiss-text)] underline underline-offset-4 hover:text-[var(--swiss-black)]"
                            >
                              Use direct browser download
                            </a>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Section 2: Paper Band — Local File Import & Storage Metrics */}
            <section className="band">
              <div className="swiss-grid items-start">
                <div className="col-span-12 lg:col-span-6">
                  <div className="card">
                    <p className="eyebrow">Offline Import</p>
                    <h2 className="mt-3 text-2xl sm:text-3xl text-[var(--swiss-black)]">
                      Store videos directly from your phone.
                    </h2>
                    <p className="mt-3 text-sm text-[var(--swiss-text)] max-w-[46ch]">
                      If a post is private or already downloaded, import the MP4
                      or photo directly into your local vault. Files never leave
                      your device and play offline anytime.
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="video/*,image/*"
                      multiple
                      onChange={(e) => void handleImportFiles(e)}
                      className="sr-only"
                    />
                    <div className="mt-6 flex flex-wrap gap-3">
                      <button
                        type="button"
                        disabled={importing}
                        onClick={() => fileInputRef.current?.click()}
                        className="button button--outline"
                      >
                        <Upload className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {importing ? 'Importing…' : 'Import Local Media'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="col-span-12 lg:col-span-6 grid grid-cols-1 sm:grid-cols-3 gap-6">
                  <div className="card">
                    <p className="eyebrow">Saved</p>
                    <p className="mt-3 text-4xl font-light text-[var(--swiss-black)] tabular-nums">
                      {storageSummary.itemCount}
                    </p>
                    <p className="mt-2 text-xs text-[var(--swiss-text)]">
                      Local videos and images ready offline
                    </p>
                  </div>

                  <div className="card">
                    <p className="eyebrow">Vault Size</p>
                    <p className="mt-3 text-4xl font-light text-[var(--swiss-black)] tabular-nums">
                      {formatBytes(storageSummary.vaultBytes)}
                    </p>
                    <p className="mt-2 text-xs text-[var(--swiss-text)]">
                      Stored inside browser IndexedDB
                    </p>
                  </div>

                  <div className="card">
                    <p className="eyebrow">Network</p>
                    <p className="mt-3 text-2xl sm:text-3xl font-light text-[var(--swiss-black)]">
                      {isOnline ? 'Online' : 'Offline'}
                    </p>
                    <p className="mt-2 text-xs text-[var(--swiss-text)]">
                      {isInstalled
                        ? 'Running as installed app'
                        : 'Installable for home screen'}
                    </p>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 3: Recent Saved Vault Preview */}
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
                      Your offline vault is empty.
                    </p>
                    <p className="mt-2 text-sm text-[var(--swiss-text)] max-w-[52ch]">
                      Fetch a public Instagram video and select Save Offline, or
                      import a file from your device above to watch without an
                      internet connection.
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
                    {formatBytes(storageSummary.vaultBytes)} saved locally
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*,image/*"
                    multiple
                    onChange={(e) => void handleImportFiles(e)}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                    className="button button--outline"
                  >
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    <span>{importing ? 'Importing…' : 'Import File'}</span>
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

              {/* Storage Quota Bar & Filters */}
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
                      placeholder="Filter by title or author"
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
                      ? 'No saved videos yet.'
                      : 'No saved items match your filter.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      if (vaultItems.length === 0) setView('save');
                      else {
                        setVaultFilter('all');
                        setVaultSearch('');
                      }
                    }}
                    className="button button--outline mt-5"
                  >
                    {vaultItems.length === 0
                      ? 'Save First Video'
                      : 'Reset Filters'}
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

        {view === 'guide' && (
          <>
            <section className="bg-[var(--swiss-white)]">
              <div className="swiss-grid items-start">
                <div className="col-span-12 lg:col-span-5">
                  <p className="eyebrow">Progressive Web App</p>
                  <h1 className="mt-4 text-[clamp(2rem,4vw,3.25rem)] text-[var(--swiss-black)]">
                    Install InstaSaver on your phone.
                  </h1>
                  <p className="mt-4 text-[15px] text-[var(--swiss-text)] max-w-[40ch]">
                    Add InstaSaver to your home screen for full-screen mobile
                    access, instant offline vault playback, and direct link
                    sharing from Android.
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
                      <li>2. Tap the Share button in the bottom toolbar.</li>
                      <li>3. Scroll down and select Add to Home Screen.</li>
                      <li>4. Confirm with Add for offline launch.</li>
                    </ol>
                  </div>

                  <div className="card">
                    <p className="eyebrow">02 · Android</p>
                    <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                      Chrome
                    </h2>
                    <ol className="mt-4 space-y-2.5 text-sm text-[var(--swiss-text)]">
                      <li>1. Tap Install above, or open the browser menu.</li>
                      <li>2. Choose Install app or Add to Home screen.</li>
                      <li>
                        3. Share any public reel directly to InstaSaver from the
                        Android share sheet.
                      </li>
                    </ol>
                  </div>
                </div>
              </div>
            </section>

            <section className="band">
              <div className="swiss-grid">
                <div className="col-span-12 md:col-span-4 card">
                  <p className="eyebrow">01 · Streaming</p>
                  <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                    Direct MP4 output
                  </h2>
                  <p className="mt-2 text-sm text-[var(--swiss-text)]">
                    Videos stream straight through without heavy buffering,
                    keeping mobile memory usage low and preventing crashes on
                    large HD clips.
                  </p>
                </div>

                <div className="col-span-12 md:col-span-4 card">
                  <p className="eyebrow">02 · Offline Vault</p>
                  <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                    Stored on your device
                  </h2>
                  <p className="mt-2 text-sm text-[var(--swiss-text)]">
                    Saved clips stay inside your browser IndexedDB storage with
                    thumbnails and metadata so they play cleanly without a
                    connection.
                  </p>
                </div>

                <div className="col-span-12 md:col-span-4 card">
                  <p className="eyebrow">03 · Privacy</p>
                  <h2 className="mt-3 text-xl text-[var(--swiss-black)]">
                    No account needed
                  </h2>
                  <p className="mt-2 text-sm text-[var(--swiss-text)]">
                    All links are verified against Instagram media hosts before
                    streaming. No logins, tracking, or cloud uploads are
                    required.
                  </p>
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      {/* Quiet Swiss Footer */}
      <footer className="hidden md:block border-t border-[var(--swiss-rule)] bg-[var(--swiss-white)]">
        <div className="max-w-[72rem] mx-auto px-8 py-6 flex items-center justify-between gap-4 text-xs text-[var(--swiss-text)]">
          <span className="font-medium text-[var(--swiss-black)]">
            InstaSaver
          </span>
          <span>Save only content you own or have permission to archive.</span>
        </div>
      </footer>

      {/* Fixed Mobile Bottom Tab Bar (56px + safe area, <= 15% aggregate sticky height) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[var(--swiss-white)] border-t border-[var(--swiss-rule)] pb-safe"
      >
        <div className="grid grid-cols-3 h-14">
          {(
            [
              {key: 'save', label: 'Save', Icon: Download},
              {
                key: 'vault',
                label:
                  vaultItems.length > 0 ? `Vault (${vaultItems.length})` : 'Vault',
                Icon: Archive,
              },
              {key: 'guide', label: 'Install', Icon: Smartphone},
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

      {/* On-demand Offline Video Player Modal */}
      <VideoPlayerModal
        item={playingItem}
        onClose={() => setPlayingItem(null)}
        onDelete={handleDeleteItem}
      />
    </div>
  );
}

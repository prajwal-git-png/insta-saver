import type {
  SavedLink,
  StorageSummary,
  VaultItemMeta,
  VaultRecord,
} from '../types/media';

const DB_NAME = 'instasaver_vault';
const DB_VERSION = 1;
const STORE_META = 'items_meta';
const STORE_BLOBS = 'items_blobs';
const LINKS_STORAGE_KEY = 'instasaver_links_v1';

interface BlobEntry {
  id: string;
  mediaBlob: Blob;
  thumbnailBlob?: Blob;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openVaultDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Offline storage is not supported in this browser.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        const metaStore = db.createObjectStore(STORE_META, {keyPath: 'id'});
        metaStore.createIndex('savedAt', 'savedAt', {unique: false});
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, {keyPath: 'id'});
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Could not open local video vault.'));
    };
  });
  return dbPromise;
}

export async function saveToVault(record: VaultRecord): Promise<void> {
  const db = await openVaultDb();
  const {mediaBlob, thumbnailBlob, ...meta} = record;
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).put(meta);
    const blobEntry: BlobEntry = {
      id: record.id,
      mediaBlob,
      ...(thumbnailBlob ? {thumbnailBlob} : {}),
    };
    tx.objectStore(STORE_BLOBS).put(blobEntry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      const err = tx.error;
      if (err && err.name === 'QuotaExceededError') {
        reject(
          new Error(
            'Device storage is full. Delete older files from the Vault and try again.',
          ),
        );
      } else {
        reject(err || new Error('Failed to save file to device storage.'));
      }
    };
    tx.onabort = () => {
      reject(
        tx.error ||
          new Error('Saving stopped because device storage could not be allocated.'),
      );
    };
  });
}

export async function updateVaultItemMeta(
  id: string,
  updates: Pick<VaultItemMeta, 'title' | 'author' | 'notes'>,
): Promise<VaultItemMeta | null> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readwrite');
    const store = tx.objectStore(STORE_META);
    const getReq = store.get(id);
    let updatedItem: VaultItemMeta | null = null;
    getReq.onsuccess = () => {
      const existing = getReq.result as VaultItemMeta | undefined;
      if (!existing) return;
      updatedItem = {
        ...existing,
        title: updates.title.trim() || existing.title,
        author: updates.author.trim().replace(/^@/, '') || 'saved',
        notes: updates.notes.trim(),
      };
      store.put(updatedItem);
    };
    tx.oncomplete = () => resolve(updatedItem);
    tx.onerror = () =>
      reject(tx.error || new Error('Could not update item details.'));
  });
}

export async function listVaultItems(): Promise<VaultItemMeta[]> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).getAll();
    req.onsuccess = () => {
      const items = (req.result as VaultItemMeta[]) || [];
      items.sort((a, b) => b.savedAt - a.savedAt);
      resolve(items);
    };
    req.onerror = () =>
      reject(req.error || new Error('Could not read saved files.'));
  });
}

export async function getVaultMediaBlob(id: string): Promise<Blob | null> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const req = tx.objectStore(STORE_BLOBS).get(id);
    req.onsuccess = () => {
      const entry = req.result as BlobEntry | undefined;
      resolve(entry?.mediaBlob || null);
    };
    req.onerror = () =>
      reject(req.error || new Error('Could not load saved media.'));
  });
}

export async function getVaultThumbnailBlob(id: string): Promise<Blob | null> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const req = tx.objectStore(STORE_BLOBS).get(id);
    req.onsuccess = () => {
      const entry = req.result as BlobEntry | undefined;
      resolve(entry?.thumbnailBlob || null);
    };
    req.onerror = () =>
      reject(req.error || new Error('Could not load thumbnail.'));
  });
}

export async function deleteVaultItem(id: string): Promise<void> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).delete(id);
    tx.objectStore(STORE_BLOBS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error || new Error('Could not delete file from vault.'));
  });
}

export async function clearVault(): Promise<void> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).clear();
    tx.objectStore(STORE_BLOBS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Could not clear vault.'));
  });
}

export async function getStorageSummary(
  items: VaultItemMeta[],
): Promise<StorageSummary> {
  const vaultBytes = items.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
  let usedBytes = vaultBytes;
  let quotaBytes = 0;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      usedBytes = est.usage ?? vaultBytes;
      quotaBytes = est.quota ?? 0;
    }
  } catch {
    // Fallback to vaultBytes only
  }
  return {
    usedBytes,
    quotaBytes,
    vaultBytes,
    itemCount: items.length,
  };
}

// --- Saved Links (localStorage, zero API) ---

export function loadSavedLinks(): SavedLink[] {
  try {
    const raw = localStorage.getItem(LINKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedLink =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as SavedLink).id === 'string' &&
          typeof (item as SavedLink).url === 'string' &&
          isSafeExternalUrl((item as SavedLink).url),
      )
      .sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export function persistSavedLinks(links: SavedLink[]): void {
  try {
    localStorage.setItem(LINKS_STORAGE_KEY, JSON.stringify(links));
  } catch {
    // Ignore storage quota issues on link bookmarks
  }
}

export function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function parseLinkInfo(rawInput: string): {
  url: string;
  label: string;
  kind: SavedLink['kind'];
} | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  const candidate = urlMatch
    ? urlMatch[0]
    : /^www\.|^instagram\.com|^instagr\.am/i.test(trimmed)
      ? `https://${trimmed}`
      : '';
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (/\.(mp4|webm|mov|m4v|jpg|jpeg|png|webp)(\?|$)/i.test(path)) {
    const name = path.split('/').pop() || 'Direct media file';
    return {url: parsed.toString(), label: name.slice(0, 48), kind: 'direct'};
  }

  if (host.includes('instagram.com') || host.includes('instagr.am')) {
    const reelMatch = path.match(/\/reels?\/([A-Za-z0-9_-]+)/i);
    if (reelMatch?.[1]) {
      return {
        url: parsed.toString(),
        label: `Reel · ${reelMatch[1]}`,
        kind: 'reel',
      };
    }
    const postMatch = path.match(/\/p\/([A-Za-z0-9_-]+)/i);
    if (postMatch?.[1]) {
      return {
        url: parsed.toString(),
        label: `Post · ${postMatch[1]}`,
        kind: 'post',
      };
    }
    const tvMatch = path.match(/\/tv\/([A-Za-z0-9_-]+)/i);
    if (tvMatch?.[1]) {
      return {
        url: parsed.toString(),
        label: `Video · ${tvMatch[1]}`,
        kind: 'tv',
      };
    }
    return {
      url: parsed.toString(),
      label: `Instagram link`,
      kind: 'link',
    };
  }

  return {
    url: parsed.toString(),
    label: `${host.replace(/^www\./, '')}${path !== '/' ? path.slice(0, 24) : ''}`,
    kind: 'link',
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function buildSafeFilename(
  title: string,
  author: string,
  mimeType: string,
): string {
  const ext = mimeType.includes('webm')
    ? 'webm'
    : mimeType.includes('quicktime')
      ? 'mov'
      : mimeType.includes('png')
        ? 'png'
        : mimeType.includes('webp')
          ? 'webp'
          : mimeType.includes('image')
            ? 'jpg'
            : 'mp4';
  const cleanPart = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28);
  const a = cleanPart(author) || 'saved';
  const t = cleanPart(title) || 'media';
  return `${a}_${t}.${ext}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function canShareFiles(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  );
}

export async function shareMediaFile(
  blob: Blob,
  filename: string,
  title: string,
): Promise<'shared' | 'cancelled' | 'unsupported'> {
  if (!canShareFiles()) return 'unsupported';
  try {
    const file = new File([blob], filename, {
      type: blob.type || 'video/mp4',
    });
    if (!navigator.canShare({files: [file]})) {
      return 'unsupported';
    }
    await navigator.share({
      title,
      files: [file],
    });
    return 'shared';
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return 'cancelled';
    }
    return 'unsupported';
  }
}

export async function extractLocalFileDetails(file: File): Promise<{
  width: number;
  height: number;
  durationSec: number | null;
  thumbnailBlob?: Blob;
}> {
  if (file.type.startsWith('image/')) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({
          width: img.naturalWidth || 0,
          height: img.naturalHeight || 0,
          durationSec: null,
          thumbnailBlob: file,
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve({width: 0, height: 0, durationSec: null});
      };
      img.src = url;
    });
  }

  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let finished = false;
    const finish = (result: {
      width: number;
      height: number;
      durationSec: number | null;
      thumbnailBlob?: Blob;
    }) => {
      if (finished) return;
      finished = true;
      clearTimeout(safetyTimer);
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const safetyTimer = setTimeout(() => {
      finish({width: 0, height: 0, durationSec: null});
    }, 5000);

    video.onloadedmetadata = () => {
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0.5 ? 0.5 : 0;
      video.currentTime = targetTime;
    };

    video.onseeked = () => {
      try {
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        const dur = Number.isFinite(video.duration)
          ? Math.round(video.duration)
          : null;
        if (w > 0 && h > 0) {
          const maxEdge = 640;
          const scale = Math.min(1, maxEdge / Math.max(w, h));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(
              (blob) => {
                finish({
                  width: w,
                  height: h,
                  durationSec: dur,
                  thumbnailBlob: blob || undefined,
                });
              },
              'image/jpeg',
              0.84,
            );
            return;
          }
        }
        finish({width: w, height: h, durationSec: dur});
      } catch {
        finish({
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
          durationSec: Number.isFinite(video.duration)
            ? Math.round(video.duration)
            : null,
        });
      }
    };

    video.onerror = () => finish({width: 0, height: 0, durationSec: null});
    video.src = url;
  });
}

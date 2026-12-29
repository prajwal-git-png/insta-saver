export interface MediaVariant {
  id: string;
  label: string;
  url: string;
  width: number;
  height: number;
  mimeType: string;
  isVideo: boolean;
}

export interface ResolvedMediaItem {
  id: string;
  shortcode: string;
  type: 'video' | 'image';
  title: string;
  author: string;
  caption: string;
  thumbnailUrl: string;
  durationSec: number | null;
  width: number;
  height: number;
  variants: MediaVariant[];
  sourceUrl: string;
  fetchedAt: number;
}

export interface VaultItemMeta {
  id: string;
  title: string;
  author: string;
  caption: string;
  type: 'video' | 'image';
  qualityLabel: string;
  width: number;
  height: number;
  durationSec: number | null;
  mimeType: string;
  sizeBytes: number;
  sourceUrl: string;
  sourceKind: 'instagram' | 'local';
  savedAt: number;
  hasThumbnail: boolean;
}

export interface VaultRecord extends VaultItemMeta {
  mediaBlob: Blob;
  thumbnailBlob?: Blob;
}

export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number | null;
  speedBps: number;
  phase: 'connecting' | 'downloading' | 'saving';
}

export type AppView = 'save' | 'vault' | 'guide';

export interface StorageSummary {
  usedBytes: number;
  quotaBytes: number;
  vaultBytes: number;
  itemCount: number;
}

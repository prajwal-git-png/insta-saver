export interface VaultItemMeta {
  id: string;
  title: string;
  author: string;
  notes: string;
  type: 'video' | 'image';
  qualityLabel: string;
  width: number;
  height: number;
  durationSec: number | null;
  mimeType: string;
  sizeBytes: number;
  sourceUrl: string;
  savedAt: number;
  hasThumbnail: boolean;
}

export interface VaultRecord extends VaultItemMeta {
  mediaBlob: Blob;
  thumbnailBlob?: Blob;
}

export interface SavedLink {
  id: string;
  url: string;
  label: string;
  kind: 'reel' | 'post' | 'tv' | 'direct' | 'link';
  savedAt: number;
}

export type AppView = 'save' | 'vault' | 'install';

export interface StorageSummary {
  usedBytes: number;
  quotaBytes: number;
  vaultBytes: number;
  itemCount: number;
}

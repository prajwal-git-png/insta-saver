import {Download, Film, Image as ImageIcon, Play} from 'lucide-react';
import {useEffect, useState} from 'react';
import {
  buildSafeFilename,
  formatBytes,
  formatDuration,
  getVaultMediaBlob,
  getVaultThumbnailBlob,
  triggerBlobDownload,
} from '../lib/vaultDb';
import type {VaultItemMeta} from '../types/media';

interface VaultCardProps {
  item: VaultItemMeta;
  index: number;
  onPlay: (item: VaultItemMeta) => void;
}

export function VaultCard({item, index, onPlay}: VaultCardProps) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!item.hasThumbnail) return;
    let cancelled = false;
    let activeUrl: string | null = null;
    getVaultThumbnailBlob(item.id)
      .then((blob) => {
        if (cancelled || !blob) return;
        activeUrl = URL.createObjectURL(blob);
        setThumbUrl(activeUrl);
      })
      .catch(() => {
        // Styled Swiss fallback remains visible
      });
    return () => {
      cancelled = true;
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [item.id, item.hasThumbnail]);

  const handleQuickExport = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setExporting(true);
    try {
      const blob = await getVaultMediaBlob(item.id);
      if (blob) {
        triggerBlobDownload(
          blob,
          buildSafeFilename(item.title, item.author, item.mimeType),
        );
      }
    } finally {
      setExporting(false);
    }
  };

  const formattedDate = new Date(item.savedAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });

  return (
    <article className="card flex flex-col justify-between h-full">
      <div>
        <button
          type="button"
          onClick={() => onPlay(item)}
          className="group relative block w-full aspect-[4/3] bg-[var(--swiss-paper)] overflow-hidden text-left border border-[var(--swiss-rule)] focus-visible:outline-2 focus-visible:outline-[var(--swiss-black)]"
          aria-label={`Play ${item.title}`}
        >
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt={item.title}
              className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-[var(--swiss-text)]">
              {item.type === 'video' ? (
                <Film className="h-7 w-7 stroke-[1.5]" aria-hidden="true" />
              ) : (
                <ImageIcon className="h-7 w-7 stroke-[1.5]" aria-hidden="true" />
              )}
              <span className="text-[11px] uppercase tracking-[0.1em]">
                {item.type === 'video' ? 'Video' : 'Image'}
              </span>
            </div>
          )}

          {item.type === 'video' && (
            <span
              className="absolute bottom-2.5 right-2.5 flex items-center justify-center h-9 w-9 bg-[var(--swiss-black)] text-[var(--swiss-white)] transition-colors duration-200 group-hover:bg-[#1F2937]"
              aria-hidden="true"
            >
              <Play className="h-3.5 w-3.5 ml-0.5 fill-current" />
            </span>
          )}
        </button>

        <div className="mt-4 flex items-baseline justify-between gap-3">
          <span className="text-[11px] uppercase tracking-[0.1em] text-[var(--swiss-text)] tabular-nums">
            {String(index + 1).padStart(2, '0')} · {item.qualityLabel}
          </span>
          <span className="text-[11px] text-[var(--swiss-text)] tabular-nums whitespace-nowrap">
            {formatBytes(item.sizeBytes)}
          </span>
        </div>

        <h3 className="mt-1.5 text-lg font-normal text-[var(--swiss-black)] leading-snug line-clamp-2">
          {item.title}
        </h3>

        <p className="mt-1.5 text-xs text-[var(--swiss-text)] tabular-nums">
          <span>@{item.author}</span>
          <span aria-hidden="true"> · </span>
          <span>{formattedDate}</span>
          {item.durationSec !== null && (
            <>
              <span aria-hidden="true"> · </span>
              <span>{formatDuration(item.durationSec)}</span>
            </>
          )}
        </p>
      </div>

      <div className="mt-5 pt-4 border-t border-[var(--swiss-rule)] flex items-center gap-3">
        <button
          type="button"
          onClick={() => onPlay(item)}
          className="button button--outline flex-1 min-h-[44px] py-2.5 px-3"
        >
          {item.type === 'video' ? 'Play Offline' : 'View'}
        </button>
        <button
          type="button"
          onClick={(e) => void handleQuickExport(e)}
          disabled={exporting}
          aria-label={`Export ${item.title} to device`}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center border border-[var(--swiss-black)] text-[var(--swiss-black)] hover:bg-[var(--swiss-black)] hover:text-[var(--swiss-white)] transition-colors disabled:opacity-50"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}

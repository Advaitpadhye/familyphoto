import { useEffect, useRef, useState } from 'react';
import { LayoutGrid, Play, Rows3 } from 'lucide-react';
import { SafeImage } from './SafeImage';
import { formatMemoryDate } from '../lib/galleryService';
import type { MediaItem } from '../types/gallery';

interface GalleryMasonryProps {
  items: MediaItem[];
  loading?: boolean;
  onSelect: (index: number) => void;
  pageSize?: number;
  showLayoutToggle?: boolean;
  showAlbumName?: boolean;
  emptyTitle?: string;
  emptySubtitle?: string;
}

export function GalleryMasonry({
  items,
  loading = false,
  onSelect,
  pageSize = 20,
  showLayoutToggle = true,
  showAlbumName = true,
  emptyTitle = 'No photos yet',
  emptySubtitle = 'Photos and videos added by the family will appear here automatically.',
}: GalleryMasonryProps) {
  const [layout, setLayout] = useState<'masonry' | 'grid'>('masonry');
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setVisibleCount(pageSize);
  }, [items.length, pageSize]);

  const hasMore = visibleCount < items.length;

  useEffect(() => {
    if (!hasMore || loading) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) => Math.min(items.length, prev + pageSize));
        }
      },
      { rootMargin: '240px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading, items.length, pageSize]);

  if (loading) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
        {Array.from({ length: 8 }).map((_, i) => (
          <div
            key={i}
            className="rounded-2xl skeleton-warm"
            style={{ height: i % 3 === 0 ? '320px' : i % 2 === 0 ? '250px' : '280px' }}
          />
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-2xl border border-[#e4ddd2] bg-[#f2ede5]/40 px-6 py-16 text-center">
        <p className="font-serif-display text-2xl text-[#26221e]">{emptyTitle}</p>
        <p className="text-sm text-[#655d54] mt-2 max-w-md mx-auto leading-relaxed">
          {emptySubtitle}
        </p>
      </div>
    );
  }

  const displayed = items.slice(0, visibleCount);

  return (
    <div className="space-y-6">
      {showLayoutToggle && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs text-[#887f74] tabular-nums">
            Showing {displayed.length} of {items.length} {items.length === 1 ? 'memory' : 'memories'}
          </p>
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#f2ede5]" role="group" aria-label="Gallery layout">
            <button
              type="button"
              onClick={() => setLayout('masonry')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                layout === 'masonry'
                  ? 'bg-white text-[#26221e] shadow-xs'
                  : 'text-[#655d54] hover:text-[#26221e]'
              }`}
            >
              <Rows3 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Masonry</span>
            </button>
            <button
              type="button"
              onClick={() => setLayout('grid')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                layout === 'grid'
                  ? 'bg-white text-[#26221e] shadow-xs'
                  : 'text-[#655d54] hover:text-[#26221e]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Grid</span>
            </button>
          </div>
        </div>
      )}

      {layout === 'masonry' ? (
        <div className="masonry-grid">
          {displayed.map((item, idx) => {
            const dateText = formatMemoryDate(item);
            const aspectRatio =
              item.width > 0 && item.height > 0
                ? `${item.width} / ${item.height}`
                : item.type === 'video'
                ? '16 / 10'
                : '4 / 3';

            return (
              <div key={item.id} className="masonry-item">
                <MediaTile
                  item={item}
                  dateText={dateText}
                  aspectRatio={aspectRatio}
                  showAlbumName={showAlbumName}
                  onClick={() => onSelect(idx)}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {displayed.map((item, idx) => (
            <MediaTile
              key={item.id}
              item={item}
              dateText={formatMemoryDate(item)}
              aspectRatio="4 / 3"
              showAlbumName={showAlbumName}
              onClick={() => onSelect(idx)}
            />
          ))}
        </div>
      )}

      {hasMore && (
        <div ref={sentinelRef} className="pt-4 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => Math.min(items.length, prev + pageSize))}
            className="px-6 py-2.5 text-sm font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors cursor-pointer"
          >
            Load More Memories
          </button>
        </div>
      )}
    </div>
  );
}

interface MediaTileProps {
  item: MediaItem;
  dateText: string;
  aspectRatio: string;
  showAlbumName: boolean;
  onClick: () => void;
}

function MediaTile({ item, dateText, aspectRatio, showAlbumName, onClick }: MediaTileProps) {
  const previewSrc = item.thumbUrl || item.url;
  const label = item.title || item.caption || item.albumTitle || 'Family memory';

  return (
    <button
      type="button"
      onClick={onClick}
      className="group relative block w-full overflow-hidden rounded-2xl bg-[#efe9df] text-left cursor-pointer focus-visible:rounded-2xl"
      style={{ aspectRatio }}
    >
      {item.type === 'video' ? (
        <>
          {item.thumbUrl ? (
            <SafeImage
              src={item.thumbUrl}
              alt={label}
              fallbackLabel={item.title || item.albumTitle}
              className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-105"
            />
          ) : (
            <video
              src={`${item.url}#t=0.5`}
              preload="metadata"
              muted
              playsInline
              className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-105"
            />
          )}
          <div className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/30 transition-colors">
            <span className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-white/90 text-[#26221e] shadow-md transition-transform duration-200 group-hover:scale-105">
              <Play className="w-5 h-5 fill-current ml-0.5" aria-hidden="true" />
            </span>
          </div>
        </>
      ) : (
        <SafeImage
          src={previewSrc}
          alt={label}
          fallbackLabel={item.title || item.albumTitle}
          className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-105"
        />
      )}

      {/* Subtle hover caption scrim */}
      <div className="absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-black/75 via-black/35 to-transparent opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200">
        {(item.title || item.caption) && (
          <p className="text-sm font-medium text-white line-clamp-2 leading-snug">
            {item.title || item.caption}
          </p>
        )}
        <p className="text-xs text-white/80 mt-1 flex items-center gap-1.5 flex-wrap tabular-nums">
          {showAlbumName && <span>{item.albumTitle}</span>}
          {showAlbumName && (dateText || item.type === 'video') && <span aria-hidden="true">·</span>}
          {dateText && <span>{dateText}</span>}
          {dateText && item.type === 'video' && <span aria-hidden="true">·</span>}
          {item.type === 'video' && <span>Video</span>}
        </p>
      </div>
    </button>
  );
}

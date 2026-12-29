import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Pause,
  Play,
  X,
} from 'lucide-react';
import {
  extractDriveFileId,
  getDriveDownloadUrl,
  isDrivePreviewUrl,
} from '../lib/driveStorage';
import { formatMemoryDate } from '../lib/galleryService';
import type { MediaItem } from '../types/gallery';

interface PhotoViewerProps {
  items: MediaItem[];
  currentIndex: number;
  autoPlaySlideshow?: boolean;
  onClose: () => void;
  onChangeIndex: (index: number) => void;
  onOpenAlbum?: (albumId: string) => void;
}

const SLIDESHOW_INTERVAL_MS = 4500;

export function PhotoViewer({
  items,
  currentIndex,
  autoPlaySlideshow = false,
  onClose,
  onChangeIndex,
  onOpenAlbum,
}: PhotoViewerProps) {
  const [slideshowPlaying, setSlideshowPlaying] = useState(autoPlaySlideshow);
  const [fullLoaded, setFullLoaded] = useState(false);
  const [fullFallback, setFullFallback] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const touchStartX = useRef<number | null>(null);
  const touchEndX = useRef<number | null>(null);

  const item = items[currentIndex];
  const hasMultiple = items.length > 1;

  const goNext = useCallback(() => {
    if (!hasMultiple) return;
    onChangeIndex((currentIndex + 1) % items.length);
  }, [currentIndex, hasMultiple, items.length, onChangeIndex]);

  const goPrev = useCallback(() => {
    if (!hasMultiple) return;
    onChangeIndex((currentIndex - 1 + items.length) % items.length);
  }, [currentIndex, hasMultiple, items.length, onChangeIndex]);

  // Reset full-res loading & fallback state when slide changes
  useEffect(() => {
    setFullLoaded(false);
    setFullFallback(false);
  }, [item?.id]);

  // Lock body scroll while viewer is open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight') {
        setSlideshowPlaying(false);
        goNext();
      } else if (e.key === 'ArrowLeft') {
        setSlideshowPlaying(false);
        goPrev();
      } else if (e.key === ' ' && hasMultiple && item?.type !== 'video') {
        e.preventDefault();
        setSlideshowPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [goNext, goPrev, hasMultiple, item?.type, onClose]);

  // Slideshow timer (pauses on video items)
  useEffect(() => {
    if (!slideshowPlaying || !hasMultiple || item?.type === 'video') return;
    const timer = window.setInterval(goNext, SLIDESHOW_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [slideshowPlaying, hasMultiple, item?.type, goNext]);

  // Preload adjacent original image for buttery transitions
  useEffect(() => {
    if (!hasMultiple) return;
    const nextItem = items[(currentIndex + 1) % items.length];
    if (nextItem && nextItem.type === 'photo' && nextItem.url) {
      const preload = new Image();
      preload.src = nextItem.url;
    }
  }, [currentIndex, hasMultiple, items]);

  if (!item) return null;

  const dateText = formatMemoryDate(item);

  const handleTouchStart = (e: React.TouchEvent) => {
    if ((e.target as HTMLElement)?.tagName === 'VIDEO') {
      touchStartX.current = null;
      return;
    }
    touchStartX.current = e.touches[0]?.clientX ?? null;
    touchEndX.current = null;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    touchEndX.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = () => {
    if (touchStartX.current === null || touchEndX.current === null) return;
    const delta = touchStartX.current - touchEndX.current;
    if (Math.abs(delta) > 50) {
      setSlideshowPlaying(false);
      if (delta > 0) goNext();
      else goPrev();
    }
    touchStartX.current = null;
    touchEndX.current = null;
  };

  const getFileExtension = (contentType: string, fallbackType: 'photo' | 'video'): string => {
    const map: Record<string, string> = {
      'video/mp4': 'mp4',
      'video/quicktime': 'mov',
      'video/webm': 'webm',
      'video/x-m4v': 'm4v',
      'video/ogg': 'ogv',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/heic': 'heic',
    };
    return map[contentType.toLowerCase()] ?? (fallbackType === 'video' ? 'mp4' : 'jpg');
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const driveId = extractDriveFileId(item.storagePath);
      if (driveId) {
        const a = document.createElement('a');
        a.href = getDriveDownloadUrl(driveId);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }

      const res = await fetch(item.url);
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      const ext = getFileExtension(item.contentType, item.type);
      const safeName = (item.title || item.albumTitle || 'family-memory')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-');
      a.download = `${safeName}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objectUrl);
    } catch {
      const a = document.createElement('a');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.download = '';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#181512]/96 text-[#faf8f4] flex flex-col animate-soft-fade"
      role="dialog"
      aria-modal="true"
      aria-label={item.title || item.caption || 'Photo viewer'}
    >
      {/* Top toolbar */}
      <div className="flex items-center justify-between gap-4 px-4 sm:px-6 h-16 shrink-0 border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0 text-sm">
          <span className="text-white/70 tabular-nums whitespace-nowrap shrink-0">
            {currentIndex + 1} / {items.length}
          </span>
          <span className="text-white/30" aria-hidden="true">·</span>
          {onOpenAlbum ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenAlbum(item.albumId);
              }}
              className="text-white/90 hover:text-white underline-offset-4 hover:underline truncate cursor-pointer"
            >
              {item.albumTitle}
            </button>
          ) : (
            <span className="text-white/90 truncate">{item.albumTitle}</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hasMultiple && (
            <button
              type="button"
              onClick={() => setSlideshowPlaying((p) => !p)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white/90 hover:text-white hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-label={slideshowPlaying ? 'Pause slideshow' : 'Start slideshow'}
            >
              {slideshowPlaying ? (
                <>
                  <Pause className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Slideshow</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white/90 hover:text-white hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            aria-label="Download original file"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{downloading ? 'Saving...' : 'Download'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center w-10 h-10 text-white/90 hover:text-white hover:bg-white/10 rounded-lg transition-colors shrink-0 cursor-pointer"
            aria-label="Close photo viewer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Main stage with swipe support */}
      <div
        className="relative flex-1 min-h-0 flex items-center justify-center px-4 sm:px-16 py-4 select-none"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {hasMultiple && (
          <button
            type="button"
            onClick={() => {
              setSlideshowPlaying(false);
              goPrev();
            }}
            aria-label="Previous photo"
            className="hidden sm:inline-flex items-center justify-center w-12 h-12 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors absolute left-4 top-1/2 -translate-y-1/2 cursor-pointer"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}

        <div className="relative max-w-full max-h-full flex items-center justify-center">
          {item.type === 'video' ? (
            isDrivePreviewUrl(item.url) ? (
              <div className="w-[min(92vw,1080px)] aspect-video max-h-[calc(100vh-14rem)] rounded-xl overflow-hidden shadow-2xl bg-black">
                <iframe
                  key={item.id}
                  src={item.url}
                  title={item.title || item.albumTitle || 'Family video'}
                  allow="autoplay; fullscreen"
                  allowFullScreen
                  className="w-full h-full border-0"
                />
              </div>
            ) : (
              <video
                key={item.id}
                src={item.url}
                poster={item.thumbUrl || undefined}
                preload="auto"
                controls
                autoPlay
                playsInline
                onEnded={() => {
                  if (slideshowPlaying && hasMultiple) {
                    goNext();
                  }
                }}
                className="max-h-[calc(100vh-14rem)] max-w-full rounded-lg shadow-2xl bg-black"
              />
            )
          ) : (
            <div className="relative flex items-center justify-center">
              {/* Immediate blurred thumbnail preview while full original loads */}
              {!fullLoaded && item.thumbUrl && (
                <img
                  src={item.thumbUrl}
                  alt={item.title || item.albumTitle}
                  referrerPolicy="no-referrer"
                  className="max-h-[calc(100vh-14rem)] max-w-full object-contain rounded-lg opacity-80 blur-[1px]"
                />
              )}
              <img
                key={`${item.id}_${fullFallback ? 'fb' : 'full'}`}
                src={
                  fullFallback
                    ? (() => {
                        const driveId = extractDriveFileId(item.storagePath);
                        return driveId
                          ? `https://drive.google.com/thumbnail?id=${driveId}&sz=w2048`
                          : item.thumbUrl || item.url;
                      })()
                    : item.url
                }
                alt={item.title || item.caption || item.albumTitle}
                referrerPolicy="no-referrer"
                onLoad={() => setFullLoaded(true)}
                onError={() => {
                  if (!fullFallback) {
                    setFullFallback(true);
                  } else {
                    setFullLoaded(true);
                  }
                }}
                className={`max-h-[calc(100vh-14rem)] max-w-full object-contain rounded-lg shadow-2xl transition-opacity duration-200 ${
                  !fullLoaded && item.thumbUrl ? 'absolute inset-0 m-auto opacity-0' : 'opacity-100'
                }`}
              />
            </div>
          )}
        </div>

        {hasMultiple && (
          <button
            type="button"
            onClick={() => {
              setSlideshowPlaying(false);
              goNext();
            }}
            aria-label="Next photo"
            className="hidden sm:inline-flex items-center justify-center w-12 h-12 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors absolute right-4 top-1/2 -translate-y-1/2 cursor-pointer"
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}
      </div>

      {/* Caption & mobile nav footer */}
      <div className="px-5 sm:px-8 py-4 border-t border-white/10 shrink-0 bg-[#181512]">
        <div className="max-w-3xl mx-auto text-center space-y-1">
          {item.title && (
            <h2 className="font-serif-display text-xl sm:text-2xl font-medium text-white">
              {item.title}
            </h2>
          )}
          {item.caption && (
            <p className="text-sm text-white/80 leading-relaxed">{item.caption}</p>
          )}
          <div className="flex items-center justify-center gap-2 text-xs text-white/55 tabular-nums pt-0.5">
            <span>{item.category}</span>
            {dateText && (
              <>
                <span aria-hidden="true">·</span>
                <span>{dateText}</span>
              </>
            )}
          </div>
          {hasMultiple && (
            <div className="sm:hidden flex items-center justify-center gap-6 pt-3">
              <button
                type="button"
                onClick={() => {
                  setSlideshowPlaying(false);
                  goPrev();
                }}
                className="inline-flex items-center gap-1 px-4 py-2 text-xs font-medium text-white bg-white/10 rounded-lg"
              >
                <ChevronLeft className="w-4 h-4" /> Prev
              </button>
              <button
                type="button"
                onClick={() => {
                  setSlideshowPlaying(false);
                  goNext();
                }}
                className="inline-flex items-center gap-1 px-4 py-2 text-xs font-medium text-white bg-white/10 rounded-lg"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

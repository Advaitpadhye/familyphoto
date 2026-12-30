import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Play, RefreshCw, Search, X } from 'lucide-react';
import { AlbumCard } from '../components/AlbumCard';
import { GalleryMasonry } from '../components/GalleryMasonry';
import { PhotoViewer } from '../components/PhotoViewer';
import { SafeImage } from '../components/SafeImage';
import { ShareActions } from '../components/ShareActions';
import {
  ALBUM_SHARD_SIZE,
  clearAlbumPageCache,
  fetchAlbumPage,
  formatMemoryDate,
} from '../lib/galleryService';
import type { RouteMatch } from '../lib/router';
import {
  ALBUM_CATEGORIES,
  DEFAULT_HERO_COVER,
  type Album,
  type AlbumCategory,
  type MediaItem,
  type SiteSettings,
} from '../types/gallery';

interface PublicGalleryProps {
  route: RouteMatch;
  settings: SiteSettings;
  albums: Album[];
  media: MediaItem[];
  loading: boolean;
  error: string | null;
  onNavigate: (to: string) => void;
  onRetry: () => void;
}

export function PublicGallery({
  route,
  settings,
  albums,
  media,
  loading,
  error,
  onNavigate,
  onRetry,
}: PublicGalleryProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<AlbumCategory | 'All'>('All');
  const [viewerState, setViewerState] = useState<{
    items: MediaItem[];
    index: number;
    autoPlaySlideshow?: boolean;
  } | null>(null);
  const [albumSearch, setAlbumSearch] = useState('');
  const [albumTypeFilter, setAlbumTypeFilter] = useState<'all' | 'photo' | 'video'>('all');
  const [albumSort, setAlbumSort] = useState<'newest' | 'oldest'>('newest');
  const [shardState, setShardState] = useState<{
    albumId: string;
    items: MediaItem[];
    nextPageIndex: number;
    hasMorePages: boolean;
    usingShards: boolean;
    loading: boolean;
    loadingMore: boolean;
    quotaError?: boolean;
  }>({
    albumId: '',
    items: [],
    nextPageIndex: 0,
    hasMorePages: false,
    usingShards: false,
    loading: false,
    loadingMore: false,
    quotaError: false,
  });

  const heroImageSrc = settings.coverPhotoUrl || DEFAULT_HERO_COVER;

  const totalArchiveCount = useMemo(
    () => Math.max(media.length, albums.reduce((sum, a) => sum + a.photoCount, 0)),
    [albums, media.length]
  );

  const filteredAlbums = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return albums.filter((album) => {
      const matchesCategory = selectedCategory === 'All' || album.category === selectedCategory;
      const matchesQuery =
        !q ||
        album.title.toLowerCase().includes(q) ||
        album.description.toLowerCase().includes(q) ||
        album.category.toLowerCase().includes(q);
      return matchesCategory && matchesQuery;
    });
  }, [albums, searchQuery, selectedCategory]);

  const featuredAlbums = useMemo(() => {
    const flagged = albums.filter((a) => a.featured);
    return (flagged.length > 0 ? flagged : albums).slice(0, 6);
  }, [albums]);

  const recentMedia = useMemo(() => media.slice(0, 8), [media]);

  const filteredAllMedia = useMemo(() => {
    if (selectedCategory === 'All') return media;
    return media.filter((item) => item.category === selectedCategory);
  }, [media, selectedCategory]);

  const activeAlbum = useMemo(
    () => (route.albumId ? albums.find((a) => a.id === route.albumId) : undefined),
    [albums, route.albumId]
  );

  const loadFirstShard = useMemo(
    () => async (album: Album, bypassCache = false) => {
      if (bypassCache) {
        clearAlbumPageCache(album.id);
      }
      setShardState({
        albumId: album.id,
        items: [],
        nextPageIndex: 0,
        hasMorePages: false,
        usingShards: false,
        loading: true,
        loadingMore: false,
      });
      const res = await fetchAlbumPage(album, 0);
      if (res.exists) {
        setShardState({
          albumId: album.id,
          items: res.items,
          nextPageIndex: 1,
          hasMorePages:
            res.rawCount >= ALBUM_SHARD_SIZE ||
            (album.photoCount > res.items.length && res.rawCount > 0 && res.rawCount >= ALBUM_SHARD_SIZE),
          usingShards: true,
          loading: false,
          loadingMore: false,
          quotaError: false,
        });
      } else {
        setShardState({
          albumId: album.id,
          items: [],
          nextPageIndex: 0,
          hasMorePages: false,
          usingShards: false,
          loading: false,
          loadingMore: false,
          quotaError: Boolean(res.quotaError),
        });
      }
    },
    []
  );

  useEffect(() => {
    if (route.view !== 'album-detail' || !activeAlbum) return;
    let cancelled = false;
    (async () => {
      if (cancelled) return;
      await loadFirstShard(activeAlbum);
    })();
    return () => {
      cancelled = true;
    };
  }, [route.view, activeAlbum?.id, activeAlbum?.updatedAt?.getTime(), loadFirstShard]);

  const handleLoadNextShardPage = async () => {
    if (!activeAlbum || !shardState.usingShards || !shardState.hasMorePages || shardState.loadingMore) {
      return;
    }
    setShardState((prev) => ({ ...prev, loadingMore: true }));
    const res = await fetchAlbumPage(activeAlbum, shardState.nextPageIndex);
    setShardState((prev) => {
      if (prev.albumId !== activeAlbum.id) return prev;
      if (!res.exists) {
        return { ...prev, hasMorePages: false, loadingMore: false };
      }
      return {
        ...prev,
        items: [...prev.items, ...res.items],
        nextPageIndex: prev.nextPageIndex + 1,
        hasMorePages: res.rawCount >= ALBUM_SHARD_SIZE,
        loadingMore: false,
      };
    });
  };

  const legacyAlbumMedia = useMemo(
    () => (activeAlbum ? media.filter((m) => m.albumId === activeAlbum.id) : []),
    [activeAlbum, media]
  );

  const isCurrentShard = Boolean(activeAlbum && shardState.albumId === activeAlbum.id);
  const activeAlbumLoading = Boolean(
    activeAlbum && (!isCurrentShard || shardState.loading)
  );
  const activeAlbumMedia =
    isCurrentShard && shardState.usingShards ? shardState.items : legacyAlbumMedia;

  const filteredAlbumMedia = useMemo(() => {
    const q = albumSearch.trim().toLowerCase();
    const filtered = activeAlbumMedia.filter((item) => {
      if (albumTypeFilter !== 'all' && item.type !== albumTypeFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.caption.toLowerCase().includes(q) ||
        item.takenDate.toLowerCase().includes(q)
      );
    });
    if (albumSort === 'oldest') {
      return [...filtered].sort(
        (a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0)
      );
    }
    return [...filtered].sort(
      (a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)
    );
  }, [activeAlbumMedia, albumSearch, albumTypeFilter, albumSort]);

  useEffect(() => {
    setAlbumSearch('');
    setAlbumTypeFilter('all');
    setAlbumSort('newest');
  }, [route.albumId]);

  const openViewer = (items: MediaItem[], index: number, autoPlaySlideshow = false) => {
    if (items.length === 0) return;
    setViewerState({ items, index, autoPlaySlideshow });
  };

  if (error) {
    return (
      <main className="max-w-[1200px] mx-auto px-5 sm:px-8 py-20 text-center space-y-4">
        <h1 className="font-serif-display text-4xl text-[#26221e]">Unable to load memories</h1>
        <p className="text-sm text-[#655d54] max-w-md mx-auto">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="px-5 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer"
        >
          Try Again
        </button>
      </main>
    );
  }

  // =========================================================================
  // Dedicated Album Detail View (/albums/:albumId)
  // =========================================================================
  if (route.view === 'album-detail') {
    if (loading) {
      return (
        <main className="max-w-[1280px] mx-auto px-5 sm:px-8 py-12 space-y-8">
          <div className="h-6 w-32 rounded skeleton-warm" />
          <div className="h-12 w-72 rounded skeleton-warm" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-64 rounded-2xl skeleton-warm" />
            ))}
          </div>
        </main>
      );
    }

    if (!activeAlbum) {
      return (
        <main className="max-w-[1200px] mx-auto px-5 sm:px-8 py-24 text-center space-y-5">
          <h1 className="font-serif-display text-4xl text-[#26221e]">Album not found</h1>
          <p className="text-sm text-[#655d54] max-w-md mx-auto">
            This album may have been moved or is no longer shared publicly.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('/albums')}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Albums</span>
          </button>
        </main>
      );
    }

    return (
      <main className="max-w-[1280px] mx-auto px-5 sm:px-8 py-10 sm:py-14 space-y-10">
        <div className="space-y-6">
          <button
            type="button"
            onClick={() => onNavigate('/albums')}
            className="inline-flex items-center gap-2 text-sm text-[#655d54] hover:text-[#26221e] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>All Albums</span>
          </button>

          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-8 border-b border-[#e4ddd2]">
            <div className="space-y-3 max-w-2xl">
              <div className="flex items-center gap-2 text-sm text-[#887f74] tabular-nums">
                <span>{activeAlbum.category}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {(() => {
                    const count = Math.max(activeAlbum.photoCount, activeAlbumMedia.length);
                    return count === 1 ? '1 memory' : `${count.toLocaleString()} memories`;
                  })()}
                </span>
              </div>
              <h1 className="font-serif-display text-4xl sm:text-5xl font-medium tracking-tight text-[#26221e] text-balance">
                {activeAlbum.title}
              </h1>
              {activeAlbum.description && (
                <p className="text-base text-[#655d54] leading-relaxed">
                  {activeAlbum.description}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              {filteredAlbumMedia.length > 1 && (
                <button
                  type="button"
                  onClick={() => openViewer(filteredAlbumMedia, 0, true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  <span>Play Slideshow</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => loadFirstShard(activeAlbum, true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#5e4b3a] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${activeAlbumLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
              <ShareActions
                path={`/albums/${encodeURIComponent(activeAlbum.id)}`}
                shareText={`Look through our "${activeAlbum.title}" album on ${settings.familyName}:`}
                label="Copy album link"
              />
            </div>
          </div>

          {!activeAlbumLoading && activeAlbumMedia.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search
                  className="w-4 h-4 text-[#887f74] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={albumSearch}
                  onChange={(e) => setAlbumSearch(e.target.value)}
                  placeholder="Search inside this album..."
                  aria-label="Search inside this album"
                  className="w-full pl-9 pr-8 py-2 text-sm bg-white border border-[#e4ddd2] rounded-lg text-[#26221e] placeholder:text-[#887f74] focus:outline-none focus:border-[#5e4b3a]"
                />
                {albumSearch && (
                  <button
                    type="button"
                    onClick={() => setAlbumSearch('')}
                    aria-label="Clear album search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#887f74] hover:text-[#26221e] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#f2ede5]" role="group" aria-label="Filter media type">
                  {(['all', 'photo', 'video'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setAlbumTypeFilter(t)}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                        albumTypeFilter === t
                          ? 'bg-white text-[#26221e] shadow-xs'
                          : 'text-[#655d54] hover:text-[#26221e]'
                      }`}
                    >
                      {t === 'all' ? 'All' : t === 'photo' ? 'Photos' : 'Videos'}
                    </button>
                  ))}
                </div>
                <select
                  value={albumSort}
                  onChange={(e) => setAlbumSort(e.target.value as 'newest' | 'oldest')}
                  aria-label="Sort order"
                  className="px-3 py-1.5 text-xs font-medium bg-white border border-[#e4ddd2] rounded-lg text-[#26221e] cursor-pointer"
                >
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {isCurrentShard &&
          !activeAlbumLoading &&
          !shardState.usingShards &&
          !shardState.quotaError &&
          activeAlbum.photoCount > activeAlbumMedia.length &&
          activeAlbumMedia.length > 0 && (
            <div className="rounded-xl border border-[#dfd1bc] bg-[#f7f0e4] px-4 py-3 text-xs text-[#5e4b3a] flex flex-wrap items-center justify-between gap-2">
              <span>
                Showing {activeAlbumMedia.length} of {activeAlbum.photoCount.toLocaleString()} memories. Tap <strong>Refresh</strong> after syncing this folder from Google Drive to display all of them here.
              </span>
              <button
                type="button"
                onClick={() => loadFirstShard(activeAlbum, true)}
                className="font-medium underline underline-offset-2 hover:text-[#26221e] cursor-pointer"
              >
                Refresh
              </button>
            </div>
          )}

        <GalleryMasonry
          items={filteredAlbumMedia}
          loading={activeAlbumLoading}
          pageSize={40}
          showAlbumName={false}
          onSelect={(idx) => openViewer(filteredAlbumMedia, idx)}
          emptyTitle={
            isCurrentShard && shardState.quotaError
              ? 'Daily database quota reached'
              : activeAlbumMedia.length > 0 && filteredAlbumMedia.length === 0
              ? 'No matching memories in this album'
              : activeAlbum.photoCount > 0
              ? 'No public memories loaded yet'
              : 'This album is waiting for its first memory'
          }
          emptySubtitle={
            isCurrentShard && shardState.quotaError
              ? 'Your photos are safe in Google Drive. Free daily database reads reset at midnight Pacific time — please try Refresh again later.'
              : activeAlbumMedia.length > 0 && filteredAlbumMedia.length === 0
              ? 'Try clearing your search or switching back to All photos and videos.'
              : activeAlbum.photoCount > 0
              ? 'Open Gallery Manager → Albums and click "Sync from Drive" to index all photos in this folder, or tap Refresh above.'
              : 'New photographs and videos uploaded to this album will appear here automatically.'
          }
        />

        {activeAlbumMedia.length > 0 && filteredAlbumMedia.length === 0 && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => {
                setAlbumSearch('');
                setAlbumTypeFilter('all');
              }}
              className="px-4 py-2 text-xs font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg cursor-pointer"
            >
              Reset Album Filters
            </button>
          </div>
        )}

        {isCurrentShard && shardState.usingShards && shardState.hasMorePages && (
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              disabled={shardState.loadingMore}
              onClick={handleLoadNextShardPage}
              className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer disabled:opacity-60"
            >
              {shardState.loadingMore ? 'Loading next 1,000...' : 'Load next 1,000 memories'}
            </button>
          </div>
        )}

        {viewerState && (
          <PhotoViewer
            items={viewerState.items}
            currentIndex={viewerState.index}
            autoPlaySlideshow={viewerState.autoPlaySlideshow}
            onClose={() => setViewerState(null)}
            onChangeIndex={(index) => setViewerState((prev) => (prev ? { ...prev, index } : null))}
            onOpenAlbum={(albumId) => onNavigate(`/albums/${encodeURIComponent(albumId)}`)}
          />
        )}
      </main>
    );
  }

  // =========================================================================
  // Albums Directory View (/albums)
  // =========================================================================
  if (route.view === 'albums') {
    return (
      <main className="max-w-[1280px] mx-auto px-5 sm:px-8 py-12 sm:py-16 space-y-10">
        <div className="space-y-3 max-w-2xl">
          <h1 className="font-serif-display text-4xl sm:text-5xl font-medium tracking-tight text-[#26221e]">
            Family Albums
          </h1>
          <p className="text-base text-[#655d54] leading-relaxed">
            Browse every celebration, trip, milestone, and ordinary day we have saved together.
          </p>
        </div>

        <AlbumSearchAndFilter
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          selectedCategory={selectedCategory}
          onCategoryChange={setSelectedCategory}
        />

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-10">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="space-y-3">
                <div className="aspect-[4/3] rounded-2xl skeleton-warm" />
                <div className="h-4 w-32 rounded skeleton-warm" />
                <div className="h-7 w-52 rounded skeleton-warm" />
              </div>
            ))}
          </div>
        ) : filteredAlbums.length === 0 ? (
          <div className="rounded-2xl border border-[#e4ddd2] bg-[#f2ede5]/40 px-6 py-16 text-center space-y-3">
            <p className="font-serif-display text-2xl text-[#26221e]">
              {albums.length === 0 ? 'No albums shared yet' : 'No matching albums'}
            </p>
            <p className="text-sm text-[#655d54] max-w-md mx-auto">
              {albums.length === 0
                ? 'When family albums are created and published, they will appear here right away.'
                : 'Try clearing your search or choosing another category.'}
            </p>
            {(searchQuery || selectedCategory !== 'All') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedCategory('All');
                }}
                className="mt-2 px-4 py-2 text-sm font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-12">
            {filteredAlbums.map((album) => (
              <AlbumCard
                key={album.id}
                album={album}
                onOpen={(id) => onNavigate(`/albums/${encodeURIComponent(id)}`)}
              />
            ))}
          </div>
        )}
      </main>
    );
  }

  // =========================================================================
  // Recent Photos View (/recent)
  // =========================================================================
  if (route.view === 'recent') {
    return (
      <main className="max-w-[1280px] mx-auto px-5 sm:px-8 py-12 sm:py-16 space-y-10">
        <div className="space-y-3 max-w-2xl">
          <h1 className="font-serif-display text-4xl sm:text-5xl font-medium tracking-tight text-[#26221e]">
            Recent Photos
          </h1>
          <p className="text-base text-[#655d54] leading-relaxed">
            The latest photographs and videos added to {settings.familyName}. Click any picture to open the full-screen viewer.
          </p>
        </div>

        <CategoryTabs
          selectedCategory={selectedCategory}
          onCategoryChange={setSelectedCategory}
        />

        <GalleryMasonry
          items={filteredAllMedia}
          loading={loading}
          onSelect={(idx) => openViewer(filteredAllMedia, idx)}
          emptyTitle="No photos uploaded yet"
          emptySubtitle="Check back soon — new family moments appear here as soon as they are shared."
        />

        {viewerState && (
          <PhotoViewer
            items={viewerState.items}
            currentIndex={viewerState.index}
            onClose={() => setViewerState(null)}
            onChangeIndex={(index) => setViewerState((prev) => (prev ? { ...prev, index } : null))}
            onOpenAlbum={(albumId) => onNavigate(`/albums/${encodeURIComponent(albumId)}`)}
          />
        )}
      </main>
    );
  }

  // =========================================================================
  // About Our Family View (/about)
  // =========================================================================
  if (route.view === 'about') {
    return (
      <main className="max-w-[1000px] mx-auto px-5 sm:px-8 py-12 sm:py-20 space-y-12">
        <div className="space-y-4 max-w-2xl">
          <h1 className="font-serif-display text-4xl sm:text-5xl font-medium tracking-tight text-[#26221e] text-balance">
            {settings.aboutTitle}
          </h1>
          <p className="text-lg text-[#655d54] leading-relaxed">
            {settings.welcomeMessage}
          </p>
        </div>

        <div className="aspect-[16/9] w-full overflow-hidden rounded-2xl bg-[#efe9df]">
          <SafeImage
            src={heroImageSrc}
            alt={settings.familyName}
            loading="eager"
            className="w-full h-full object-cover"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-10 pt-2">
          <div className="md:col-span-8 space-y-5 text-base leading-[1.75] text-[#3a342e] whitespace-pre-line">
            {settings.aboutStory}
          </div>

          <aside className="md:col-span-4 space-y-6 border-t md:border-t-0 md:border-l border-[#e4ddd2] pt-8 md:pt-0 md:pl-8">
            <div className="space-y-1">
              <p className="text-xs text-[#887f74]">Current archive</p>
              <p className="text-sm text-[#26221e] tabular-nums">
                {albums.length} {albums.length === 1 ? 'album' : 'albums'}
                {' · '}
                {totalArchiveCount.toLocaleString()} {totalArchiveCount === 1 ? 'memory' : 'memories'}
              </p>
            </div>
            <div className="space-y-3">
              <p className="text-sm font-medium text-[#26221e]">Share with relatives</p>
              <p className="text-sm text-[#655d54] leading-relaxed">
                Anyone with our family gallery link can browse every album without signing up.
              </p>
              <ShareActions
                path="/"
                shareText={`Visit ${settings.familyName} — our shared family photo gallery:`}
                variant="subtle"
              />
            </div>
          </aside>
        </div>
      </main>
    );
  }

  // =========================================================================
  // Homepage (/)
  // =========================================================================
  return (
    <main>
      {/* Full-bleed warm heirloom hero */}
      <section className="max-w-[1360px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8">
        <div className="relative overflow-hidden rounded-3xl min-h-[440px] sm:min-h-[540px] lg:min-h-[600px] flex items-end bg-[#e9e2d6]">
          <SafeImage
            src={heroImageSrc}
            alt={settings.familyName}
            loading="eager"
            className="absolute inset-0 w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#1f1a16]/82 via-[#1f1a16]/34 to-transparent pointer-events-none" />

          <div className="relative z-10 w-full p-7 sm:p-12 lg:p-16 max-w-3xl space-y-5">
            <h1 className="font-serif-display text-4xl sm:text-5xl lg:text-6xl font-medium tracking-tight text-white leading-[1.06] text-balance">
              {settings.heroHeading}
            </h1>
            <p className="text-base sm:text-lg text-white/90 max-w-xl leading-relaxed">
              {settings.heroSubtitle}
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('/albums')}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-[#26221e] bg-[#faf8f4] hover:bg-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Browse Albums</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
              <a
                href="#all-photos"
                className="inline-flex items-center px-5 py-2.5 text-sm font-medium text-white bg-white/15 hover:bg-white/25 backdrop-blur-sm rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                View Recent Photos
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Welcome note */}
      <section className="max-w-[1280px] mx-auto px-5 sm:px-8 pt-14 sm:pt-20 pb-8">
        <div className="max-w-2xl space-y-3">
          <h2 className="font-serif-display text-3xl sm:text-4xl font-medium text-[#26221e] text-balance">
            Welcome to {settings.familyName}
          </h2>
          <p className="text-base text-[#655d54] leading-relaxed">
            {settings.welcomeMessage}
          </p>
        </div>
      </section>

      {/* Featured Albums */}
      <section id="albums" className="max-w-[1280px] mx-auto px-5 sm:px-8 py-12 sm:py-16 space-y-8 border-t border-[#e4ddd2]">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="font-serif-display text-3xl sm:text-4xl font-medium text-[#26221e]">
              Featured Albums
            </h2>
            <p className="text-sm text-[#655d54]">
              Organized by milestones, celebrations, and everyday seasons.
            </p>
          </div>
          {albums.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('/albums')}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5e4b3a] hover:text-[#26221e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>All albums ({albums.length})</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <AlbumSearchAndFilter
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          selectedCategory={selectedCategory}
          onCategoryChange={setSelectedCategory}
        />

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-10">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="space-y-3">
                <div className="aspect-[4/3] rounded-2xl skeleton-warm" />
                <div className="h-4 w-28 rounded skeleton-warm" />
                <div className="h-7 w-48 rounded skeleton-warm" />
              </div>
            ))}
          </div>
        ) : (searchQuery || selectedCategory !== 'All' ? filteredAlbums : featuredAlbums).length === 0 ? (
          <div className="rounded-2xl border border-[#e4ddd2] bg-[#f2ede5]/40 px-6 py-14 text-center space-y-2">
            <p className="font-serif-display text-2xl text-[#26221e]">
              {albums.length === 0 ? 'Our first album is on the way' : 'No albums match your search'}
            </p>
            <p className="text-sm text-[#655d54] max-w-md mx-auto leading-relaxed">
              {albums.length === 0
                ? 'Once family albums are published, they will appear right here for everyone to enjoy.'
                : 'Try a different keyword or select another category.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-11">
            {(searchQuery || selectedCategory !== 'All' ? filteredAlbums : featuredAlbums).map(
              (album) => (
                <AlbumCard
                  key={album.id}
                  album={album}
                  onOpen={(id) => onNavigate(`/albums/${encodeURIComponent(id)}`)}
                />
              )
            )}
          </div>
        )}
      </section>

      {/* Recently Uploaded Photos strip (only shown once photos exist) */}
      {!loading && recentMedia.length > 0 && (
        <section className="max-w-[1280px] mx-auto px-5 sm:px-8 py-12 sm:py-16 space-y-8 border-t border-[#e4ddd2]">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1.5">
              <h2 className="font-serif-display text-3xl sm:text-4xl font-medium text-[#26221e]">
                Recently Added
              </h2>
              <p className="text-sm text-[#655d54]">
                The newest moments shared with the family.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/recent')}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5e4b3a] hover:text-[#26221e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>See all recent</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 sm:gap-5">
            {recentMedia.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openViewer(recentMedia, idx)}
                className="group relative aspect-square overflow-hidden rounded-2xl bg-[#efe9df] text-left cursor-pointer"
              >
                {item.type === 'video' ? (
                  <>
                    {item.thumbUrl ? (
                      <SafeImage
                        src={item.thumbUrl}
                        alt={item.title || item.caption || item.albumTitle}
                        fallbackLabel={item.albumTitle}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <video
                        src={`${item.url}#t=0.5`}
                        preload="metadata"
                        muted
                        playsInline
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    )}
                    <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                      <span className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-white/90 text-[#26221e] shadow-sm">
                        <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
                      </span>
                    </div>
                  </>
                ) : (
                  <SafeImage
                    src={item.thumbUrl || item.url}
                    alt={item.title || item.caption || item.albumTitle}
                    fallbackLabel={item.albumTitle}
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                )}
                <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/75 via-black/30 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                  <p className="text-xs font-medium text-white truncate">
                    {item.title || item.albumTitle}
                  </p>
                  {formatMemoryDate(item) && (
                    <p className="text-[11px] text-white/80 tabular-nums">
                      {formatMemoryDate(item)}
                    </p>
                  )}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* All Family Photos Masonry Gallery */}
      <section id="all-photos" className="max-w-[1280px] mx-auto px-5 sm:px-8 py-12 sm:py-16 space-y-8 border-t border-[#e4ddd2]">
        <div className="space-y-1.5">
          <h2 className="font-serif-display text-3xl sm:text-4xl font-medium text-[#26221e]">
            All Family Photos
          </h2>
          <p className="text-sm text-[#655d54]">
            Click any photograph to view it full-screen, read captions, download originals, or start a slideshow.
          </p>
        </div>

        <GalleryMasonry
          items={filteredAllMedia}
          loading={loading}
          onSelect={(idx) => openViewer(filteredAllMedia, idx)}
          emptyTitle="No photographs uploaded yet"
          emptySubtitle="This gallery is ready for real family photographs and videos. As soon as memories are added, they will fill this wall automatically."
        />
      </section>

      {viewerState && (
        <PhotoViewer
          items={viewerState.items}
          currentIndex={viewerState.index}
          onClose={() => setViewerState(null)}
          onChangeIndex={(index) => setViewerState((prev) => (prev ? { ...prev, index } : null))}
          onOpenAlbum={(albumId) => onNavigate(`/albums/${encodeURIComponent(albumId)}`)}
        />
      )}
    </main>
  );
}

interface AlbumSearchAndFilterProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  selectedCategory: AlbumCategory | 'All';
  onCategoryChange: (c: AlbumCategory | 'All') => void;
}

function AlbumSearchAndFilter({
  searchQuery,
  onSearchChange,
  selectedCategory,
  onCategoryChange,
}: AlbumSearchAndFilterProps) {
  return (
    <div className="space-y-4">
      <div className="relative max-w-md">
        <Search
          className="w-4 h-4 text-[#887f74] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search albums..."
          aria-label="Search albums"
          className="w-full pl-10 pr-9 py-2.5 text-sm bg-white border border-[#e4ddd2] rounded-lg text-[#26221e] placeholder:text-[#887f74] focus:outline-none focus:border-[#5e4b3a] transition-colors"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#887f74] hover:text-[#26221e] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <CategoryTabs
        selectedCategory={selectedCategory}
        onCategoryChange={onCategoryChange}
      />
    </div>
  );
}

function CategoryTabs({
  selectedCategory,
  onCategoryChange,
}: {
  selectedCategory: AlbumCategory | 'All';
  onCategoryChange: (c: AlbumCategory | 'All') => void;
}) {
  const options: Array<AlbumCategory | 'All'> = ['All', ...ALBUM_CATEGORIES];
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Filter by category">
      {options.map((cat) => {
        const active = selectedCategory === cat;
        return (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onCategoryChange(cat)}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              active
                ? 'bg-[#5e4b3a] text-[#faf8f4]'
                : 'bg-[#f2ede5] text-[#655d54] hover:text-[#26221e] hover:bg-[#e7dfd3]'
            }`}
          >
            {cat}
          </button>
        );
      })}
    </div>
  );
}

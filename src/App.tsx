import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { getReadableErrorMessage, isQuotaError } from './lib/firebase';
import {
  clearAlbumPageCache,
  fetchPublicAlbums,
  fetchPublicMedia,
  fetchSiteSettings,
} from './lib/galleryService';
import { useRouter } from './lib/router';
import { AdminPanel } from './pages/AdminPanel';
import { PublicGallery } from './pages/PublicGallery';
import {
  DEFAULT_SITE_SETTINGS,
  type Album,
  type MediaItem,
  type SiteSettings,
} from './types/gallery';

const GALLERY_CACHE_KEY = 'ofm_public_gallery_cache_v1';
const GALLERY_CACHE_TTL_MS = 15 * 60 * 1000;

interface CachedGalleryPayload {
  savedAt: number;
  settings: SiteSettings;
  albums: Album[];
  media: MediaItem[];
}

function reviveDates<T extends { createdAt?: unknown; updatedAt?: unknown }>(item: T): T {
  const toDateObj = (v: unknown): Date | null => {
    if (!v) return null;
    if (v instanceof Date) return v;
    if (typeof v === 'string' || typeof v === 'number') {
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  };
  return {
    ...item,
    createdAt: toDateObj(item.createdAt),
    updatedAt: toDateObj(item.updatedAt),
  };
}

function readGalleryCache(): CachedGalleryPayload | null {
  try {
    const raw = window.localStorage.getItem(GALLERY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedGalleryPayload>;
    if (!parsed || typeof parsed.savedAt !== 'number' || !Array.isArray(parsed.albums)) {
      return null;
    }
    return {
      savedAt: parsed.savedAt,
      settings: parsed.settings ? { ...DEFAULT_SITE_SETTINGS, ...parsed.settings } : DEFAULT_SITE_SETTINGS,
      albums: parsed.albums.map((a) => reviveDates(a)),
      media: Array.isArray(parsed.media) ? parsed.media.map((m) => reviveDates(m)) : [],
    };
  } catch {
    return null;
  }
}

function writeGalleryCache(payload: Omit<CachedGalleryPayload, 'savedAt'>): void {
  try {
    window.localStorage.setItem(
      GALLERY_CACHE_KEY,
      JSON.stringify({ savedAt: Date.now(), ...payload })
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function GalleryApp() {
  const { route, navigate } = useRouter();
  const [settings, setSettings] = useState<SiteSettings>(DEFAULT_SITE_SETTINGS);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);

  const loadPublicGallery = useCallback(async (forceRefresh = false) => {
    const cached = readGalleryCache();
    const cacheHasData = Boolean(cached && cached.albums.length > 0);
    const cacheFresh = Boolean(
      cacheHasData && cached && Date.now() - cached.savedAt < GALLERY_CACHE_TTL_MS
    );

    if (cacheHasData && cached) {
      setSettings(cached.settings);
      setAlbums(cached.albums);
      setMedia(cached.media);
      setError(null);
      if (!forceRefresh && cacheFresh) {
        setLoading(false);
        return;
      }
    }

    if (forceRefresh) {
      clearAlbumPageCache();
    }

    setLoading(!cacheHasData);
    setError(null);
    try {
      const [siteRes, albumRes, mediaRes] = await Promise.allSettled([
        fetchSiteSettings(),
        fetchPublicAlbums(),
        fetchPublicMedia(24),
      ]);

      const nextSettings =
        siteRes.status === 'fulfilled'
          ? siteRes.value
          : cached?.settings ?? DEFAULT_SITE_SETTINGS;
      const nextAlbums =
        albumRes.status === 'fulfilled' ? albumRes.value : cached?.albums ?? [];
      const nextMedia =
        mediaRes.status === 'fulfilled' ? mediaRes.value : cached?.media ?? [];

      const allFailed =
        siteRes.status === 'rejected' &&
        albumRes.status === 'rejected' &&
        mediaRes.status === 'rejected';
      const albumsFailed = albumRes.status === 'rejected';

      if ((allFailed || albumsFailed) && !cacheHasData) {
        const firstErr =
          (albumRes.status === 'rejected' ? albumRes.reason : null) ||
          (mediaRes.status === 'rejected' ? mediaRes.reason : null) ||
          (siteRes.status === 'rejected' ? siteRes.reason : null);
        setError(getReadableErrorMessage(firstErr));
        return;
      }

      if (siteRes.status === 'fulfilled' || albumRes.status === 'fulfilled' || mediaRes.status === 'fulfilled') {
        setSettings(nextSettings);
        setAlbums(nextAlbums);
        setMedia(nextMedia);
        if (albumRes.status === 'fulfilled') {
          setSnapshotNotice(null);
          if (nextAlbums.length > 0) {
            writeGalleryCache({
              settings: nextSettings,
              albums: nextAlbums,
              media: nextMedia,
            });
          }
        } else if (cacheHasData) {
          const reason = albumRes.status === 'rejected' ? albumRes.reason : null;
          setSnapshotNotice(
            isQuotaError(reason)
              ? 'Showing your last saved gallery snapshot — daily database quota resets at midnight Pacific time.'
              : 'Showing your last saved gallery snapshot while reconnecting.'
          );
        }
      }

      // If quota hit on a partial fetch and we had no cached albums, inform clearly
      if (
        !cacheHasData &&
        albumsFailed &&
        isQuotaError(albumRes.status === 'rejected' ? albumRes.reason : null)
      ) {
        setError(getReadableErrorMessage(albumRes.status === 'rejected' ? albumRes.reason : null));
      }
    } catch (err) {
      if (!cacheHasData) {
        setError(getReadableErrorMessage(err));
      } else {
        setSnapshotNotice(
          isQuotaError(err)
            ? 'Showing your last saved gallery snapshot — daily database quota resets at midnight Pacific time.'
            : 'Showing your last saved gallery snapshot while reconnecting.'
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPublicGallery(false);
  }, [loadPublicGallery]);

  useEffect(() => {
    document.title =
      route.view === 'admin'
        ? `Gallery Manager · ${settings.familyName}`
        : settings.familyName;
  }, [route.view, settings.familyName]);

  if (route.view === 'admin') {
    return (
      <AdminPanel
        settings={settings}
        onSettingsUpdated={(next) => {
          setSettings(next);
          const cached = readGalleryCache();
          if (cached) {
            writeGalleryCache({
              settings: next,
              albums: cached.albums,
              media: cached.media,
            });
          }
        }}
        onPublicDataChanged={() => loadPublicGallery(true)}
        onBackToGallery={() => navigate('/')}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#faf8f4] text-[#26221e]">
      <Header
        familyName={settings.familyName}
        route={route}
        onNavigate={navigate}
      />
      {snapshotNotice && (
        <div className="bg-[#f7f0e4] border-b border-[#dfd1bc] text-[#5e4b3a] text-xs px-5 py-2.5">
          <div className="max-w-[1280px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>{snapshotNotice}</span>
            <button
              type="button"
              onClick={() => loadPublicGallery(true)}
              className="font-medium underline underline-offset-2 hover:text-[#26221e] cursor-pointer"
            >
              Retry
            </button>
          </div>
        </div>
      )}
      <div className="flex-1">
        <PublicGallery
          route={route}
          settings={settings}
          albums={albums}
          media={media}
          loading={loading}
          error={error}
          onNavigate={navigate}
          onRetry={() => loadPublicGallery(true)}
        />
      </div>
      <Footer familyName={settings.familyName} onNavigate={navigate} />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <GalleryApp />
    </ErrorBoundary>
  );
}

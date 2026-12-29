import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { getReadableErrorMessage, testConnection } from './lib/firebase';
import {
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

function GalleryApp() {
  const { route, navigate } = useRouter();
  const [settings, setSettings] = useState<SiteSettings>(DEFAULT_SITE_SETTINGS);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    testConnection();
  }, []);

  const loadPublicGallery = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [siteData, albumData, mediaData] = await Promise.all([
        fetchSiteSettings(),
        fetchPublicAlbums(),
        fetchPublicMedia(10000),
      ]);
      setSettings(siteData);
      setAlbums(albumData);
      setMedia(mediaData);
    } catch (err) {
      setError(getReadableErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPublicGallery();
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
        onSettingsUpdated={(next) => setSettings(next)}
        onPublicDataChanged={loadPublicGallery}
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
      <div className="flex-1">
        <PublicGallery
          route={route}
          settings={settings}
          albums={albums}
          media={media}
          loading={loading}
          error={error}
          onNavigate={navigate}
          onRetry={loadPublicGallery}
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

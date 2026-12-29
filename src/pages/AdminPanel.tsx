import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  ArrowLeft,
  Check,
  Edit3,
  FolderPlus,
  Image as ImageIcon,
  LogOut,
  Play,
  RefreshCw,
  Settings,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { SafeImage } from '../components/SafeImage';
import { ShareActions } from '../components/ShareActions';
import { DriveAuthError } from '../lib/driveStorage';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  clearCachedDriveAccessToken,
  completeGoogleRedirectResult,
  getCachedDriveAccessToken,
  getReadableErrorMessage,
  signInWithGoogleAndDrive,
  signOutAdmin,
} from '../lib/firebase';
import {
  addCoAdmin,
  ALBUM_SHARD_SIZE,
  appendItemsToAlbumShards,
  checkIsAuthorizedAdmin,
  createAlbum,
  deleteAlbumAndMedia,
  deleteHeroCoverStorage,
  deleteMediaItem,
  fetchAdmins,
  fetchAllAlbumsAdmin,
  fetchAllMediaAdmin,
  finalizeAlbumAfterUploads,
  formatBytes,
  formatMemoryDate,
  moveMediaToAlbum,
  removeCoAdmin,
  saveMediaBatch,
  saveSiteSettings,
  setAlbumCoverFromMedia,
  syncAlbumFromDrive,
  updateAlbum,
  updateAlbumCoverFile,
  updateMediaDetails,
  uploadHeroCoverPhoto,
  uploadMediaToDriveOnly,
  type PendingMediaUpload,
  type UploadQualityMode,
} from '../lib/galleryService';
import {
  ALBUM_CATEGORIES,
  DEFAULT_HERO_COVER,
  FIELD_LIMITS,
  type AdminUser,
  type Album,
  type AlbumCategory,
  type MediaItem,
  type SiteSettings,
  type Visibility,
} from '../types/gallery';

interface AdminPanelProps {
  settings: SiteSettings;
  onSettingsUpdated: (next: SiteSettings) => void;
  onPublicDataChanged: () => void;
  onBackToGallery: () => void;
}

type AdminTab = 'upload' | 'albums' | 'media' | 'settings';

const MAX_ALBUM_PHOTOS = 100000;

interface QueueItem {
  id: string;
  file: File;
  isVideo: boolean;
  title: string;
  caption: string;
  takenDate: string;
  status: 'queued' | 'preparing' | 'uploading' | 'saving' | 'done' | 'error';
  progress: number;
  error?: string;
}

function QueuePreviewThumb({
  file,
  isVideo,
  alt,
}: {
  file: File;
  isVideo: boolean;
  alt: string;
}) {
  const [url, setUrl] = useState<string>('');

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  if (!url) return null;
  if (isVideo) {
    return (
      <>
        <video src={url} muted className="w-full h-full object-cover" />
        <div className="absolute inset-0 flex items-center justify-center bg-black/25">
          <Play className="w-5 h-5 text-white fill-current" />
        </div>
      </>
    );
  }
  return <img src={url} alt={alt} loading="lazy" decoding="async" className="w-full h-full object-cover" />;
}

function GoogleSignInButton({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="w-full inline-flex items-center justify-center gap-3 px-5 py-2.5 text-sm font-medium text-[#1f1f1f] bg-white hover:bg-[#f8f7f5] border border-[#d6cdc0] rounded-lg shadow-xs transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
    >
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="#4285F4"
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        />
        <path
          fill="#34A853"
          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        />
        <path
          fill="#FBBC05"
          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
        />
        <path
          fill="#EA4335"
          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        />
      </svg>
      <span>{label}</span>
    </button>
  );
}

export function AdminPanel({
  settings,
  onSettingsUpdated,
  onPublicDataChanged,
  onBackToGallery,
}: AdminPanelProps) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(false);
  const [authError, setAuthError] = useState('');

  const [tab, setTab] = useState<AdminTab>('upload');
  const [driveConnected, setDriveConnected] = useState<boolean>(() => Boolean(getCachedDriveAccessToken()));
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [admins, setAdmins] = useState<AdminUser[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    if (type === 'success') {
      window.setTimeout(() => {
        setNotice((prev) => (prev?.text === text ? null : prev));
      }, 4000);
    }
  }, []);

  useEffect(() => {
    completeGoogleRedirectResult().then((res) => {
      if (res?.accessToken) {
        setDriveConnected(true);
      }
    });
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError('');
      if (nextUser) {
        setCheckingAuth(true);
        const ok = await checkIsAuthorizedAdmin(
          nextUser.uid,
          nextUser.email,
          nextUser.emailVerified
        );
        setIsAuthorized(ok);
        setCheckingAuth(false);
      } else {
        setIsAuthorized(false);
        setDriveConnected(false);
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const loadAdminData = useCallback(async () => {
    setLoadingData(true);
    try {
      const [allAlbums, allMedia] = await Promise.all([
        fetchAllAlbumsAdmin(),
        fetchAllMediaAdmin(),
      ]);
      setAlbums(allAlbums);
      setMedia(allMedia);
      if (
        auth.currentUser?.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase() &&
        auth.currentUser.emailVerified
      ) {
        try {
          setAdmins(await fetchAdmins());
        } catch {
          // Optional co-admin list
        }
      }
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    } finally {
      setLoadingData(false);
      setHasLoadedOnce(true);
    }
  }, [showNotice]);

  useEffect(() => {
    if (authReady && isAuthorized) {
      loadAdminData();
    }
  }, [authReady, isAuthorized, loadAdminData]);

  const handleSignIn = async () => {
    setAuthError('');
    setConnectingDrive(true);
    try {
      const res = await signInWithGoogleAndDrive();
      if (res.redirecting) return;
      setDriveConnected(Boolean(res.accessToken));
      if (!res.accessToken) {
        showNotice('error', 'Signed in, but Google Drive permission was not granted. Click "Connect Google Drive" to upload.');
      }
    } catch (err) {
      setAuthError(getReadableErrorMessage(err));
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleReconnectDrive = async () => {
    setConnectingDrive(true);
    try {
      const res = await signInWithGoogleAndDrive();
      if (res.redirecting) return;
      if (res.accessToken) {
        setDriveConnected(true);
        showNotice('success', 'Google Drive connected. Ready to upload to your 5 TB Drive.');
      } else {
        showNotice('error', 'Please allow Google Drive access so uploads can save to your Drive.');
      }
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleDriveAuthFailure = useCallback(() => {
    clearCachedDriveAccessToken();
    setDriveConnected(false);
  }, []);

  const handleSignOut = async () => {
    setDriveConnected(false);
    await signOutAdmin();
  };

  const isBootstrappedOwner = Boolean(
    user?.emailVerified &&
      user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  );

  // Loading auth state
  if (!authReady || checkingAuth) {
    return (
      <div className="min-h-screen bg-[#faf8f4] flex items-center justify-center px-6">
        <p className="text-sm text-[#655d54]">Checking access...</p>
      </div>
    );
  }

  // Not signed in — show quiet Google Auth gate
  if (!user) {
    return (
      <div className="min-h-screen bg-[#faf8f4] flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-md bg-white border border-[#e4ddd2] rounded-2xl p-8 sm:p-10 space-y-6">
          <div className="space-y-2 text-center">
            <h1 className="font-serif-display text-3xl font-medium text-[#26221e]">
              Admin Sign In
            </h1>
            <p className="text-sm text-[#655d54] leading-relaxed">
              Sign in with the authorized Google account to manage albums, upload photos and videos, and update gallery details.
            </p>
          </div>

          {authError && (
            <div className="p-3.5 text-sm text-[#7a2e22] bg-[#f8ece9] border border-[#e8cbc5] rounded-lg">
              {authError}
            </div>
          )}

          <GoogleSignInButton
            label={connectingDrive ? 'Connecting...' : 'Sign in with Google'}
            onClick={handleSignIn}
            disabled={connectingDrive}
          />

          <button
            type="button"
            onClick={onBackToGallery}
            className="w-full inline-flex items-center justify-center gap-1.5 text-sm text-[#655d54] hover:text-[#26221e] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Return to Gallery</span>
          </button>
        </div>
      </div>
    );
  }

  // Signed in, but NOT an authorized admin
  if (!isAuthorized) {
    return (
      <div className="min-h-screen bg-[#faf8f4] flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-md bg-white border border-[#e4ddd2] rounded-2xl p-8 sm:p-10 space-y-5 text-center">
          <h1 className="font-serif-display text-3xl font-medium text-[#26221e]">
            Access Restricted
          </h1>
          <p className="text-sm text-[#655d54] leading-relaxed">
            The account <span className="font-medium text-[#26221e]">{user.email}</span> is not authorized to manage this family gallery.
          </p>
          <div className="flex flex-col gap-2.5 pt-2">
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full py-2.5 px-5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer"
            >
              Sign Out & Switch Account
            </button>
            <button
              type="button"
              onClick={onBackToGallery}
              className="w-full py-2.5 px-5 text-sm font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors cursor-pointer"
            >
              Return to Gallery
            </button>
          </div>
        </div>
      </div>
    );
  }

  const refreshAll = async () => {
    await loadAdminData();
    onPublicDataChanged();
  };

  return (
    <div className="min-h-screen bg-[#faf8f4] text-[#26221e]">
      {/* Admin Top Bar */}
      <header className="sticky top-0 z-30 bg-[#faf8f4]/95 backdrop-blur-md border-b border-[#e4ddd2]">
        <div className="max-w-[1280px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={onBackToGallery}
              className="inline-flex items-center gap-1.5 text-sm text-[#655d54] hover:text-[#26221e] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Gallery</span>
            </button>
            <span className="text-[#d6cdc0]" aria-hidden="true">/</span>
            <h1 className="font-serif-display text-2xl font-medium truncate">
              Gallery Manager
            </h1>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden sm:inline text-xs text-[#655d54] truncate max-w-[200px]">
              {user.email}
            </span>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1280px] mx-auto px-5 sm:px-8 py-8 space-y-8">
        {/* Quiet summary bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-[#e4ddd2]">
          <div className="flex items-center gap-6 text-sm text-[#655d54] tabular-nums">
            <span>
              <strong className="font-semibold text-[#26221e]">{albums.length}</strong>{' '}
              {albums.length === 1 ? 'album' : 'albums'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-[#26221e]">
                {Math.max(media.length, albums.reduce((sum, a) => sum + a.photoCount, 0)).toLocaleString()}
              </strong>{' '}
              memories
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-[#26221e]">
                {media.filter((m) => m.visibility === 'hidden').length}
              </strong>{' '}
              hidden
            </span>
          </div>

          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#f2ede5] overflow-x-auto max-w-full" role="tablist">
            {(
              [
                { id: 'upload', label: 'Upload', icon: Upload },
                { id: 'albums', label: 'Albums', icon: FolderPlus },
                { id: 'media', label: 'Photos & Videos', icon: ImageIcon },
                { id: 'settings', label: 'Site & Sharing', icon: Settings },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-[#26221e] shadow-xs'
                      : 'text-[#655d54] hover:text-[#26221e]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {notice && (
          <div
            className={`flex items-start justify-between gap-3 px-4 py-3 text-sm rounded-lg border ${
              notice.type === 'success'
                ? 'bg-[#f1f4ee] border-[#cfdac7] text-[#2d4425]'
                : 'bg-[#f8ece9] border-[#e8cbc5] text-[#7a2e22]'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notification"
              className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {!driveConnected && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4 rounded-2xl border border-[#dfd1bc] bg-[#f7f0e4]">
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-[#26221e]">
                Connect your Google Drive to upload or delete files
              </p>
              <p className="text-xs text-[#655d54]">
                Photos and videos are saved directly in your &ldquo;Our Family Memories&rdquo; folder inside your Google Drive. Access stays in memory only and resets when you refresh.
              </p>
            </div>
            <div className="shrink-0 sm:w-56">
              <GoogleSignInButton
                label={connectingDrive ? 'Connecting...' : 'Connect Google Drive'}
                onClick={handleReconnectDrive}
                disabled={connectingDrive}
              />
            </div>
          </div>
        )}

        {loadingData && !hasLoadedOnce ? (
          <div className="py-16 text-center text-sm text-[#655d54]">
            Loading albums and memories...
          </div>
        ) : (
          <>
            {tab === 'upload' && (
              <UploadSection
                albums={albums}
                driveConnected={driveConnected}
                onDriveAuthFailure={handleDriveAuthFailure}
                onGoCreateAlbum={() => setTab('albums')}
                onUploaded={refreshAll}
                showNotice={showNotice}
              />
            )}

            {tab === 'albums' && (
              <AlbumsSection
                albums={albums}
                media={media}
                familyName={settings.familyName}
                onDriveAuthFailure={handleDriveAuthFailure}
                onChanged={refreshAll}
                showNotice={showNotice}
              />
            )}

            {tab === 'media' && (
              <MediaSection
                albums={albums}
                media={media}
                onDriveAuthFailure={handleDriveAuthFailure}
                onChanged={refreshAll}
                showNotice={showNotice}
              />
            )}

            {tab === 'settings' && (
              <SiteSettingsSection
                settings={settings}
                admins={admins}
                isBootstrappedOwner={isBootstrappedOwner}
                onDriveAuthFailure={handleDriveAuthFailure}
                onSettingsUpdated={onSettingsUpdated}
                onAdminsChanged={loadAdminData}
                showNotice={showNotice}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

// =========================================================================
// 1. Multi-Photo & Video Uploader
// =========================================================================

function UploadSection({
  albums,
  driveConnected,
  onDriveAuthFailure,
  onGoCreateAlbum,
  onUploaded,
  showNotice,
}: {
  albums: Album[];
  driveConnected: boolean;
  onDriveAuthFailure: () => void;
  onGoCreateAlbum: () => void;
  onUploaded: () => Promise<void>;
  showNotice: (type: 'success' | 'error', text: string) => void;
}) {
  const [selectedAlbumId, setSelectedAlbumId] = useState<string>(albums[0]?.id ?? '');
  const [visibility, setVisibility] = useState<Visibility>('public');
  const [defaultDate, setDefaultDate] = useState('');
  const [qualityMode, setQualityMode] = useState<UploadQualityMode>('web');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [etaText, setEtaText] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  useEffect(() => {
    if (!selectedAlbumId && albums.length > 0) {
      setSelectedAlbumId(albums[0].id);
    }
  }, [albums, selectedAlbumId]);

  const addFiles = (files: FileList | File[]) => {
    const arr = Array.from(files).filter(
      (f) => f.type.startsWith('image/') || f.type.startsWith('video/')
    );
    if (arr.length === 0) {
      showNotice('error', 'Please select image or video files.');
      return;
    }

    const activeAlbum = albums.find((a) => a.id === selectedAlbumId);
    const existingCount = activeAlbum?.photoCount ?? 0;
    const queuedCount = queue.filter((q) => q.status !== 'done').length;
    const remainingSlots = Math.max(0, MAX_ALBUM_PHOTOS - existingCount - queuedCount);

    if (remainingSlots === 0) {
      showNotice(
        'error',
        `This album has reached the ${MAX_ALBUM_PHOTOS.toLocaleString()} item limit. Create another album to keep uploading.`
      );
      return;
    }

    const accepted = arr.slice(0, remainingSlots);
    if (arr.length > accepted.length) {
      showNotice(
        'error',
        `Added ${accepted.length.toLocaleString()} files (capped at ${MAX_ALBUM_PHOTOS.toLocaleString()} items per album). Create another album for the remaining ${arr.length - accepted.length}.`
      );
    }

    const nextItems: QueueItem[] = accepted.map((file, i) => {
      const baseName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
      return {
        id: `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        isVideo: file.type.startsWith('video/'),
        title: baseName.slice(0, FIELD_LIMITS.mediaTitle),
        caption: '',
        takenDate: defaultDate,
        status: 'queued',
        progress: 0,
      };
    });
    setQueue((prev) => [...prev, ...nextItems]);
  };

  const removeQueueItem = (id: string) => {
    setQueue((prev) => prev.filter((q) => q.id !== id));
  };

  const updateQueueField = (
    id: string,
    field: 'title' | 'caption' | 'takenDate',
    value: string
  ) => {
    setQueue((prev) => prev.map((q) => (q.id === id ? { ...q, [field]: value } : q)));
  };

  const handleUploadAll = async () => {
    const album = albums.find((a) => a.id === selectedAlbumId);
    if (!album) {
      showNotice('error', 'Please select an album before uploading.');
      return;
    }
    const pending = queue.filter((q) => q.status === 'queued' || q.status === 'error');
    if (pending.length === 0) return;

    setUploading(true);
    setEtaText('');
    cancelRef.current = false;
    const startTime = performance.now();
    let successCount = 0;
    let errorCount = 0;
    let totalOriginalBytes = 0;
    let totalUploadedBytes = 0;
    let consecutiveConfigErrors = 0;
    let abortedForConfig: string | null = null;
    let firstErrorMsg: string | null = null;
    let coverCandidate: MediaItem | null = null;
    let pendingSaves: PendingMediaUpload[] = [];
    let flushedCount = 0;
    let coverSaved = Boolean(album.coverUrl);
    let shardPageHint = Math.floor(Math.max(0, album.photoCount - 1) / ALBUM_SHARD_SIZE);
    let mediaPreviewWrites = 0;
    const isBulkBatch = pending.length > 25;
    let flushPromise: Promise<void> = Promise.resolve();

    // Flush Firestore compact albumPages shard index every 25 files.
    // In bulk batches (>25), keep Recent/media writes capped at 25 so 5,000+ uploads use ~95% fewer Firestore writes.
    const scheduleFlush = (force = false) => {
      if (pendingSaves.length === 0) return;
      if (!force && pendingSaves.length < 25) return;
      const batchToWrite = pendingSaves;
      pendingSaves = [];
      const firstCover = !coverSaved
        ? batchToWrite.find((b) => b.item.type === 'photo' || b.item.thumbUrl)?.item ?? null
        : null;
      if (firstCover) coverSaved = true;
      flushedCount += batchToWrite.length;
      const recordsForMediaCollection = isBulkBatch
        ? batchToWrite.filter((b) => {
            if (b.item.visibility === 'hidden') return true;
            if (mediaPreviewWrites < 25) {
              mediaPreviewWrites += 1;
              return true;
            }
            return false;
          })
        : batchToWrite;
      flushPromise = flushPromise.then(async () => {
        if (recordsForMediaCollection.length > 0) {
          await saveMediaBatch(recordsForMediaCollection);
        }
        shardPageHint = await appendItemsToAlbumShards(
          album,
          batchToWrite.map((b) => b.item),
          shardPageHint
        );
        await finalizeAlbumAfterUploads(
          firstCover ? { ...album, coverUrl: '' } : { ...album, coverUrl: album.coverUrl || 'set' },
          batchToWrite.length,
          firstCover
        );
      });
    };

    // 6 parallel uploads for photos: fast throughput without triggering Drive burst rate limits
    const CONCURRENCY = pending.some((p) => p.isVideo) ? 3 : 6;
    let cursor = 0;

    const updateEta = () => {
      const finished = successCount + errorCount;
      if (finished < 2 || finished >= pending.length) {
        setEtaText('');
        return;
      }
      const elapsedSec = (performance.now() - startTime) / 1000;
      const rate = finished / Math.max(0.1, elapsedSec);
      const remainingSec = Math.max(1, Math.round((pending.length - finished) / rate));
      const rateText = rate >= 1 ? `${rate.toFixed(1)}/s` : `${(rate * 60).toFixed(0)}/m`;
      setEtaText(
        remainingSec >= 60
          ? `${rateText} · ~${Math.ceil(remainingSec / 60)}m left`
          : `${rateText} · ~${remainingSec}s left`
      );
    };

    const uploadWorker = async () => {
      while (cursor < pending.length && !cancelRef.current) {
        const idx = cursor++;
        const item = pending[idx];
        let lastStage: QueueItem['status'] = 'preparing';
        let lastPct = 0;

        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id ? { ...q, status: 'preparing', progress: 2, error: undefined } : q
          )
        );
        try {
          const uploaded = await uploadMediaToDriveOnly({
            file: item.file,
            album,
            title: item.title,
            caption: item.caption,
            takenDate: item.takenDate,
            visibility,
            qualityMode,
            deferAlbumUpdate: true,
            onProgress: (pct, stage) => {
              // Throttle React re-renders during large parallel batches
              if (stage === lastStage && pct < 100 && pct - lastPct < 20) return;
              lastStage = stage;
              lastPct = pct;
              setQueue((prev) =>
                prev.map((q) => (q.id === item.id ? { ...q, status: stage, progress: pct } : q))
              );
            },
          });
          consecutiveConfigErrors = 0;
          totalOriginalBytes += uploaded.originalBytes;
          totalUploadedBytes += uploaded.uploadedBytes;
          if (!coverCandidate && (uploaded.item.type === 'photo' || uploaded.item.thumbUrl)) {
            coverCandidate = uploaded.item;
          }
          pendingSaves.push(uploaded);
          scheduleFlush(false);

          setQueue((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, status: 'done', progress: 100 } : q))
          );
          successCount += 1;
          updateEta();
        } catch (err) {
          errorCount += 1;
          updateEta();
          const msg = getReadableErrorMessage(err);
          if (!firstErrorMsg) firstErrorMsg = msg;
          const isAuthError = err instanceof DriveAuthError;
          if (isAuthError) {
            onDriveAuthFailure();
            abortedForConfig = msg;
            cancelRef.current = true;
          } else {
            const rawMsg = err instanceof Error ? err.message : String(err);
            const isConfigError =
              rawMsg.includes('storage quota') || rawMsg.includes('Google Drive error:') || rawMsg.includes('Google Drive API');
            if (isConfigError) {
              consecutiveConfigErrors += 1;
              if (consecutiveConfigErrors >= 3 && successCount === 0) {
                abortedForConfig = msg;
                cancelRef.current = true;
              }
            }
          }
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id ? { ...q, status: 'error', error: msg } : q
            )
          );
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => uploadWorker())
    );

    // Flush any remaining Firestore metadata writes & cover update
    try {
      scheduleFlush(true);
      await flushPromise;
      const unflushed = successCount - flushedCount;
      if (unflushed > 0) {
        await finalizeAlbumAfterUploads(album, unflushed, coverCandidate);
      }
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    }

    const elapsedSec = ((performance.now() - startTime) / 1000).toFixed(1);
    const savedBytes = Math.max(0, totalOriginalBytes - totalUploadedBytes);
    const savedNote =
      savedBytes > 1024 * 1024
        ? ` (compressed ${formatBytes(totalOriginalBytes)} → ${formatBytes(totalUploadedBytes)})`
        : '';
    const wasCanceled = cancelRef.current;
    cancelRef.current = false;
    setEtaText('');
    setUploading(false);
    await onUploaded();
    if (abortedForConfig) {
      showNotice('error', `Upload stopped automatically: ${abortedForConfig}`);
    } else if (wasCanceled) {
      showNotice(
        'error',
        `Upload stopped after ${successCount} uploaded and ${errorCount} failed.`
      );
    } else if (successCount > 0 && errorCount === 0) {
      showNotice(
        'success',
        `Uploaded ${successCount} ${successCount === 1 ? 'memory' : 'memories'} to "${album.title}" in ${elapsedSec}s${savedNote}.`
      );
    } else if (errorCount > 0) {
      showNotice(
        'error',
        firstErrorMsg
          ? `Uploaded ${successCount} file(s), ${errorCount} failed: ${firstErrorMsg}`
          : `Uploaded ${successCount} file(s), ${errorCount} failed. Check the item message below.`
      );
    }
  };

  if (albums.length === 0) {
    return (
      <div className="rounded-2xl border border-[#e4ddd2] bg-white p-12 text-center space-y-4">
        <h2 className="font-serif-display text-3xl text-[#26221e]">Create your first album</h2>
        <p className="text-sm text-[#655d54] max-w-md mx-auto">
          Every photo and video belongs inside a family album so relatives can browse memories easily.
        </p>
        <button
          type="button"
          onClick={onGoCreateAlbum}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg cursor-pointer"
        >
          <FolderPlus className="w-4 h-4" />
          <span>Create Album</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5 bg-white border border-[#e4ddd2] rounded-2xl p-6">
        <label className="space-y-1.5 text-sm">
          <span className="font-medium text-[#26221e]">Destination Album</span>
          <select
            value={selectedAlbumId}
            onChange={(e) => setSelectedAlbumId(e.target.value)}
            disabled={uploading}
            className="w-full px-3 py-2.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg text-[#26221e]"
          >
            {albums.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title} ({a.category})
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1.5 text-sm">
          <span className="font-medium text-[#26221e]">Default Date Taken (optional)</span>
          <input
            type="date"
            value={defaultDate}
            onChange={(e) => setDefaultDate(e.target.value)}
            disabled={uploading}
            className="w-full px-3 py-2.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg text-[#26221e]"
          />
        </label>

        <label className="space-y-1.5 text-sm">
          <span className="font-medium text-[#26221e]">Visibility</span>
          <select
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as Visibility)}
            disabled={uploading}
            className="w-full px-3 py-2.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg text-[#26221e]"
          >
            <option value="public">Public (visible to family)</option>
            <option value="hidden">Hidden (admin only)</option>
          </select>
        </label>

        <label className="space-y-1.5 text-sm">
          <span className="font-medium text-[#26221e]">Upload Speed & Quality</span>
          <select
            value={qualityMode}
            onChange={(e) => setQualityMode(e.target.value as UploadQualityMode)}
            disabled={uploading}
            className="w-full px-3 py-2.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg text-[#26221e]"
          >
            <option value="web">Fastest (1600px JPEG, ~250 KB)</option>
            <option value="high">High Quality (2560px JPEG)</option>
            <option value="original">Original File (uncompressed)</option>
          </select>
        </label>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files) addFiles(e.dataTransfer.files);
        }}
        onClick={() => fileInputRef.current?.click()}
        className={`rounded-2xl border-2 border-dashed p-12 text-center cursor-pointer transition-colors ${
          dragging
            ? 'border-[#5e4b3a] bg-[#f2ede5]'
            : 'border-[#d6cdc0] bg-white hover:border-[#887f74]'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,video/*"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
          className="hidden"
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          accept="image/*,video/*"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
          className="hidden"
        />
        <Upload className="w-8 h-8 text-[#5e4b3a] mx-auto mb-3 stroke-[1.5]" />
        <p className="font-serif-display text-2xl text-[#26221e]">
          Drop photos, videos, or pick an entire folder
        </p>
        <p className="text-sm text-[#655d54] mt-1 max-w-xl mx-auto">
          {driveConnected
            ? `Up to ${MAX_ALBUM_PHOTOS.toLocaleString()} items per album — large batches auto-use compact indexing to stay fast and protect your free daily quota.`
            : 'Select your files or folder now, then click "Connect Google Drive" above to start uploading.'}
        </p>
        <div className="mt-5 flex items-center justify-center gap-3 flex-wrap">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              fileInputRef.current?.click();
            }}
            className="px-4 py-2 text-xs font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer"
          >
            Select Photos / Videos
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              folderInputRef.current?.click();
            }}
            className="px-4 py-2 text-xs font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors cursor-pointer"
          >
            Select Entire Folder
          </button>
        </div>
      </div>

      {queue.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-serif-display text-2xl text-[#26221e] tabular-nums">
              Upload Queue ({queue.length.toLocaleString()})
              <span className="ml-2 text-sm font-sans text-[#655d54]">
                {queue.filter((q) => q.status === 'done').length.toLocaleString()} done
                {queue.some((q) => q.status === 'error')
                  ? ` · ${queue.filter((q) => q.status === 'error').length} failed`
                  : ''}
                {uploading && etaText ? ` · ${etaText}` : ''}
              </span>
            </h2>
            <div className="flex items-center gap-2.5">
              {uploading ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                  className="px-4 py-2 text-xs font-medium text-[#7a2e22] bg-[#f8ece9] hover:bg-[#f2dbd5] rounded-lg cursor-pointer"
                >
                  Stop Uploads
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setQueue([])}
                  className="px-4 py-2 text-xs font-medium text-[#655d54] hover:text-[#26221e] bg-[#f2ede5] rounded-lg cursor-pointer"
                >
                  Clear Queue
                </button>
              )}
              <button
                type="button"
                disabled={uploading || queue.every((q) => q.status === 'done')}
                onClick={handleUploadAll}
                className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                <span>
                  {uploading
                    ? 'Uploading...'
                    : !queue.some((q) => q.status === 'queued') && queue.some((q) => q.status === 'error')
                    ? `Retry Failed (${queue.filter((q) => q.status === 'error').length})`
                    : 'Upload All'}
                </span>
              </button>
            </div>
          </div>

          {uploading && (
            <div className="h-2 w-full rounded-full bg-[#efe9df] overflow-hidden">
              <div
                className="h-full bg-[#5e4b3a] transition-all duration-300"
                style={{
                  width: `${Math.round(
                    ((queue.filter((q) => q.status === 'done' || q.status === 'error').length) /
                      Math.max(1, queue.length)) *
                      100
                  )}%`,
                }}
              />
            </div>
          )}

          <div className="space-y-3">
            {(() => {
              const sorted = [...queue].sort((a, b) => {
                const rank = (s: QueueItem['status']) =>
                  s === 'error' ? 0 : s === 'uploading' || s === 'preparing' || s === 'saving' ? 1 : s === 'queued' ? 2 : 3;
                return rank(a.status) - rank(b.status);
              });
              const maxVisible = showAllQueue ? sorted.length : Math.max(12, sorted.filter((q) => q.status === 'error' || q.status === 'uploading' || q.status === 'preparing' || q.status === 'saving').length);
              return sorted.slice(0, maxVisible);
            })().map((item) => (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row gap-4 p-4 bg-white border border-[#e4ddd2] rounded-2xl"
              >
                <div className="relative w-full sm:w-28 aspect-[4/3] sm:aspect-square rounded-xl overflow-hidden bg-[#efe9df] shrink-0">
                  <QueuePreviewThumb file={item.file} isVideo={item.isVideo} alt={item.title} />
                </div>

                <div className="flex-1 min-w-0 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={item.title}
                      maxLength={FIELD_LIMITS.mediaTitle}
                      onChange={(e) => updateQueueField(item.id, 'title', e.target.value)}
                      placeholder="Title (optional)"
                      disabled={item.status !== 'queued' && item.status !== 'error'}
                      className="px-3 py-1.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                    />
                    <input
                      type="date"
                      value={item.takenDate}
                      onChange={(e) => updateQueueField(item.id, 'takenDate', e.target.value)}
                      disabled={item.status !== 'queued' && item.status !== 'error'}
                      className="px-3 py-1.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                    />
                  </div>
                  <input
                    type="text"
                    value={item.caption}
                    maxLength={FIELD_LIMITS.mediaCaption}
                    onChange={(e) => updateQueueField(item.id, 'caption', e.target.value)}
                    placeholder="Add a caption or memory note (optional)"
                    disabled={item.status !== 'queued' && item.status !== 'error'}
                    className="w-full px-3 py-1.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                  />

                  <div className="flex items-center justify-between gap-3 text-xs text-[#655d54] tabular-nums">
                    <span>
                      {formatBytes(item.file.size)}
                      {' · '}
                      {item.status === 'queued' && 'Ready'}
                      {item.status === 'preparing' && 'Preparing thumbnail...'}
                      {item.status === 'uploading' && `Uploading ${item.progress}%`}
                      {item.status === 'saving' && 'Saving metadata...'}
                      {item.status === 'done' && (
                        <span className="inline-flex items-center gap-1 text-[#2d4425] font-medium">
                          <Check className="w-3.5 h-3.5" /> Uploaded
                        </span>
                      )}
                      {item.status === 'error' && (
                        <span className="text-[#7a2e22] font-medium">{item.error || 'Failed'}</span>
                      )}
                    </span>
                    {!uploading && item.status !== 'done' && (
                      <button
                        type="button"
                        onClick={() => removeQueueItem(item.id)}
                        className="text-[#887f74] hover:text-[#7a2e22] cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>

                  {(item.status === 'preparing' ||
                    item.status === 'uploading' ||
                    item.status === 'saving' ||
                    item.status === 'done') && (
                    <div className="h-1.5 w-full rounded-full bg-[#efe9df] overflow-hidden">
                      <div
                        className="h-full bg-[#5e4b3a] transition-all duration-200"
                        style={{ width: `${item.progress}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            ))}
            {queue.length > 12 && (
              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={() => setShowAllQueue((v) => !v)}
                  className="px-4 py-2 text-xs font-medium text-[#5e4b3a] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg cursor-pointer"
                >
                  {showAllQueue ? 'Show fewer items' : `Show all ${queue.length} items`}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// =========================================================================
// 2. Albums Manager
// =========================================================================

function AlbumsSection({
  albums,
  media,
  familyName,
  onDriveAuthFailure,
  onChanged,
  showNotice,
}: {
  albums: Album[];
  media: MediaItem[];
  familyName: string;
  onDriveAuthFailure: () => void;
  onChanged: () => Promise<void>;
  showNotice: (type: 'success' | 'error', text: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<AlbumCategory>('Family Events');
  const [featured, setFeatured] = useState(true);
  const [visibility, setVisibility] = useState<Visibility>('public');
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [editingAlbum, setEditingAlbum] = useState<Album | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [syncingAlbumId, setSyncingAlbumId] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<string>('');
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      showNotice('error', 'Please enter an album title.');
      return;
    }
    setSubmitting(true);
    try {
      await createAlbum({
        title,
        description,
        category,
        featured,
        visibility,
        coverFile,
      });
      setTitle('');
      setDescription('');
      setCoverFile(null);
      if (coverInputRef.current) coverInputRef.current.value = '';
      await onChanged();
      showNotice('success', `Album "${title.trim()}" created.`);
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editingAlbum || !editingAlbum.title.trim()) return;
    try {
      await updateAlbum(editingAlbum.id, {
        title: editingAlbum.title,
        description: editingAlbum.description,
        category: editingAlbum.category,
        featured: editingAlbum.featured,
        visibility: editingAlbum.visibility,
      });
      setEditingAlbum(null);
      await onChanged();
      showNotice('success', 'Album updated.');
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  const handleReplaceCover = async (album: Album, file: File) => {
    try {
      await updateAlbumCoverFile(album, file);
      await onChanged();
      showNotice('success', `Cover updated for "${album.title}".`);
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  const handleSyncFromDrive = async (album: Album) => {
    setSyncingAlbumId(album.id);
    setSyncStatus(`Connecting to "${album.title}"...`);
    try {
      const res = await syncAlbumFromDrive(album, (msg) => setSyncStatus(msg));
      await onChanged();
      if (res.totalFound === 0) {
        showNotice(
          'error',
          `No app-uploaded photos or videos were found inside "${album.title}" on Google Drive yet.`
        );
      } else {
        showNotice(
          'success',
          `Synced ${res.totalFound.toLocaleString()} item(s) into "${album.title}" (${res.pagesWritten} fast page${res.pagesWritten === 1 ? '' : 's'}). Every photo is now visible inside the folder.`
        );
      }
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    } finally {
      setSyncingAlbumId(null);
      setSyncStatus('');
    }
  };

  const handleSyncAllAlbums = async () => {
    if (albums.length === 0 || syncingAlbumId !== null) return;
    let totalSynced = 0;
    let albumsSynced = 0;
    try {
      for (const album of albums) {
        setSyncingAlbumId(album.id);
        setSyncStatus(`Syncing ${albumsSynced + 1}/${albums.length}...`);
        const res = await syncAlbumFromDrive(album, (msg) =>
          setSyncStatus(`${albumsSynced + 1}/${albums.length}: ${msg}`)
        );
        totalSynced += res.totalFound;
        albumsSynced += 1;
      }
      await onChanged();
      showNotice(
        'success',
        `Synced ${albumsSynced} album${albumsSynced === 1 ? '' : 's'} (${totalSynced.toLocaleString()} total items) from Google Drive.`
      );
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    } finally {
      setSyncingAlbumId(null);
      setSyncStatus('');
    }
  };

  const handleDelete = async (album: Album) => {
    try {
      const albumMedia = media.filter((m) => m.albumId === album.id);
      await deleteAlbumAndMedia(album, albumMedia);
      setConfirmDeleteId(null);
      await onChanged();
      showNotice('success', `Deleted "${album.title}".`);
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  return (
    <div className="space-y-10">
      {/* Create Album Form */}
      <form
        onSubmit={handleCreate}
        className="bg-white border border-[#e4ddd2] rounded-2xl p-6 sm:p-8 space-y-5"
      >
        <h2 className="font-serif-display text-2xl text-[#26221e]">Create New Album</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <label className="space-y-1.5 text-sm">
            <span className="font-medium text-[#26221e]">Album Title</span>
            <input
              type="text"
              required
              maxLength={FIELD_LIMITS.albumTitle}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Summer in Goa 2026"
              className="w-full px-3.5 py-2.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
            />
          </label>

          <label className="space-y-1.5 text-sm">
            <span className="font-medium text-[#26221e]">Category</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as AlbumCategory)}
              className="w-full px-3.5 py-2.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
            >
              {ALBUM_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium text-[#26221e]">Description (optional)</span>
          <textarea
            rows={2}
            maxLength={FIELD_LIMITS.albumDescription}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="A short note about the occasion or memories inside..."
            className="w-full px-3.5 py-2.5 text-sm bg-[#faf8f4] border border-[#e4ddd2] rounded-lg resize-none"
          />
        </label>

        <div className="flex flex-wrap items-center gap-6 text-sm">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={featured}
              onChange={(e) => setFeatured(e.target.checked)}
              className="accent-[#5e4b3a]"
            />
            <span>Feature on homepage</span>
          </label>

          <label className="inline-flex items-center gap-2">
            <span className="text-[#655d54]">Visibility:</span>
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as Visibility)}
              className="px-2.5 py-1.5 text-xs bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
            >
              <option value="public">Public</option>
              <option value="hidden">Hidden</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-2 text-[#5e4b3a] cursor-pointer hover:underline">
            <span>{coverFile ? `Cover: ${coverFile.name}` : 'Optional cover image'}</span>
            <input
              ref={coverInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => setCoverFile(e.target.files?.[0] ?? null)}
              className="hidden"
            />
          </label>
        </div>

        <div>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            <FolderPlus className="w-4 h-4" />
            <span>{submitting ? 'Creating...' : 'Create Album'}</span>
          </button>
        </div>
      </form>

      {/* Existing Albums List */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-serif-display text-2xl text-[#26221e]">
            Existing Albums ({albums.length})
          </h2>
          {albums.length > 0 && (
            <button
              type="button"
              disabled={syncingAlbumId !== null}
              onClick={handleSyncAllAlbums}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#5e4b3a] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAlbumId !== null ? 'animate-spin' : ''}`} />
              <span>{syncingAlbumId !== null ? syncStatus || 'Syncing...' : 'Sync All Albums'}</span>
            </button>
          )}
        </div>

        {albums.length === 0 ? (
          <p className="text-sm text-[#655d54]">No albums yet. Create one above to start organizing photos.</p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {albums.map((album) => (
              <div
                key={album.id}
                className="flex flex-col sm:flex-row gap-4 p-4 bg-white border border-[#e4ddd2] rounded-2xl"
              >
                <div className="w-full sm:w-36 aspect-[4/3] rounded-xl overflow-hidden bg-[#efe9df] shrink-0">
                  <SafeImage
                    src={album.coverThumbUrl || album.coverUrl}
                    alt={album.title}
                    fallbackLabel={album.title}
                    className="w-full h-full object-cover"
                  />
                </div>

                <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs text-[#887f74] tabular-nums">
                      <span>{album.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>{album.photoCount} items</span>
                      <span aria-hidden="true">·</span>
                      <span>{album.visibility === 'public' ? 'Public' : 'Hidden'}</span>
                      {album.featured && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-0.5 text-[#5e4b3a]">
                            <Star className="w-3 h-3 fill-current" /> Featured
                          </span>
                        </>
                      )}
                    </div>
                    <h3 className="font-serif-display text-xl font-medium text-[#26221e] truncate">
                      {album.title}
                    </h3>
                    {album.description && (
                      <p className="text-xs text-[#655d54] line-clamp-2">{album.description}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setEditingAlbum({ ...album })}
                      className="inline-flex items-center gap-1 text-[#26221e] hover:text-[#5e4b3a] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" /> Edit
                    </button>
                    <label className="inline-flex items-center gap-1 text-[#26221e] hover:text-[#5e4b3a] cursor-pointer">
                      <ImageIcon className="w-3.5 h-3.5" /> Cover
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleReplaceCover(album, file);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={syncingAlbumId !== null}
                      onClick={() => handleSyncFromDrive(album)}
                      className="inline-flex items-center gap-1 text-[#5e4b3a] font-medium hover:text-[#26221e] disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${syncingAlbumId === album.id ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {syncingAlbumId === album.id ? syncStatus || 'Syncing...' : 'Sync from Drive'}
                      </span>
                    </button>
                    <ShareActions
                      path={`/albums/${encodeURIComponent(album.id)}`}
                      shareText={`Browse "${album.title}" on ${familyName}:`}
                      variant="subtle"
                      label="Share link"
                    />
                    {confirmDeleteId === album.id ? (
                      <span className="inline-flex items-center gap-2 ml-auto">
                        <button
                          type="button"
                          onClick={() => handleDelete(album)}
                          className="text-[#7a2e22] font-semibold cursor-pointer"
                        >
                          Delete from Drive &amp; Gallery
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="text-[#655d54] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(album.id)}
                        className="inline-flex items-center gap-1 text-[#887f74] hover:text-[#7a2e22] ml-auto cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Edit Album Modal */}
      {editingAlbum && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-2xl p-6 space-y-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-serif-display text-2xl text-[#26221e]">Edit Album</h3>
              <button
                type="button"
                onClick={() => setEditingAlbum(null)}
                className="p-1 text-[#655d54] hover:text-[#26221e] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <label className="block space-y-1 text-sm">
                <span className="font-medium">Title</span>
                <input
                  type="text"
                  maxLength={FIELD_LIMITS.albumTitle}
                  value={editingAlbum.title}
                  onChange={(e) => setEditingAlbum({ ...editingAlbum, title: e.target.value })}
                  className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="font-medium">Description</span>
                <textarea
                  rows={3}
                  maxLength={FIELD_LIMITS.albumDescription}
                  value={editingAlbum.description}
                  onChange={(e) =>
                    setEditingAlbum({ ...editingAlbum, description: e.target.value })
                  }
                  className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg resize-none"
                />
              </label>
              <div className="grid grid-cols-2 gap-4 text-sm">
                <label className="space-y-1">
                  <span className="font-medium">Category</span>
                  <select
                    value={editingAlbum.category}
                    onChange={(e) =>
                      setEditingAlbum({
                        ...editingAlbum,
                        category: e.target.value as AlbumCategory,
                      })
                    }
                    className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                  >
                    {ALBUM_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-medium">Visibility</span>
                  <select
                    value={editingAlbum.visibility}
                    onChange={(e) =>
                      setEditingAlbum({
                        ...editingAlbum,
                        visibility: e.target.value as Visibility,
                      })
                    }
                    className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                  >
                    <option value="public">Public</option>
                    <option value="hidden">Hidden</option>
                  </select>
                </label>
              </div>
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingAlbum.featured}
                  onChange={(e) =>
                    setEditingAlbum({ ...editingAlbum, featured: e.target.checked })
                  }
                  className="accent-[#5e4b3a]"
                />
                <span>Feature on homepage</span>
              </label>
            </div>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setEditingAlbum(null)}
                className="px-4 py-2 text-sm text-[#655d54] bg-[#f2ede5] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                className="px-5 py-2 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// =========================================================================
// 3. Photos & Videos Organizer (Captions, Move, Set Cover, Delete)
// =========================================================================

function MediaSection({
  albums,
  media,
  onDriveAuthFailure,
  onChanged,
  showNotice,
}: {
  albums: Album[];
  media: MediaItem[];
  onDriveAuthFailure: () => void;
  onChanged: () => Promise<void>;
  showNotice: (type: 'success' | 'error', text: string) => void;
}) {
  const [albumFilter, setAlbumFilter] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState<number>(60);
  const [editing, setEditing] = useState<MediaItem | null>(null);
  const [targetAlbumId, setTargetAlbumId] = useState<string>('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = useMemo(
    () => (albumFilter === 'all' ? media : media.filter((m) => m.albumId === albumFilter)),
    [media, albumFilter]
  );

  useEffect(() => {
    setVisibleLimit(60);
  }, [albumFilter]);

  const openEditor = (item: MediaItem) => {
    setEditing({ ...item });
    setTargetAlbumId(item.albumId);
  };

  const handleSave = async () => {
    if (!editing) return;
    try {
      await updateMediaDetails(editing.id, {
        title: editing.title,
        caption: editing.caption,
        takenDate: editing.takenDate,
        visibility: editing.visibility,
      });
      if (targetAlbumId && targetAlbumId !== editing.albumId) {
        const dest = albums.find((a) => a.id === targetAlbumId);
        const orig = albums.find((a) => a.id === editing.albumId);
        if (dest) {
          await moveMediaToAlbum(editing, dest, orig?.photoCount ?? 0);
        }
      }
      setEditing(null);
      await onChanged();
      showNotice('success', 'Memory updated.');
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  const handleSetCover = async (item: MediaItem) => {
    const album = albums.find((a) => a.id === item.albumId);
    if (!album) return;
    try {
      await setAlbumCoverFromMedia(album, item);
      await onChanged();
      showNotice('success', `Set as cover for "${album.title}".`);
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  const handleDelete = async (item: MediaItem) => {
    const album = albums.find((a) => a.id === item.albumId);
    try {
      await deleteMediaItem(item, album?.photoCount ?? 0);
      setConfirmDeleteId(null);
      await onChanged();
      showNotice('success', 'Memory deleted.');
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-serif-display text-2xl text-[#26221e]">
          Manage Photos & Videos ({filtered.length})
        </h2>
        <select
          value={albumFilter}
          onChange={(e) => setAlbumFilter(e.target.value)}
          className="px-3.5 py-2 text-sm bg-white border border-[#e4ddd2] rounded-lg"
        >
          <option value="all">All Albums</option>
          {albums.map((a) => (
            <option key={a.id} value={a.id}>
              {a.title} ({a.photoCount})
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-[#e4ddd2] bg-white p-12 text-center text-sm text-[#655d54]">
          No photos or videos in this view yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {filtered.slice(0, visibleLimit).map((item) => (
            <div
              key={item.id}
              className="bg-white border border-[#e4ddd2] rounded-2xl overflow-hidden flex flex-col"
            >
              <div className="relative aspect-[4/3] bg-[#efe9df]">
                {item.type === 'video' ? (
                  <>
                    {item.thumbUrl ? (
                      <SafeImage
                        src={item.thumbUrl}
                        alt={item.title || item.albumTitle}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <video src={`${item.url}#t=0.5`} muted preload="metadata" playsInline className="w-full h-full object-cover" />
                    )}
                    <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                      <Play className="w-6 h-6 text-white fill-current" />
                    </div>
                  </>
                ) : (
                  <SafeImage
                    src={item.thumbUrl || item.url}
                    alt={item.title || item.albumTitle}
                    className="w-full h-full object-cover"
                  />
                )}
              </div>

              <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs text-[#887f74] tabular-nums truncate">
                    {item.albumTitle} · {item.visibility === 'public' ? 'Public' : 'Hidden'}
                  </p>
                  <p className="text-sm font-medium text-[#26221e] truncate">
                    {item.title || item.caption || 'Untitled memory'}
                  </p>
                  {formatMemoryDate(item) && (
                    <p className="text-xs text-[#887f74] tabular-nums">{formatMemoryDate(item)}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs pt-2 border-t border-[#efe9df]">
                  <button
                    type="button"
                    onClick={() => openEditor(item)}
                    className="inline-flex items-center gap-1 text-[#26221e] hover:text-[#5e4b3a] cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> Edit
                  </button>
                  {(item.type === 'photo' || Boolean(item.thumbUrl)) && (
                    <button
                      type="button"
                      onClick={() => handleSetCover(item)}
                      className="inline-flex items-center gap-1 text-[#26221e] hover:text-[#5e4b3a] cursor-pointer"
                    >
                      <Star className="w-3.5 h-3.5" /> Cover
                    </button>
                  )}
                  {confirmDeleteId === item.id ? (
                    <span className="inline-flex items-center gap-1.5 ml-auto">
                      <button
                        type="button"
                        onClick={() => handleDelete(item)}
                        className="text-[#7a2e22] font-semibold cursor-pointer"
                      >
                        Delete from Drive
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="text-[#655d54] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(item.id)}
                      className="inline-flex items-center gap-1 text-[#887f74] hover:text-[#7a2e22] ml-auto cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {filtered.length > visibleLimit && (
        <div className="text-center pt-2">
          <button
            type="button"
            onClick={() => setVisibleLimit((n) => n + 60)}
            className="px-5 py-2.5 text-sm font-medium text-[#26221e] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg cursor-pointer"
          >
            Load More ({(filtered.length - visibleLimit).toLocaleString()} remaining)
          </button>
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-2xl p-6 space-y-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-serif-display text-2xl text-[#26221e]">Edit Memory</h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="p-1 text-[#655d54] hover:text-[#26221e] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4 text-sm">
              <label className="block space-y-1">
                <span className="font-medium">Title</span>
                <input
                  type="text"
                  maxLength={FIELD_LIMITS.mediaTitle}
                  value={editing.title}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                  className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium">Caption</span>
                <textarea
                  rows={3}
                  maxLength={FIELD_LIMITS.mediaCaption}
                  value={editing.caption}
                  onChange={(e) => setEditing({ ...editing, caption: e.target.value })}
                  className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg resize-none"
                />
              </label>
              <div className="grid grid-cols-2 gap-4">
                <label className="space-y-1">
                  <span className="font-medium">Date Taken</span>
                  <input
                    type="date"
                    value={editing.takenDate}
                    onChange={(e) => setEditing({ ...editing, takenDate: e.target.value })}
                    className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium">Visibility</span>
                  <select
                    value={editing.visibility}
                    onChange={(e) =>
                      setEditing({ ...editing, visibility: e.target.value as Visibility })
                    }
                    className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                  >
                    <option value="public">Public</option>
                    <option value="hidden">Hidden</option>
                  </select>
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-medium">Move to Album</span>
                <select
                  value={targetAlbumId}
                  onChange={(e) => setTargetAlbumId(e.target.value)}
                  className="w-full px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
                >
                  {albums.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title} ({a.category})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="px-4 py-2 text-sm text-[#655d54] bg-[#f2ede5] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="px-5 py-2 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// =========================================================================
// 4. Site Settings, Hero Cover & Family Sharing
// =========================================================================

function SiteSettingsSection({
  settings,
  admins,
  isBootstrappedOwner,
  onDriveAuthFailure,
  onSettingsUpdated,
  onAdminsChanged,
  showNotice,
}: {
  settings: SiteSettings;
  admins: AdminUser[];
  isBootstrappedOwner: boolean;
  onDriveAuthFailure: () => void;
  onSettingsUpdated: (next: SiteSettings) => void;
  onAdminsChanged: () => Promise<void>;
  showNotice: (type: 'success' | 'error', text: string) => void;
}) {
  const [form, setForm] = useState<SiteSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [coverPct, setCoverPct] = useState(0);

  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await saveSiteSettings(form);
      onSettingsUpdated(form);
      showNotice('success', 'Gallery settings saved.');
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCoverUpload = async (file: File) => {
    setUploadingCover(true);
    setCoverPct(0);
    try {
      const oldPath = form.coverStoragePath;
      const uploaded = await uploadHeroCoverPhoto(file, setCoverPct);
      const next = {
        ...form,
        coverPhotoUrl: uploaded.url,
        coverStoragePath: uploaded.storagePath,
      };
      await saveSiteSettings(next);
      if (oldPath) await deleteHeroCoverStorage(oldPath);
      setForm(next);
      onSettingsUpdated(next);
      showNotice('success', 'Hero cover photo updated.');
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    } finally {
      setUploadingCover(false);
    }
  };

  const handleResetCover = async () => {
    try {
      const oldPath = form.coverStoragePath;
      const next = { ...form, coverPhotoUrl: '', coverStoragePath: '' };
      await saveSiteSettings(next);
      if (oldPath) await deleteHeroCoverStorage(oldPath);
      setForm(next);
      onSettingsUpdated(next);
      showNotice('success', 'Reverted to default hero cover.');
    } catch (err) {
      if (err instanceof DriveAuthError) onDriveAuthFailure();
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAdminUid.trim() || !newAdminEmail.trim()) return;
    try {
      await addCoAdmin({
        uid: newAdminUid,
        email: newAdminEmail,
        displayName: newAdminName,
      });
      setNewAdminUid('');
      setNewAdminEmail('');
      setNewAdminName('');
      await onAdminsChanged();
      showNotice('success', 'Co-admin added.');
    } catch (err) {
      showNotice('error', getReadableErrorMessage(err));
    }
  };

  return (
    <div className="space-y-8 max-w-3xl">
      {/* Share permanent gallery link */}
      <div className="bg-white border border-[#e4ddd2] rounded-2xl p-6 space-y-3">
        <h2 className="font-serif-display text-2xl text-[#26221e]">Share Gallery Link</h2>
        <p className="text-sm text-[#655d54]">
          Share this single permanent URL with family members. Visitors open the gallery immediately with no login required.
        </p>
        <ShareActions
          path="/"
          shareText={`Open ${settings.familyName} to see our latest family photos and albums:`}
          label="Copy gallery URL"
        />
      </div>

      {/* Hero cover photo */}
      <div className="bg-white border border-[#e4ddd2] rounded-2xl p-6 space-y-4">
        <h2 className="font-serif-display text-2xl text-[#26221e]">Homepage Cover Photo</h2>
        <div className="aspect-[16/9] w-full overflow-hidden rounded-xl bg-[#efe9df]">
          <SafeImage
            src={form.coverPhotoUrl || DEFAULT_HERO_COVER}
            alt="Homepage hero cover"
            className="w-full h-full object-cover"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg cursor-pointer">
            <Upload className="w-4 h-4" />
            <span>{uploadingCover ? `Uploading ${coverPct}%` : 'Upload Cover Photo'}</span>
            <input
              type="file"
              accept="image/*"
              disabled={uploadingCover}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleCoverUpload(file);
                e.target.value = '';
              }}
              className="hidden"
            />
          </label>
          {form.coverPhotoUrl && (
            <button
              type="button"
              onClick={handleResetCover}
              className="px-4 py-2 text-sm text-[#655d54] bg-[#f2ede5] hover:bg-[#e7dfd3] rounded-lg cursor-pointer"
            >
              Reset to Default
            </button>
          )}
        </div>
      </div>

      {/* Gallery text settings */}
      <form
        onSubmit={handleSave}
        className="bg-white border border-[#e4ddd2] rounded-2xl p-6 space-y-5"
      >
        <h2 className="font-serif-display text-2xl text-[#26221e]">Family Details & Welcome Text</h2>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">Family Gallery Title</span>
          <input
            type="text"
            required
            maxLength={FIELD_LIMITS.familyName}
            value={form.familyName}
            onChange={(e) => setForm({ ...form, familyName: e.target.value })}
            className="w-full px-3.5 py-2.5 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
          />
        </label>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">Hero Heading</span>
          <input
            type="text"
            required
            maxLength={FIELD_LIMITS.heroHeading}
            value={form.heroHeading}
            onChange={(e) => setForm({ ...form, heroHeading: e.target.value })}
            className="w-full px-3.5 py-2.5 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
          />
        </label>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">Hero Subtitle</span>
          <input
            type="text"
            required
            maxLength={FIELD_LIMITS.heroSubtitle}
            value={form.heroSubtitle}
            onChange={(e) => setForm({ ...form, heroSubtitle: e.target.value })}
            className="w-full px-3.5 py-2.5 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
          />
        </label>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">Welcome Message</span>
          <textarea
            rows={3}
            required
            maxLength={FIELD_LIMITS.welcomeMessage}
            value={form.welcomeMessage}
            onChange={(e) => setForm({ ...form, welcomeMessage: e.target.value })}
            className="w-full px-3.5 py-2.5 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg resize-none"
          />
        </label>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">About Page Heading</span>
          <input
            type="text"
            required
            maxLength={FIELD_LIMITS.aboutTitle}
            value={form.aboutTitle}
            onChange={(e) => setForm({ ...form, aboutTitle: e.target.value })}
            className="w-full px-3.5 py-2.5 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
          />
        </label>

        <label className="block space-y-1.5 text-sm">
          <span className="font-medium">About Our Family Story</span>
          <textarea
            rows={5}
            required
            maxLength={FIELD_LIMITS.aboutStory}
            value={form.aboutStory}
            onChange={(e) => setForm({ ...form, aboutStory: e.target.value })}
            className="w-full px-3.5 py-2.5 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
          />
        </label>

        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
      </form>

      {/* Co-Admin Access (owner only) */}
      {isBootstrappedOwner && (
        <div className="bg-white border border-[#e4ddd2] rounded-2xl p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="font-serif-display text-2xl text-[#26221e]">Authorized Admins</h2>
            <p className="text-sm text-[#655d54]">
              Primary owner: <span className="text-[#26221e]">{BOOTSTRAPPED_ADMIN_EMAIL}</span>. Add another family member&apos;s Firebase UID if you want them to help manage Firestore metadata.
            </p>
          </div>

          {admins.length > 0 && (
            <div className="divide-y divide-[#efe9df] text-sm">
              {admins.map((a) => (
                <div key={a.uid} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-[#26221e] truncate">{a.displayName}</p>
                    <p className="text-xs text-[#655d54] truncate">
                      {a.email} · {a.uid}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await removeCoAdmin(a.uid);
                      await onAdminsChanged();
                      showNotice('success', 'Co-admin removed.');
                    }}
                    className="text-xs text-[#887f74] hover:text-[#7a2e22] shrink-0 cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleAddAdmin} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
            <input
              type="text"
              placeholder="Firebase UID"
              value={newAdminUid}
              onChange={(e) => setNewAdminUid(e.target.value)}
              className="px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
            />
            <input
              type="email"
              placeholder="Email address"
              value={newAdminEmail}
              onChange={(e) => setNewAdminEmail(e.target.value)}
              className="px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
            />
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Name"
                value={newAdminName}
                onChange={(e) => setNewAdminName(e.target.value)}
                className="flex-1 min-w-0 px-3 py-2 bg-[#faf8f4] border border-[#e4ddd2] rounded-lg"
              />
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-[#faf8f4] bg-[#5e4b3a] rounded-lg whitespace-nowrap cursor-pointer"
              >
                Add
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

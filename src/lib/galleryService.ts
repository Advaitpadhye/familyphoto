import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import {
  deleteFileFromDrive,
  DriveAuthError,
  ensureAlbumFolder,
  ensureRootFolder,
  extractDriveFileId,
  getDriveImageUrl,
  getDriveVideoPreviewUrl,
  listFilesInDriveFolder,
  uploadFileToDrive,
} from './driveStorage';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  getCachedDriveAccessToken,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  ALBUM_CATEGORIES,
  DEFAULT_SITE_SETTINGS,
  FIELD_LIMITS,
  type AdminUser,
  type Album,
  type AlbumCategory,
  type MediaItem,
  type MediaType,
  type SiteSettings,
  type Visibility,
} from '../types/gallery';

function requireDriveToken(): string {
  const token = getCachedDriveAccessToken();
  if (!token) {
    throw new DriveAuthError(
      'Please click "Connect Google Drive" before uploading or deleting files.'
    );
  }
  return token;
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  return null;
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'item';
}

function generateId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `${sanitizeId(prefix)}_${Date.now()}_${rand}`;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

function clampText(val: string, maxLen: number): string {
  return val.trim().slice(0, maxLen);
}

function mapAlbumDoc(id: string, data: Record<string, unknown>): Album {
  const categoryRaw = typeof data.category === 'string' ? data.category : 'Other Memories';
  const category: AlbumCategory = (ALBUM_CATEGORIES as readonly string[]).includes(categoryRaw)
    ? (categoryRaw as AlbumCategory)
    : 'Other Memories';
  return {
    id,
    title: typeof data.title === 'string' ? data.title : 'Untitled Album',
    description: typeof data.description === 'string' ? data.description : '',
    category,
    coverUrl: typeof data.coverUrl === 'string' ? data.coverUrl : '',
    coverThumbUrl: typeof data.coverThumbUrl === 'string' ? data.coverThumbUrl : '',
    coverStoragePath: typeof data.coverStoragePath === 'string' ? data.coverStoragePath : '',
    photoCount: typeof data.photoCount === 'number' ? data.photoCount : 0,
    featured: Boolean(data.featured),
    visibility: data.visibility === 'hidden' ? 'hidden' : 'public',
    createdBy: typeof data.createdBy === 'string' ? data.createdBy : '',
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  };
}

function mapMediaDoc(id: string, data: Record<string, unknown>): MediaItem {
  const categoryRaw = typeof data.category === 'string' ? data.category : 'Other Memories';
  const category: AlbumCategory = (ALBUM_CATEGORIES as readonly string[]).includes(categoryRaw)
    ? (categoryRaw as AlbumCategory)
    : 'Other Memories';
  const type: MediaType = data.type === 'video' ? 'video' : 'photo';
  return {
    id,
    albumId: typeof data.albumId === 'string' ? data.albumId : '',
    albumTitle: typeof data.albumTitle === 'string' ? data.albumTitle : 'Family Album',
    category,
    type,
    title: typeof data.title === 'string' ? data.title : '',
    caption: typeof data.caption === 'string' ? data.caption : '',
    takenDate: typeof data.takenDate === 'string' ? data.takenDate : '',
    url: typeof data.url === 'string' ? data.url : '',
    thumbUrl: typeof data.thumbUrl === 'string' ? data.thumbUrl : '',
    storagePath: typeof data.storagePath === 'string' ? data.storagePath : '',
    thumbStoragePath: typeof data.thumbStoragePath === 'string' ? data.thumbStoragePath : '',
    contentType: typeof data.contentType === 'string' ? data.contentType : 'image/jpeg',
    sizeBytes: typeof data.sizeBytes === 'number' ? data.sizeBytes : 0,
    width: typeof data.width === 'number' ? data.width : 0,
    height: typeof data.height === 'number' ? data.height : 0,
    visibility: data.visibility === 'hidden' ? 'hidden' : 'public',
    uploadedBy: typeof data.uploadedBy === 'string' ? data.uploadedBy : '',
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  };
}

function sortByCreatedDesc<T extends { createdAt: Date | null }>(items: T[]): T[] {
  return [...items].sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
}

// =========================================================================
// Client-side image optimization & video poster frame capture
// =========================================================================

interface ImagePrepResult {
  width: number;
  height: number;
  thumbnailBlob: Blob | null;
  optimizedBlob?: Blob | null;
  optimizedContentType?: string;
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
  });
}

// Limit simultaneous full-resolution DSLR image decodes so laptops/phones never thrash RAM
let activeImageDecodes = 0;
const decodeWaiters: Array<() => void> = [];
const MAX_CONCURRENT_DECODES = 3;

async function withDecodeSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeImageDecodes >= MAX_CONCURRENT_DECODES) {
    await new Promise<void>((resolve) => decodeWaiters.push(resolve));
  }
  activeImageDecodes += 1;
  try {
    return await fn();
  } finally {
    activeImageDecodes -= 1;
    const next = decodeWaiters.shift();
    if (next) next();
  }
}

async function prepareImageForDrive(
  file: File,
  optimizeFull = false,
  maxFullDimension = 1600,
  jpegQuality = 0.78
): Promise<ImagePrepResult> {
  if (!file.type.startsWith('image/')) {
    return { width: 0, height: 0, thumbnailBlob: null, optimizedBlob: null };
  }
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') {
    return { width: 0, height: 0, thumbnailBlob: null, optimizedBlob: null };
  }
  if (!optimizeFull) {
    return { width: 0, height: 0, thumbnailBlob: null, optimizedBlob: null };
  }

  return withDecodeSlot(async () => {
    // Fast off-main-thread decode when supported (Chrome/Edge/Firefox/modern Safari)
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        const width = bitmap.width || 0;
        const height = bitmap.height || 0;
        const maxDim = Math.max(width, height);
        const shouldOptimize = maxDim > maxFullDimension || file.size > 450 * 1024;

        if (!shouldOptimize || width === 0 || height === 0) {
          bitmap.close();
          return { width, height, thumbnailBlob: null, optimizedBlob: null };
        }

        const scale = Math.min(1, maxFullDimension / maxDim);
        const finalW = Math.max(1, Math.round(width * scale));
        const finalH = Math.max(1, Math.round(height * scale));
        let candidateFull: Blob | null = null;

        if (typeof OffscreenCanvas !== 'undefined') {
          const off = new OffscreenCanvas(finalW, finalH);
          const ctx = off.getContext('2d');
          if (ctx) {
            ctx.drawImage(bitmap, 0, 0, finalW, finalH);
            candidateFull = await off.convertToBlob({ type: 'image/jpeg', quality: jpegQuality });
          }
        } else {
          const canvas = document.createElement('canvas');
          canvas.width = finalW;
          canvas.height = finalH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(bitmap, 0, 0, finalW, finalH);
            candidateFull = await canvasToJpegBlob(canvas, jpegQuality);
          }
        }
        bitmap.close();

        const useOptimized = Boolean(
          candidateFull && candidateFull.size > 0 && candidateFull.size < file.size * 0.92
        );
        return {
          width: useOptimized ? finalW : width,
          height: useOptimized ? finalH : height,
          thumbnailBlob: null,
          optimizedBlob: useOptimized ? candidateFull : null,
          optimizedContentType: useOptimized ? 'image/jpeg' : undefined,
        };
      } catch {
        // Fall through to HTMLImageElement decoder
      }
    }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      const width = img.naturalWidth || 0;
      const height = img.naturalHeight || 0;
      const maxDim = Math.max(width, height);
      const shouldOptimizeFull =
        optimizeFull && width > 0 && height > 0 && (maxDim > maxFullDimension || file.size > 700 * 1024);

      if (!shouldOptimizeFull) {
        URL.revokeObjectURL(objectUrl);
        resolve({ width, height, thumbnailBlob: null, optimizedBlob: null });
        return;
      }

      const fullScale = Math.min(1, maxFullDimension / maxDim);
      const finalW = Math.max(1, Math.round(width * fullScale));
      const finalH = Math.max(1, Math.round(height * fullScale));
      const canvas = document.createElement('canvas');
      canvas.width = finalW;
      canvas.height = finalH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(objectUrl);
        resolve({ width, height, thumbnailBlob: null, optimizedBlob: null });
        return;
      }

      ctx.drawImage(img, 0, 0, finalW, finalH);
      const candidateFull = await canvasToJpegBlob(canvas, jpegQuality);
      URL.revokeObjectURL(objectUrl);

      const useOptimized = Boolean(candidateFull && candidateFull.size < file.size * 0.92);
      resolve({
        width: useOptimized ? finalW : width,
        height: useOptimized ? finalH : height,
        thumbnailBlob: null,
        optimizedBlob: useOptimized ? candidateFull : null,
        optimizedContentType: useOptimized ? 'image/jpeg' : undefined,
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve({ width: 0, height: 0, thumbnailBlob: null, optimizedBlob: null });
    };
    img.src = objectUrl;
  });
  });
}

async function prepareVideoThumbnail(file: File, maxDimension = 640): Promise<ImagePrepResult> {
  if (!file.type.startsWith('video/')) {
    return { width: 0, height: 0, thumbnailBlob: null };
  }
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    let settled = false;
    const finish = (result: ImagePrepResult) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };

    const timeoutId = window.setTimeout(() => {
      finish({ width: video.videoWidth || 0, height: video.videoHeight || 0, thumbnailBlob: null });
    }, 3500);

    const captureFrame = () => {
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      if (width === 0 || height === 0) {
        finish({ width, height, thumbnailBlob: null });
        return;
      }
      const scale = Math.min(1, maxDimension / Math.max(width, height));
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        finish({ width, height, thumbnailBlob: null });
        return;
      }
      try {
        ctx.drawImage(video, 0, 0, targetW, targetH);
        canvas.toBlob(
          (blob) => finish({ width, height, thumbnailBlob: blob }),
          'image/jpeg',
          0.78
        );
      } catch {
        finish({ width, height, thumbnailBlob: null });
      }
    };

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const targetTime = duration > 0.2 ? Math.min(0.6, duration * 0.15) : 0;
      if (targetTime > 0) {
        video.currentTime = targetTime;
      } else {
        captureFrame();
      }
    };

    video.onseeked = captureFrame;
    video.onerror = () => finish({ width: 0, height: 0, thumbnailBlob: null });
    video.src = objectUrl;
  });
}

async function safeDeleteDriveAsset(token: string | null, storagePath: string): Promise<void> {
  if (!token || !extractDriveFileId(storagePath)) return;
  try {
    await deleteFileFromDrive(token, storagePath);
  } catch (err) {
    if (err instanceof DriveAuthError) throw err;
    console.warn('Could not delete Google Drive file:', storagePath, err);
  }
}

// =========================================================================
// Admin authorization helper
// =========================================================================

export async function checkIsAuthorizedAdmin(
  uid: string,
  email: string | null,
  emailVerified: boolean
): Promise<boolean> {
  if (!emailVerified) return false;
  if (email && email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch {
    return false;
  }
}

// =========================================================================
// Public Read-Only Queries (No Login Required)
// =========================================================================

export async function fetchSiteSettings(): Promise<SiteSettings> {
  const path = 'settings/site';
  try {
    const snap = await getDoc(doc(db, 'settings', 'site'));
    if (!snap.exists()) return DEFAULT_SITE_SETTINGS;
    const data = snap.data();
    return {
      familyName: typeof data.familyName === 'string' ? data.familyName : DEFAULT_SITE_SETTINGS.familyName,
      heroHeading: typeof data.heroHeading === 'string' ? data.heroHeading : DEFAULT_SITE_SETTINGS.heroHeading,
      heroSubtitle: typeof data.heroSubtitle === 'string' ? data.heroSubtitle : DEFAULT_SITE_SETTINGS.heroSubtitle,
      welcomeMessage:
        typeof data.welcomeMessage === 'string' ? data.welcomeMessage : DEFAULT_SITE_SETTINGS.welcomeMessage,
      aboutTitle: typeof data.aboutTitle === 'string' ? data.aboutTitle : DEFAULT_SITE_SETTINGS.aboutTitle,
      aboutStory: typeof data.aboutStory === 'string' ? data.aboutStory : DEFAULT_SITE_SETTINGS.aboutStory,
      coverPhotoUrl: typeof data.coverPhotoUrl === 'string' ? data.coverPhotoUrl : '',
      coverStoragePath: typeof data.coverStoragePath === 'string' ? data.coverStoragePath : '',
      updatedAt: toDate(data.updatedAt),
      updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : undefined,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes('missing or insufficient permissions')) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    return DEFAULT_SITE_SETTINGS;
  }
}

export async function fetchPublicAlbums(): Promise<Album[]> {
  const path = 'albums';
  try {
    const q = query(collection(db, path), where('visibility', '==', 'public'), limit(150));
    const snap = await getDocs(q);
    return sortByCreatedDesc(snap.docs.map((d) => mapAlbumDoc(d.id, d.data())));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchPublicMedia(maxCount = 24): Promise<MediaItem[]> {
  const path = 'media';
  try {
    const pageSize = Math.min(1000, Math.max(1, maxCount));
    const results: MediaItem[] = [];
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;

    while (results.length < maxCount) {
      const remaining = Math.min(pageSize, maxCount - results.length);
      const q: Query<DocumentData> = lastDoc
        ? query(collection(db, path), where('visibility', '==', 'public'), startAfter(lastDoc), limit(remaining))
        : query(collection(db, path), where('visibility', '==', 'public'), limit(remaining));
      const snap: QuerySnapshot<DocumentData> = await getDocs(q);
      if (snap.empty) break;
      for (const d of snap.docs) {
        results.push(mapMediaDoc(d.id, d.data()));
      }
      if (snap.docs.length < remaining) break;
      lastDoc = snap.docs[snap.docs.length - 1];
    }

    return sortByCreatedDesc(results);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

// =========================================================================
// Compact Per-Album Shard Index (1 Firestore read serves up to 1,000 items)
// =========================================================================

export const ALBUM_SHARD_SIZE = 1000;

export interface AlbumPageEntry {
  i: string; // Google Drive fileId
  t?: string; // optional title
  d?: string; // optional takenDate (YYYY-MM-DD)
  w?: number; // width
  h?: number; // height
  ty?: 0 | 1; // 0 = photo, 1 = video
  pt?: string; // optional video poster Drive fileId
  s?: number; // sizeBytes
  c?: number; // createdAt epoch ms
}

export function albumPageDocId(albumId: string, pageIndex: number): string {
  return `${albumId}_p${pageIndex}`;
}

function mediaItemToShardEntry(item: MediaItem): AlbumPageEntry | null {
  const fileId = extractDriveFileId(item.storagePath);
  if (!fileId) return null;
  const entry: AlbumPageEntry = { i: fileId };
  const cleanTitle = item.title.trim().slice(0, 80);
  if (cleanTitle) entry.t = cleanTitle;
  if (item.takenDate) entry.d = item.takenDate.slice(0, 20);
  if (item.width > 0) entry.w = Math.round(item.width);
  if (item.height > 0) entry.h = Math.round(item.height);
  if (item.type === 'video') entry.ty = 1;
  const posterId = extractDriveFileId(item.thumbStoragePath);
  if (posterId) entry.pt = posterId;
  if (item.sizeBytes > 0) entry.s = Math.round(item.sizeBytes);
  if (item.createdAt) entry.c = item.createdAt.getTime();
  return entry;
}

function expandShardEntry(
  entry: AlbumPageEntry,
  album: Album,
  pageIndex: number,
  idx: number,
  pageVisibility: Visibility
): MediaItem {
  const isVideo = entry.ty === 1;
  const url = isVideo ? getDriveVideoPreviewUrl(entry.i) : getDriveImageUrl(entry.i, 'full');
  const thumbUrl = isVideo
    ? entry.pt
      ? getDriveImageUrl(entry.pt, 'thumb')
      : ''
    : getDriveImageUrl(entry.i, 'thumb');
  const createdAt = typeof entry.c === 'number' && entry.c > 0 ? new Date(entry.c) : null;
  return {
    id: `sh_${album.id}_p${pageIndex}_${idx}_${entry.i.slice(0, 8)}`,
    albumId: album.id,
    albumTitle: album.title,
    category: album.category,
    type: isVideo ? 'video' : 'photo',
    title: typeof entry.t === 'string' ? entry.t : '',
    caption: '',
    takenDate: typeof entry.d === 'string' ? entry.d : '',
    url,
    thumbUrl,
    storagePath: `gdrive:${entry.i}`,
    thumbStoragePath: entry.pt ? `gdrive:${entry.pt}` : '',
    contentType: isVideo ? 'video/mp4' : 'image/jpeg',
    sizeBytes: typeof entry.s === 'number' ? entry.s : 0,
    width: typeof entry.w === 'number' ? entry.w : 0,
    height: typeof entry.h === 'number' ? entry.h : 0,
    visibility: pageVisibility,
    uploadedBy: album.createdBy,
    createdAt,
    updatedAt: createdAt,
  };
}

const albumPageMemoryCache = new Map<
  string,
  { items: MediaItem[]; exists: boolean; rawCount: number; cachedAt: number }
>();
const ALBUM_PAGE_CACHE_TTL_MS = 10 * 60 * 1000;

export function clearAlbumPageCache(albumId?: string): void {
  if (!albumId) {
    albumPageMemoryCache.clear();
    return;
  }
  const prefix = `${albumId}_p`;
  for (const key of albumPageMemoryCache.keys()) {
    if (key.startsWith(prefix)) albumPageMemoryCache.delete(key);
  }
}

export async function fetchAlbumPage(
  album: Album,
  pageIndex: number
): Promise<{ items: MediaItem[]; exists: boolean; rawCount: number; quotaError?: boolean }> {
  const pageId = albumPageDocId(album.id, pageIndex);
  const cached = albumPageMemoryCache.get(pageId);
  if (cached && cached.exists && Date.now() - cached.cachedAt < ALBUM_PAGE_CACHE_TTL_MS) {
    return { items: cached.items, exists: cached.exists, rawCount: cached.rawCount };
  }
  try {
    const snap = await getDoc(doc(db, 'albumPages', pageId));
    if (!snap.exists()) {
      // Do NOT cache missing pages so newly synced/uploaded shards appear immediately
      return { items: [], exists: false, rawCount: 0 };
    }
    const data = snap.data();
    const rawItems = Array.isArray(data.items) ? (data.items as AlbumPageEntry[]) : [];
    const vis: Visibility = data.visibility === 'hidden' ? 'hidden' : 'public';
    const items = rawItems
      .filter((entry) => entry && typeof entry.i === 'string' && entry.i.length > 0)
      .map((entry, idx) => expandShardEntry(entry, album, pageIndex, idx, vis));
    const result = { items, exists: true, rawCount: rawItems.length };
    albumPageMemoryCache.set(pageId, { ...result, cachedAt: Date.now() });
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    if (lower.includes('quota exceeded') || lower.includes('resource-exhausted')) {
      return { items: [], exists: false, rawCount: 0, quotaError: true };
    }
    if (lower.includes('missing or insufficient permissions')) {
      return { items: [], exists: false, rawCount: 0 };
    }
    console.warn(`Could not read album page ${pageId}:`, err);
    return { items: [], exists: false, rawCount: 0 };
  }
}

export async function appendItemsToAlbumShards(
  album: Album,
  newItems: MediaItem[],
  startPageHint = 0
): Promise<number> {
  const uid = auth.currentUser?.uid;
  if (!uid || newItems.length === 0) return startPageHint;

  // Never place hidden individual uploads into a public shard
  const eligible =
    album.visibility === 'public'
      ? newItems.filter((m) => m.visibility === 'public')
      : newItems;
  const entries = eligible
    .map(mediaItemToShardEntry)
    .filter((e): e is AlbumPageEntry => e !== null);
  if (entries.length === 0) return startPageHint;

  const seenIds = new Set<string>();
  const dedupedNew: AlbumPageEntry[] = [];
  for (const e of entries) {
    if (!seenIds.has(e.i)) {
      seenIds.add(e.i);
      dedupedNew.push(e);
    }
  }

  let pageIndex = Math.max(0, Math.floor(startPageHint));
  let queue = [...dedupedNew];

  while (queue.length > 0 && pageIndex <= 500) {
    const pageId = albumPageDocId(album.id, pageIndex);
    const ref = doc(db, 'albumPages', pageId);
    const snap = await getDoc(ref);
    const existing: AlbumPageEntry[] = snap.exists() && Array.isArray(snap.data().items)
      ? (snap.data().items as AlbumPageEntry[])
      : [];

    if (existing.length >= ALBUM_SHARD_SIZE) {
      pageIndex += 1;
      continue;
    }

    const existingIds = new Set(existing.map((e) => e.i));
    const freshForPage: AlbumPageEntry[] = [];
    const remaining: AlbumPageEntry[] = [];
    const capacity = ALBUM_SHARD_SIZE - existing.length;

    for (const item of queue) {
      if (existingIds.has(item.i)) continue;
      if (freshForPage.length < capacity) {
        freshForPage.push(item);
      } else {
        remaining.push(item);
      }
    }

    if (freshForPage.length > 0) {
      const merged = [...existing, ...freshForPage];
      try {
        await setDoc(ref, {
          albumId: album.id,
          pageIndex,
          visibility: album.visibility,
          items: merged,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `albumPages/${pageId}`);
      }
    }

    queue = remaining;
    if (queue.length > 0) pageIndex += 1;
  }

  clearAlbumPageCache(album.id);
  return pageIndex;
}

export async function syncAlbumFromDrive(
  album: Album,
  onStatus?: (message: string) => void
): Promise<{ totalFound: number; pagesWritten: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('You must be signed in as admin.');
  const token = requireDriveToken();

  onStatus?.(`Opening Drive folder for "${album.title}"...`);
  const folderId = await ensureAlbumFolder(token, album.id, album.title, album.visibility === 'public');

  onStatus?.(`Scanning Google Drive folder...`);
  const allFiles = await listFilesInDriveFolder(token, folderId, (count) => {
    onStatus?.(`Found ${count.toLocaleString()} files in Google Drive...`);
  });

  // Skip album cover images and video poster images from main photo list
  const posterFileIdsByName = new Map<string, string>();
  const coverFileId = extractDriveFileId(album.coverStoragePath);
  const contentFiles = allFiles.filter((f) => {
    if (f.name.endsWith('_poster.jpg')) {
      const base = f.name.replace(/_poster\.jpg$/, '');
      posterFileIdsByName.set(base, f.id);
      return false;
    }
    if (f.name.startsWith('cover_') && f.id === coverFileId) {
      return false;
    }
    return true;
  });

  const seen = new Set<string>();
  const entries: AlbumPageEntry[] = [];
  for (const f of contentFiles) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    const isVideo = f.mimeType.startsWith('video/');
    const cleanTitle = f.name
      .replace(/\.[^/.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .trim()
      .slice(0, 80);
    const entry: AlbumPageEntry = { i: f.id };
    if (cleanTitle) entry.t = cleanTitle;
    if (f.width > 0) entry.w = Math.round(f.width);
    if (f.height > 0) entry.h = Math.round(f.height);
    if (isVideo) entry.ty = 1;
    if (f.sizeBytes > 0) entry.s = Math.round(f.sizeBytes);
    if (f.createdTime > 0) entry.c = Math.round(f.createdTime);
    if (isVideo && posterFileIdsByName.size > 0) {
      const matchingPoster = posterFileIdsByName.get(f.name.replace(/\.[^/.]+$/, ''));
      if (matchingPoster) entry.pt = matchingPoster;
    }
    entries.push(entry);
  }

  // Split into compact 1,000-item shards
  const chunks: AlbumPageEntry[][] = [];
  for (let i = 0; i < entries.length; i += ALBUM_SHARD_SIZE) {
    chunks.push(entries.slice(i, i + ALBUM_SHARD_SIZE));
  }

  onStatus?.(`Indexing ${entries.length.toLocaleString()} items across ${Math.max(1, chunks.length)} page(s)...`);

  // Write shard docs in small batches (10 docs per batch keeps request payloads well under 10 MB)
  const WRITE_BATCH_SIZE = 10;
  for (let i = 0; i < chunks.length; i += WRITE_BATCH_SIZE) {
    const batch = writeBatch(db);
    for (let j = i; j < Math.min(i + WRITE_BATCH_SIZE, chunks.length); j++) {
      const pageId = albumPageDocId(album.id, j);
      batch.set(doc(db, 'albumPages', pageId), {
        albumId: album.id,
        pageIndex: j,
        visibility: album.visibility,
        items: chunks[j],
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'albumPages');
    }
  }

  // Remove any stale trailing shard docs if the folder shrunk
  try {
    const existingShardsSnap = await getDocs(
      query(collection(db, 'albumPages'), where('albumId', '==', album.id))
    );
    const staleDocs = existingShardsSnap.docs.filter((d) => {
      const idx = typeof d.data().pageIndex === 'number' ? d.data().pageIndex : -1;
      return idx >= chunks.length;
    });
    for (let i = 0; i < staleDocs.length; i += 400) {
      const batch = writeBatch(db);
      for (const sd of staleDocs.slice(i, i + 400)) {
        batch.delete(sd.ref);
      }
      await batch.commit();
    }
  } catch (err) {
    console.warn('Could not clean up stale albumPages shards:', err);
  }

  // Update album photoCount and auto-set cover if missing
  const albumUpdate: Record<string, unknown> = {
    photoCount: entries.length,
    updatedAt: serverTimestamp(),
  };
  if (!album.coverUrl) {
    const firstPhoto = entries.find((e) => e.ty !== 1);
    if (firstPhoto) {
      albumUpdate.coverUrl = getDriveImageUrl(firstPhoto.i, 'full');
      albumUpdate.coverThumbUrl = getDriveImageUrl(firstPhoto.i, 'thumb');
      albumUpdate.coverStoragePath = `gdrive:${firstPhoto.i}`;
    }
  }
  try {
    await updateDoc(doc(db, 'albums', album.id), albumUpdate);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `albums/${album.id}`);
  }

  clearAlbumPageCache(album.id);
  return { totalFound: entries.length, pagesWritten: chunks.length };
}

// =========================================================================
// Admin Queries
// =========================================================================

export async function fetchAllAlbumsAdmin(): Promise<Album[]> {
  const path = 'albums';
  try {
    const snap = await getDocs(query(collection(db, path), limit(250)));
    return sortByCreatedDesc(snap.docs.map((d) => mapAlbumDoc(d.id, d.data())));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAllMediaAdmin(maxCount = 100): Promise<MediaItem[]> {
  const path = 'media';
  try {
    const pageSize = Math.min(1000, Math.max(1, maxCount));
    const results: MediaItem[] = [];
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;

    while (results.length < maxCount) {
      const remaining = Math.min(pageSize, maxCount - results.length);
      const q: Query<DocumentData> = lastDoc
        ? query(collection(db, path), startAfter(lastDoc), limit(remaining))
        : query(collection(db, path), limit(remaining));
      const snap: QuerySnapshot<DocumentData> = await getDocs(q);
      if (snap.empty) break;
      for (const d of snap.docs) {
        results.push(mapMediaDoc(d.id, d.data()));
      }
      if (snap.docs.length < remaining) break;
      lastDoc = snap.docs[snap.docs.length - 1];
    }

    return sortByCreatedDesc(results);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAdmins(): Promise<AdminUser[]> {
  const path = 'admins';
  try {
    const snap = await getDocs(query(collection(db, path), limit(50)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        uid: d.id,
        email: typeof data.email === 'string' ? data.email : '',
        displayName: typeof data.displayName === 'string' ? data.displayName : 'Family Admin',
        createdAt: toDate(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

// =========================================================================
// Admin Mutations: Site Settings & Hero Cover (Google Drive)
// =========================================================================

export async function saveSiteSettings(
  settings: Omit<SiteSettings, 'updatedAt' | 'updatedBy'>
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('You must be signed in as admin.');
  const path = 'settings/site';
  const payload = {
    familyName: clampText(settings.familyName || DEFAULT_SITE_SETTINGS.familyName, FIELD_LIMITS.familyName),
    heroHeading: clampText(settings.heroHeading || DEFAULT_SITE_SETTINGS.heroHeading, FIELD_LIMITS.heroHeading),
    heroSubtitle: clampText(settings.heroSubtitle || DEFAULT_SITE_SETTINGS.heroSubtitle, FIELD_LIMITS.heroSubtitle),
    welcomeMessage: clampText(
      settings.welcomeMessage || DEFAULT_SITE_SETTINGS.welcomeMessage,
      FIELD_LIMITS.welcomeMessage
    ),
    aboutTitle: clampText(settings.aboutTitle || DEFAULT_SITE_SETTINGS.aboutTitle, FIELD_LIMITS.aboutTitle),
    aboutStory: clampText(settings.aboutStory || DEFAULT_SITE_SETTINGS.aboutStory, FIELD_LIMITS.aboutStory),
    coverPhotoUrl: clampText(settings.coverPhotoUrl, FIELD_LIMITS.url),
    coverStoragePath: clampText(settings.coverStoragePath, FIELD_LIMITS.storagePath),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
  try {
    await setDoc(doc(db, 'settings', 'site'), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function uploadHeroCoverPhoto(
  file: File,
  onProgress?: (pct: number) => void
): Promise<{ url: string; storagePath: string }> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file for the hero cover.');
  }
  const token = requireDriveToken();
  const rootId = await ensureRootFolder(token);
  const prep = await prepareImageForDrive(file, true, 2560);
  const uploadData = prep.optimizedBlob || file;
  const contentType = prep.optimizedContentType || file.type;
  const safeName = `hero_cover_${Date.now()}_${sanitizeFilename(file.name)}`;

  const uploaded = await uploadFileToDrive({
    token,
    folderId: rootId,
    fileName: safeName,
    data: uploadData,
    contentType,
    isVideo: false,
    onProgress,
  });
  return { url: uploaded.viewUrl, storagePath: uploaded.storagePath };
}

export async function deleteHeroCoverStorage(storagePath: string): Promise<void> {
  const token = getCachedDriveAccessToken();
  await safeDeleteDriveAsset(token, storagePath);
}

// =========================================================================
// Admin Mutations: Albums (Google Drive folders)
// =========================================================================

export interface CreateAlbumInput {
  title: string;
  description: string;
  category: AlbumCategory;
  featured: boolean;
  visibility: Visibility;
  coverFile?: File | null;
}

export async function createAlbum(
  input: CreateAlbumInput,
  onProgress?: (pct: number) => void
): Promise<Album> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('You must be signed in as admin.');

  const albumId = generateId('album');
  let coverUrl = '';
  let coverThumbUrl = '';
  let coverStoragePath = '';

  if (input.coverFile) {
    const token = requireDriveToken();
    const folderId = await ensureAlbumFolder(token, albumId, input.title, true);
    const prep = await prepareImageForDrive(input.coverFile, true, 1600, 0.82);
    const uploaded = await uploadFileToDrive({
      token,
      folderId,
      fileName: `cover_${Date.now()}_${sanitizeFilename(input.coverFile.name)}`,
      data: prep.optimizedBlob || input.coverFile,
      contentType: prep.optimizedContentType || input.coverFile.type,
      isVideo: false,
      folderAlreadyPublic: true,
      onProgress,
    });
    coverUrl = uploaded.viewUrl;
    coverThumbUrl = uploaded.thumbUrl;
    coverStoragePath = uploaded.storagePath;
  }

  const payload = {
    title: clampText(input.title, FIELD_LIMITS.albumTitle),
    description: clampText(input.description, FIELD_LIMITS.albumDescription),
    category: input.category,
    coverUrl,
    coverThumbUrl,
    coverStoragePath,
    photoCount: 0,
    featured: input.featured,
    visibility: input.visibility,
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const path = `albums/${albumId}`;
  try {
    await setDoc(doc(db, 'albums', albumId), payload);
    const now = new Date();
    return {
      id: albumId,
      ...payload,
      createdAt: now,
      updatedAt: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface UpdateAlbumInput {
  title: string;
  description: string;
  category: AlbumCategory;
  featured: boolean;
  visibility: Visibility;
}

export async function updateAlbum(albumId: string, input: UpdateAlbumInput): Promise<void> {
  const path = `albums/${albumId}`;
  try {
    await updateDoc(doc(db, 'albums', albumId), {
      title: clampText(input.title, FIELD_LIMITS.albumTitle),
      description: clampText(input.description, FIELD_LIMITS.albumDescription),
      category: input.category,
      featured: input.featured,
      visibility: input.visibility,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateAlbumCoverFile(
  album: Album,
  file: File,
  onProgress?: (pct: number) => void
): Promise<{ coverUrl: string; coverThumbUrl: string; coverStoragePath: string }> {
  const token = requireDriveToken();
  const folderId = await ensureAlbumFolder(token, album.id, album.title, true);
  const prep = await prepareImageForDrive(file, true, 1600, 0.82);
  const uploaded = await uploadFileToDrive({
    token,
    folderId,
    fileName: `cover_${Date.now()}_${sanitizeFilename(file.name)}`,
    data: prep.optimizedBlob || file,
    contentType: prep.optimizedContentType || file.type,
    isVideo: false,
    folderAlreadyPublic: true,
    onProgress,
  });

  const path = `albums/${album.id}`;
  try {
    await updateDoc(doc(db, 'albums', album.id), {
      coverUrl: uploaded.viewUrl,
      coverThumbUrl: uploaded.thumbUrl,
      coverStoragePath: uploaded.storagePath,
      updatedAt: serverTimestamp(),
    });
    return {
      coverUrl: uploaded.viewUrl,
      coverThumbUrl: uploaded.thumbUrl,
      coverStoragePath: uploaded.storagePath,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setAlbumCoverFromMedia(album: Album, media: MediaItem): Promise<void> {
  const path = `albums/${album.id}`;
  const isVideo = media.type === 'video';
  if (isVideo && !media.thumbUrl) {
    throw new Error('This video does not have a preview frame yet. Please upload a custom cover image instead.');
  }
  const coverUrl = isVideo ? media.thumbUrl : media.url;
  const coverThumbUrl = media.thumbUrl || coverUrl;
  const coverStoragePath = isVideo ? media.thumbStoragePath : media.storagePath;
  try {
    await updateDoc(doc(db, 'albums', album.id), {
      coverUrl,
      coverThumbUrl,
      coverStoragePath,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteAlbumAndMedia(album: Album, albumMedia: MediaItem[]): Promise<void> {
  const token = getCachedDriveAccessToken();
  if (albumMedia.length > 0 && albumMedia.some((m) => extractDriveFileId(m.storagePath)) && !token) {
    throw new DriveAuthError('Please connect Google Drive before deleting Drive-hosted album files.');
  }

  // Delete Drive files in controlled waves of 6 so large albums (up to 5,000 items) never hit burst limits
  const DELETE_CONCURRENCY = 6;
  let deleteCursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(DELETE_CONCURRENCY, albumMedia.length) }, async () => {
      while (deleteCursor < albumMedia.length) {
        const m = albumMedia[deleteCursor++];
        await safeDeleteDriveAsset(token, m.storagePath);
        if (m.thumbStoragePath) {
          await safeDeleteDriveAsset(token, m.thumbStoragePath);
        }
      }
    })
  );

  // Commit Firestore deletes in safe chunks of 450 (Firestore max batch is 500)
  const CHUNK_SIZE = 450;
  try {
    for (let i = 0; i < albumMedia.length; i += CHUNK_SIZE) {
      const chunk = albumMedia.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const m of chunk) {
        batch.delete(doc(db, 'media', m.id));
      }
      if (i + CHUNK_SIZE >= albumMedia.length) {
        batch.delete(doc(db, 'albums', album.id));
      }
      await batch.commit();
    }
    if (albumMedia.length === 0) {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'albums', album.id));
      await batch.commit();
    }
    // Remove compact albumPages index shards for this album
    const shardSnap = await getDocs(
      query(collection(db, 'albumPages'), where('albumId', '==', album.id))
    );
    if (!shardSnap.empty) {
      for (let i = 0; i < shardSnap.docs.length; i += CHUNK_SIZE) {
        const batch = writeBatch(db);
        for (const sd of shardSnap.docs.slice(i, i + CHUNK_SIZE)) {
          batch.delete(sd.ref);
        }
        await batch.commit();
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `albums/${album.id}`);
  }
}

// =========================================================================
// Admin Mutations: Media Upload to Google Drive (5 TB), Edit, Move, Delete
// =========================================================================

export type UploadQualityMode = 'web' | 'high' | 'original';

export interface UploadMediaInput {
  file: File;
  album: Album;
  title: string;
  caption: string;
  takenDate: string;
  visibility: Visibility;
  optimizeImages?: boolean;
  qualityMode?: UploadQualityMode;
  deferAlbumUpdate?: boolean;
  onProgress?: (pct: number, stage: 'preparing' | 'uploading' | 'saving') => void;
}

export async function finalizeAlbumAfterUploads(
  album: Album,
  uploadedCount: number,
  coverCandidate?: MediaItem | null
): Promise<void> {
  if (uploadedCount <= 0) return;
  const albumUpdate: Record<string, unknown> = {
    photoCount: increment(uploadedCount),
    updatedAt: serverTimestamp(),
  };
  if (!album.coverUrl && coverCandidate && (coverCandidate.type === 'photo' || coverCandidate.thumbUrl)) {
    albumUpdate.coverUrl = coverCandidate.type === 'video' ? coverCandidate.thumbUrl : coverCandidate.url;
    albumUpdate.coverThumbUrl = coverCandidate.thumbUrl || coverCandidate.url;
    albumUpdate.coverStoragePath =
      coverCandidate.type === 'video' ? coverCandidate.thumbStoragePath : coverCandidate.storagePath;
  }
  try {
    await updateDoc(doc(db, 'albums', album.id), albumUpdate);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `albums/${album.id}`);
  }
}

export interface PendingMediaUpload {
  id: string;
  item: MediaItem;
  payload: Record<string, unknown>;
  originalBytes: number;
  uploadedBytes: number;
}

export async function saveMediaBatch(records: PendingMediaUpload[]): Promise<void> {
  if (records.length === 0) return;
  const CHUNK_SIZE = 400; // Firestore batch limit is 500
  for (let i = 0; i < records.length; i += CHUNK_SIZE) {
    const chunk = records.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const rec of chunk) {
      batch.set(doc(db, 'media', rec.id), rec.payload);
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'media');
    }
  }
}

export async function uploadMediaToDriveOnly(input: UploadMediaInput): Promise<PendingMediaUpload> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('You must be signed in as admin.');
  const token = requireDriveToken();

  const {
    file,
    album,
    onProgress,
    optimizeImages = true,
    qualityMode,
  } = input;
  const resolvedMode: UploadQualityMode = qualityMode ?? (optimizeImages ? 'web' : 'original');
  const isVideo = file.type.startsWith('video/');
  const isImage = file.type.startsWith('image/');
  if (!isVideo && !isImage) {
    throw new Error(`Unsupported file type: ${file.name}. Only images and videos are allowed.`);
  }
  if (file.size > FIELD_LIMITS.maxFileBytes) {
    throw new Error(`${file.name} exceeds the 250 MB upload limit.`);
  }

  onProgress?.(4, 'preparing');

  const isPublic = input.visibility === 'public';
  const mediaId = generateId('mem');
  let width = 0;
  let height = 0;
  let videoThumbBlob: Blob | null = null;
  let uploadData: Blob | File = file;
  let uploadContentType = file.type;
  let uploadName = sanitizeFilename(file.name);

  // Kick off folder lookup/sharing in parallel with local image resizing
  const folderPromise = ensureAlbumFolder(token, album.id, album.title, isPublic);

  if (isImage) {
    const shouldOptimize = resolvedMode !== 'original';
    const maxDim = resolvedMode === 'high' ? 2560 : 1600;
    const jpegQ = resolvedMode === 'high' ? 0.85 : 0.78;
    const prep = await prepareImageForDrive(file, shouldOptimize, maxDim, jpegQ);
    width = prep.width;
    height = prep.height;
    if (prep.optimizedBlob && prep.optimizedContentType) {
      uploadData = prep.optimizedBlob;
      uploadContentType = prep.optimizedContentType;
      uploadName = uploadName.replace(/\.[^.]+$/, '') + '.jpg';
    }
  } else {
    const prep = await prepareVideoThumbnail(file, 640);
    width = prep.width;
    height = prep.height;
    videoThumbBlob = prep.thumbnailBlob;
  }

  const folderId = await folderPromise;

  // Public album folder is already shared once — zero per-file /permissions round-trips!
  const mainUploadPromise = uploadFileToDrive({
    token,
    folderId,
    fileName: uploadName,
    data: uploadData,
    contentType: uploadContentType,
    isVideo,
    folderAlreadyPublic: isPublic,
    skipPublicPermission: !isPublic,
    onProgress: (pct) => onProgress?.(Math.round(8 + pct * 0.88), 'uploading'),
  });

  const thumbUploadPromise = videoThumbBlob
    ? uploadFileToDrive({
        token,
        folderId,
        fileName: `${mediaId}_poster.jpg`,
        data: videoThumbBlob,
        contentType: 'image/jpeg',
        isVideo: false,
        folderAlreadyPublic: isPublic,
        skipPublicPermission: !isPublic,
      })
    : Promise.resolve(null);

  const [mainResult, thumbResult] = await Promise.all([mainUploadPromise, thumbUploadPromise]);

  const thumbUrl = isVideo ? thumbResult?.thumbUrl || '' : mainResult.thumbUrl;
  const thumbStoragePath = isVideo ? thumbResult?.storagePath || '' : '';
  const sizeBytes = Math.max(1, Math.round(uploadData.size));

  const payload = {
    albumId: album.id,
    albumTitle: clampText(album.title, FIELD_LIMITS.albumTitle),
    category: album.category,
    type: (isVideo ? 'video' : 'photo') as MediaType,
    title: clampText(input.title, FIELD_LIMITS.mediaTitle),
    caption: clampText(input.caption, FIELD_LIMITS.mediaCaption),
    takenDate: clampText(input.takenDate, FIELD_LIMITS.takenDate),
    url: mainResult.viewUrl,
    thumbUrl,
    storagePath: mainResult.storagePath,
    thumbStoragePath,
    contentType: uploadContentType.slice(0, 80),
    sizeBytes,
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
    visibility: input.visibility,
    uploadedBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const now = new Date();
  const created: MediaItem = {
    id: mediaId,
    ...payload,
    createdAt: now,
    updatedAt: now,
  };

  onProgress?.(98, 'saving');
  return {
    id: mediaId,
    item: created,
    payload,
    originalBytes: file.size,
    uploadedBytes: sizeBytes,
  };
}

export async function uploadMediaFile(input: UploadMediaInput): Promise<MediaItem> {
  const prepared = await uploadMediaToDriveOnly(input);
  try {
    await saveMediaBatch([prepared]);
    if (!input.deferAlbumUpdate) {
      await finalizeAlbumAfterUploads(input.album, 1, prepared.item);
    }
    input.onProgress?.(100, 'saving');
    return prepared.item;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `media/${prepared.id}`);
  }
}

export async function updateMediaDetails(
  mediaId: string,
  updates: { title: string; caption: string; takenDate: string; visibility: Visibility }
): Promise<void> {
  const path = `media/${mediaId}`;
  try {
    await updateDoc(doc(db, 'media', mediaId), {
      title: clampText(updates.title, FIELD_LIMITS.mediaTitle),
      caption: clampText(updates.caption, FIELD_LIMITS.mediaCaption),
      takenDate: clampText(updates.takenDate, FIELD_LIMITS.takenDate),
      visibility: updates.visibility,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function moveMediaToAlbum(
  media: MediaItem,
  targetAlbum: Album,
  currentAlbumCount: number
): Promise<void> {
  if (media.albumId === targetAlbum.id) return;
  const path = `media/${media.id}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'media', media.id), {
      albumId: targetAlbum.id,
      albumTitle: clampText(targetAlbum.title, FIELD_LIMITS.albumTitle),
      category: targetAlbum.category,
      title: media.title,
      caption: media.caption,
      takenDate: media.takenDate,
      visibility: media.visibility,
      updatedAt: serverTimestamp(),
    });
    if (currentAlbumCount > 0) {
      batch.update(doc(db, 'albums', media.albumId), {
        photoCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
    }
    batch.update(doc(db, 'albums', targetAlbum.id), {
      photoCount: increment(1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteMediaItem(media: MediaItem, currentAlbumCount: number): Promise<void> {
  const token = getCachedDriveAccessToken();
  if (extractDriveFileId(media.storagePath) && !token) {
    throw new DriveAuthError('Please connect Google Drive before deleting Drive files.');
  }

  const path = `media/${media.id}`;
  try {
    await deleteDoc(doc(db, 'media', media.id));
    if (currentAlbumCount > 0 && media.albumId) {
      await updateDoc(doc(db, 'albums', media.albumId), {
        photoCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
    }
    await safeDeleteDriveAsset(token, media.storagePath);
    if (media.thumbStoragePath) {
      await safeDeleteDriveAsset(token, media.thumbStoragePath);
    }
  } catch (error) {
    if (error instanceof DriveAuthError) throw error;
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =========================================================================
// Admin Management (Bootstrapped owner only)
// =========================================================================

export async function addCoAdmin(input: {
  uid: string;
  email: string;
  displayName: string;
}): Promise<void> {
  const cleanUid = clampText(input.uid, 128);
  const path = `admins/${cleanUid}`;
  try {
    await setDoc(doc(db, 'admins', cleanUid), {
      uid: cleanUid,
      email: clampText(input.email, 160),
      displayName: clampText(input.displayName || 'Co-Admin', 100),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeCoAdmin(adminUid: string): Promise<void> {
  const path = `admins/${adminUid}`;
  try {
    await deleteDoc(doc(db, 'admins', adminUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =========================================================================
// Formatting & Sharing Helpers
// =========================================================================

export function formatMemoryDate(media: Pick<MediaItem, 'takenDate' | 'createdAt'>): string {
  if (media.takenDate) {
    const parsed = new Date(`${media.takenDate}T12:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    }
    return media.takenDate;
  }
  if (media.createdAt) {
    return media.createdAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }
  return '';
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getShareUrl(pathname: string): string {
  if (typeof window === 'undefined') return pathname;
  return `${window.location.origin}${pathname}`;
}

export function buildWhatsAppUrl(text: string, url: string): string {
  const msg = `${text}\n${url}`;
  return `https://wa.me/?text=${encodeURIComponent(msg)}`;
}

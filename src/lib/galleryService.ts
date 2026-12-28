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
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytesResumable,
  type UploadTaskSnapshot,
} from 'firebase/storage';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  storage,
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
// Client-side image thumbnail generation & dimension measurement
// =========================================================================

interface ImagePrepResult {
  width: number;
  height: number;
  thumbnailBlob: Blob | null;
}

async function prepareImageThumbnail(file: File, maxDimension = 800): Promise<ImagePrepResult> {
  if (!file.type.startsWith('image/')) {
    return { width: 0, height: 0, thumbnailBlob: null };
  }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || 0;
      const height = img.naturalHeight || 0;

      // Skip thumbnail generation for animated GIFs or tiny SVGs
      if (file.type === 'image/gif' || file.type === 'image/svg+xml' || width === 0 || height === 0) {
        URL.revokeObjectURL(objectUrl);
        resolve({ width, height, thumbnailBlob: null });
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
        URL.revokeObjectURL(objectUrl);
        resolve({ width, height, thumbnailBlob: null });
        return;
      }

      ctx.drawImage(img, 0, 0, targetW, targetH);
      canvas.toBlob(
        (blob) => {
          URL.revokeObjectURL(objectUrl);
          resolve({ width, height, thumbnailBlob: blob });
        },
        'image/jpeg',
        0.82
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve({ width: 0, height: 0, thumbnailBlob: null });
    };
    img.src = objectUrl;
  });
}

async function prepareVideoThumbnail(file: File, maxDimension = 800): Promise<ImagePrepResult> {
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

    // Never stall upload if a browser cannot decode a specific video codec
    const timeoutId = window.setTimeout(() => {
      finish({ width: video.videoWidth || 0, height: video.videoHeight || 0, thumbnailBlob: null });
    }, 6000);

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
          0.82
        );
      } catch {
        finish({ width, height, thumbnailBlob: null });
      }
    };

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      // Seek slightly past frame 0 so fade-ins don't produce a black poster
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

function uploadBlobWithProgress(
  path: string,
  data: Blob | File,
  contentType: string,
  onProgress?: (pct: number) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const storageRef = ref(storage, path);
    const task = uploadBytesResumable(storageRef, data, { contentType });
    task.on(
      'state_changed',
      (snap: UploadTaskSnapshot) => {
        if (onProgress && snap.totalBytes > 0) {
          onProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
        }
      },
      (err) => reject(err),
      async () => {
        try {
          const url = await getDownloadURL(task.snapshot.ref);
          resolve(url);
        } catch (err) {
          reject(err);
        }
      }
    );
  });
}

async function safeDeleteStoragePath(path: string): Promise<void> {
  if (!path) return;
  try {
    await deleteObject(ref(storage, path));
  } catch (err) {
    // Ignore already-deleted object errors
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('storage/object-not-found')) {
      console.warn('Could not delete storage file:', path, msg);
    }
  }
}

// =========================================================================
// Admin authorization helper
// =========================================================================

export async function checkIsAuthorizedAdmin(uid: string, email: string | null, emailVerified: boolean): Promise<boolean> {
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
    // Gracefully fall back if settings doc hasn't been created yet or rules deny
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

export async function fetchPublicMedia(maxCount = 240): Promise<MediaItem[]> {
  const path = 'media';
  try {
    const q = query(collection(db, path), where('visibility', '==', 'public'), limit(maxCount));
    const snap = await getDocs(q);
    return sortByCreatedDesc(snap.docs.map((d) => mapMediaDoc(d.id, d.data())));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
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

export async function fetchAllMediaAdmin(): Promise<MediaItem[]> {
  const path = 'media';
  try {
    const snap = await getDocs(query(collection(db, path), limit(500)));
    return sortByCreatedDesc(snap.docs.map((d) => mapMediaDoc(d.id, d.data())));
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
// Admin Mutations: Site Settings & Hero Cover
// =========================================================================

export async function saveSiteSettings(settings: Omit<SiteSettings, 'updatedAt' | 'updatedBy'>): Promise<void> {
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
  const safeName = sanitizeFilename(file.name);
  const storagePath = `site/hero_${Date.now()}_${safeName}`;
  const url = await uploadBlobWithProgress(storagePath, file, file.type, onProgress);
  return { url, storagePath };
}

export async function deleteHeroCoverStorage(storagePath: string): Promise<void> {
  await safeDeleteStoragePath(storagePath);
}

// =========================================================================
// Admin Mutations: Albums
// =========================================================================

export interface CreateAlbumInput {
  title: string;
  description: string;
  category: AlbumCategory;
  featured: boolean;
  visibility: Visibility;
  coverFile?: File | null;
}

export async function createAlbum(input: CreateAlbumInput, onProgress?: (pct: number) => void): Promise<Album> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('You must be signed in as admin.');

  const albumId = generateId('album');
  let coverUrl = '';
  let coverThumbUrl = '';
  let coverStoragePath = '';

  if (input.coverFile) {
    const safeName = sanitizeFilename(input.coverFile.name);
    coverStoragePath = `media/albums/${albumId}/cover_${Date.now()}_${safeName}`;
    coverUrl = await uploadBlobWithProgress(coverStoragePath, input.coverFile, input.coverFile.type, onProgress);
    const prep = await prepareImageThumbnail(input.coverFile, 800);
    if (prep.thumbnailBlob) {
      const thumbPath = `media/albums/${albumId}/cover_thumb_${Date.now()}.jpg`;
      coverThumbUrl = await uploadBlobWithProgress(thumbPath, prep.thumbnailBlob, 'image/jpeg');
    } else {
      coverThumbUrl = coverUrl;
    }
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
  const safeName = sanitizeFilename(file.name);
  const coverStoragePath = `media/albums/${album.id}/cover_${Date.now()}_${safeName}`;
  const coverUrl = await uploadBlobWithProgress(coverStoragePath, file, file.type, onProgress);
  const prep = await prepareImageThumbnail(file, 800);
  let coverThumbUrl = coverUrl;
  if (prep.thumbnailBlob) {
    const thumbPath = `media/albums/${album.id}/cover_thumb_${Date.now()}.jpg`;
    coverThumbUrl = await uploadBlobWithProgress(thumbPath, prep.thumbnailBlob, 'image/jpeg');
  }

  const path = `albums/${album.id}`;
  try {
    await updateDoc(doc(db, 'albums', album.id), {
      coverUrl,
      coverThumbUrl,
      coverStoragePath,
      updatedAt: serverTimestamp(),
    });
    if (album.coverStoragePath && album.coverStoragePath.includes('/cover_')) {
      await safeDeleteStoragePath(album.coverStoragePath);
    }
    return { coverUrl, coverThumbUrl, coverStoragePath };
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
  // Delete all media files in Storage first
  await Promise.all(
    albumMedia.map(async (m) => {
      await safeDeleteStoragePath(m.storagePath);
      if (m.thumbStoragePath) {
        await safeDeleteStoragePath(m.thumbStoragePath);
      }
    })
  );
  if (album.coverStoragePath && album.coverStoragePath.includes('/cover_')) {
    await safeDeleteStoragePath(album.coverStoragePath);
  }

  const batch = writeBatch(db);
  for (const m of albumMedia) {
    batch.delete(doc(db, 'media', m.id));
  }
  batch.delete(doc(db, 'albums', album.id));

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `albums/${album.id}`);
  }
}

// =========================================================================
// Admin Mutations: Media Upload, Caption Edit, Move, Delete
// =========================================================================

export interface UploadMediaInput {
  file: File;
  album: Album;
  title: string;
  caption: string;
  takenDate: string;
  visibility: Visibility;
  onProgress?: (pct: number, stage: 'preparing' | 'uploading' | 'saving') => void;
}

export async function uploadMediaFile(input: UploadMediaInput): Promise<MediaItem> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('You must be signed in as admin.');

  const { file, album, onProgress } = input;
  const isVideo = file.type.startsWith('video/');
  const isImage = file.type.startsWith('image/');
  if (!isVideo && !isImage) {
    throw new Error(`Unsupported file type: ${file.name}. Only images and videos are allowed.`);
  }
  if (file.size > FIELD_LIMITS.maxFileBytes) {
    throw new Error(`${file.name} exceeds the 250 MB upload limit.`);
  }

  onProgress?.(5, 'preparing');

  const mediaId = generateId('mem');
  const safeName = sanitizeFilename(file.name);
  const storagePath = `media/albums/${album.id}/original/${mediaId}_${safeName}`;

  let width = 0;
  let height = 0;
  let thumbnailBlob: Blob | null = null;

  if (isImage) {
    const prep = await prepareImageThumbnail(file, 800);
    width = prep.width;
    height = prep.height;
    thumbnailBlob = prep.thumbnailBlob;
  } else {
    const prep = await prepareVideoThumbnail(file, 800);
    width = prep.width;
    height = prep.height;
    thumbnailBlob = prep.thumbnailBlob;
  }

  // Upload untouched original file for full-screen viewer & download
  const originalUrl = await uploadBlobWithProgress(storagePath, file, file.type, (pct) => {
    const mapped = thumbnailBlob ? Math.round(10 + pct * 0.65) : Math.round(10 + pct * 0.8);
    onProgress?.(mapped, 'uploading');
  });

  // Upload lightweight thumbnail for lazy gallery grids
  let thumbUrl = '';
  let thumbStoragePath = '';
  if (thumbnailBlob) {
    thumbStoragePath = `media/albums/${album.id}/thumb/${mediaId}.jpg`;
    thumbUrl = await uploadBlobWithProgress(thumbStoragePath, thumbnailBlob, 'image/jpeg', (pct) => {
      onProgress?.(Math.round(75 + pct * 0.15), 'uploading');
    });
  }

  onProgress?.(92, 'saving');

  const payload = {
    albumId: album.id,
    albumTitle: clampText(album.title, FIELD_LIMITS.albumTitle),
    category: album.category,
    type: (isVideo ? 'video' : 'photo') as MediaType,
    title: clampText(input.title, FIELD_LIMITS.mediaTitle),
    caption: clampText(input.caption, FIELD_LIMITS.mediaCaption),
    takenDate: clampText(input.takenDate, FIELD_LIMITS.takenDate),
    url: originalUrl,
    thumbUrl,
    storagePath,
    thumbStoragePath,
    contentType: file.type.slice(0, 80),
    sizeBytes: Math.max(1, Math.round(file.size)),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
    visibility: input.visibility,
    uploadedBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'media', mediaId), payload);

    // Increment album photo count; auto-set album cover if album has none yet and this is a photo
    const albumUpdate: Record<string, unknown> = {
      photoCount: increment(1),
      updatedAt: serverTimestamp(),
    };
    if (!album.coverUrl && (!isVideo || thumbUrl)) {
      albumUpdate.coverUrl = isVideo ? thumbUrl : originalUrl;
      albumUpdate.coverThumbUrl = thumbUrl || originalUrl;
      albumUpdate.coverStoragePath = isVideo ? thumbStoragePath : storagePath;
    }
    await updateDoc(doc(db, 'albums', album.id), albumUpdate);

    onProgress?.(100, 'saving');
    const now = new Date();
    return {
      id: mediaId,
      ...payload,
      createdAt: now,
      updatedAt: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `media/${mediaId}`);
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

export async function moveMediaToAlbum(media: MediaItem, targetAlbum: Album, currentAlbumCount: number): Promise<void> {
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
  const path = `media/${media.id}`;
  try {
    await deleteDoc(doc(db, 'media', media.id));
    if (currentAlbumCount > 0 && media.albumId) {
      await updateDoc(doc(db, 'albums', media.albumId), {
        photoCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
    }
    await safeDeleteStoragePath(media.storagePath);
    if (media.thumbStoragePath) {
      await safeDeleteStoragePath(media.thumbStoragePath);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =========================================================================
// Admin Management (Bootstrapped owner only)
// =========================================================================

export async function addCoAdmin(input: { uid: string; email: string; displayName: string }): Promise<void> {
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

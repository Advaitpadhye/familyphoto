export interface DriveUploadResult {
  fileId: string;
  viewUrl: string;
  thumbUrl: string;
  downloadUrl: string;
  storagePath: string;
  sizeBytes: number;
}

export interface DriveListedFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  createdTime: number;
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MB

// In-memory folder & permission cache + in-flight deduplication so parallel uploads make 1 call per folder
let cachedRootFolderId: string | null = null;
let inFlightRootFolder: Promise<string> | null = null;
const cachedAlbumFolders = new Map<string, string>();
const inFlightAlbumFolders = new Map<string, Promise<string>>();
const publicSharedFolders = new Set<string>();
const inFlightPublicFolders = new Map<string, Promise<void>>();

export class DriveAuthError extends Error {
  constructor(message = 'Your Google Drive session expired. Please reconnect Google Drive to continue.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

export function extractDriveFileId(storagePath: string): string | null {
  if (!storagePath || !storagePath.startsWith('gdrive:')) return null;
  const id = storagePath.slice('gdrive:'.length).trim();
  return id || null;
}

export function isDrivePreviewUrl(url: string): boolean {
  return url.includes('drive.google.com/file/d/') && url.includes('/preview');
}

export function getDriveImageUrl(fileId: string, size: 'full' | 'thumb' = 'full'): string {
  return size === 'thumb'
    ? `https://lh3.googleusercontent.com/d/${fileId}=w800`
    : `https://lh3.googleusercontent.com/d/${fileId}=s0`;
}

export function getDriveVideoPreviewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/preview`;
}

export function getDriveDownloadUrl(fileId: string): string {
  return `https://drive.google.com/uc?export=download&id=${fileId}`;
}

export function getDriveFolderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

async function parseDriveError(res: Response): Promise<Error> {
  if (res.status === 401) {
    return new DriveAuthError();
  }
  let details = '';
  try {
    const json = (await res.json()) as { error?: { message?: string } };
    details = json.error?.message || '';
  } catch {
    details = res.statusText || '';
  }
  if (res.status === 403 && details.toLowerCase().includes('storage quota')) {
    return new Error('Your Google Drive storage quota is full.');
  }
  if (
    res.status === 403 &&
    (details.toLowerCase().includes('has not been used in project') ||
      details.toLowerCase().includes('is disabled'))
  ) {
    return new Error(
      'Google Drive API is not enabled yet for this project. Enable "Google Drive API" in Google Cloud Console (project strong-setup-dg33w) and retry.'
    );
  }
  if (res.status === 403 && details.toLowerCase().includes('insufficient')) {
    return new DriveAuthError('Google Drive permission is missing. Please reconnect Google Drive and allow file access.');
  }
  if (res.status === 429 || res.status >= 500) {
    return new Error(
      details
        ? `Google Drive error (${res.status}): ${details}`
        : `Google Drive request failed (${res.status}).`
    );
  }
  return new Error(details ? `Google Drive error: ${details}` : `Google Drive request failed (${res.status}).`);
}

async function findFolder(
  token: string,
  query: string
): Promise<string | null> {
  const params = new URLSearchParams({
    q: query,
    fields: 'files(id,name)',
    pageSize: '1',
    spaces: 'drive',
  });
  const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw await parseDriveError(res);
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function createFolder(
  token: string,
  name: string,
  parentId?: string,
  appProperties?: Record<string, string>
): Promise<string> {
  const metadata: Record<string, unknown> = {
    name,
    mimeType: FOLDER_MIME,
  };
  if (parentId) metadata.parents = [parentId];
  if (appProperties) metadata.appProperties = appProperties;

  const res = await fetch(`${DRIVE_API_BASE}/files?fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(metadata),
  });
  if (!res.ok) throw await parseDriveError(res);
  const data = (await res.json()) as { id: string };
  return data.id;
}

export async function ensureRootFolder(token: string): Promise<string> {
  if (cachedRootFolderId) return cachedRootFolderId;
  if (inFlightRootFolder) return inFlightRootFolder;

  inFlightRootFolder = (async () => {
    const existing = await findFolder(
      token,
      `mimeType='${FOLDER_MIME}' and trashed=false and appProperties has { key='ofmRole' and value='root' }`
    );
    if (existing) {
      cachedRootFolderId = existing;
      return existing;
    }
    const created = await createFolder(token, 'Our Family Memories', undefined, {
      ofmRole: 'root',
    });
    cachedRootFolderId = created;
    return created;
  })().finally(() => {
    inFlightRootFolder = null;
  });

  return inFlightRootFolder;
}

export async function ensureFolderPublic(token: string, folderId: string): Promise<void> {
  if (publicSharedFolders.has(folderId)) return;
  const inflight = inFlightPublicFolders.get(folderId);
  if (inflight) return inflight;

  const promise = grantPublicViewPermission(token, folderId)
    .then(() => {
      publicSharedFolders.add(folderId);
    })
    .finally(() => {
      inFlightPublicFolders.delete(folderId);
    });

  inFlightPublicFolders.set(folderId, promise);
  return promise;
}

export async function ensureAlbumFolder(
  token: string,
  albumId: string,
  albumTitle: string,
  makePublic = true
): Promise<string> {
  const safeAlbumKey = albumId.replace(/[^a-zA-Z0-9_-]/g, '');
  const cacheKey = makePublic ? safeAlbumKey : `${safeAlbumKey}_hidden`;

  const cached = cachedAlbumFolders.get(cacheKey);
  if (cached) {
    if (makePublic) await ensureFolderPublic(token, cached);
    return cached;
  }

  const existingPromise = inFlightAlbumFolders.get(cacheKey);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    const rootId = await ensureRootFolder(token);
    const existing = await findFolder(
      token,
      `mimeType='${FOLDER_MIME}' and trashed=false and '${rootId}' in parents and appProperties has { key='albumId' and value='${cacheKey}' }`
    );
    let folderId: string;
    if (existing) {
      folderId = existing;
    } else {
      const folderName = makePublic
        ? albumTitle.slice(0, 100) || 'Album'
        : `${albumTitle.slice(0, 88) || 'Album'} (Hidden)`;
      folderId = await createFolder(token, folderName, rootId, {
        ofmRole: makePublic ? 'album' : 'album_hidden',
        albumId: cacheKey,
      });
    }
    if (makePublic) {
      await ensureFolderPublic(token, folderId);
    }
    cachedAlbumFolders.set(cacheKey, folderId);
    return folderId;
  })().finally(() => {
    inFlightAlbumFolders.delete(cacheKey);
  });

  inFlightAlbumFolders.set(cacheKey, promise);
  return promise;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isTransientDriveError(err: unknown): boolean {
  if (err instanceof DriveAuthError) return false;
  if (err instanceof TypeError) return true; // Network / fetch blip
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  if (msg.includes('storage quota is full')) return false;
  if (msg.includes('api is not enabled')) return false;
  return (
    msg.includes('rate limit') ||
    msg.includes('ratelimitexceeded') ||
    msg.includes('userratelimitexceeded') ||
    msg.includes('queries per minute') ||
    msg.includes('too many requests') ||
    msg.includes('quota metric') ||
    msg.includes('internal error') ||
    msg.includes('backend error') ||
    msg.includes('network error') ||
    msg.includes('(429)') ||
    msg.includes('(500)') ||
    msg.includes('(502)') ||
    msg.includes('(503)') ||
    msg.includes('(504)')
  );
}

async function retryWithBackoff<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientDriveError(err)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 400);
      await sleep(800 * Math.pow(2, attempt) + jitter);
      attempt += 1;
    }
  }
}

async function grantPublicViewPermission(token: string, fileId: string): Promise<void> {
  await retryWithBackoff(async () => {
    const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}/permissions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    });
    if (!res.ok) {
      if (res.status === 401) throw new DriveAuthError();
      throw await parseDriveError(res);
    }
  });
}

async function uploadMultipart(
  token: string,
  metadata: Record<string, unknown>,
  data: Blob | File,
  contentType: string
): Promise<string> {
  return retryWithBackoff(async () => {
    const boundary = `ofm_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const metaPart = JSON.stringify(metadata);

    const body = new Blob(
      [
        `--${boundary}\r\n`,
        `Content-Type: application/json; charset=UTF-8\r\n\r\n`,
        metaPart,
        `\r\n--${boundary}\r\n`,
        `Content-Type: ${contentType}\r\n\r\n`,
        data,
        `\r\n--${boundary}--`,
      ],
      { type: `multipart/related; boundary=${boundary}` }
    );

    const res = await fetch(`${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!res.ok) throw await parseDriveError(res);
    const json = (await res.json()) as { id: string };
    return json.id;
  });
}

async function uploadResumableWithProgress(
  token: string,
  metadata: Record<string, unknown>,
  data: Blob | File,
  contentType: string,
  onProgress?: (pct: number) => void
): Promise<string> {
  return retryWithBackoff(async () => {
    const initRes = await fetch(`${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': contentType,
        'X-Upload-Content-Length': String(data.size),
      },
      body: JSON.stringify(metadata),
    });
    if (!initRes.ok) throw await parseDriveError(initRes);
    const sessionUrl = initRes.headers.get('Location');
    if (!sessionUrl) {
      throw new Error('Google Drive did not return an upload URL.');
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', sessionUrl, true);
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.round((evt.loaded / evt.total) * 100));
        }
      };
      xhr.onload = () => {
        if (xhr.status === 401) {
          reject(new DriveAuthError());
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const json = JSON.parse(xhr.responseText) as { id: string };
            resolve(json.id);
          } catch {
            reject(new Error('Could not read uploaded file ID from Google Drive.'));
          }
        } else {
          reject(new Error(`Google Drive upload failed (${xhr.status}).`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error while uploading to Google Drive.'));
      xhr.send(data);
    });
  });
}

export async function uploadFileToDrive(params: {
  token: string;
  folderId: string;
  fileName: string;
  data: Blob | File;
  contentType: string;
  isVideo: boolean;
  folderAlreadyPublic?: boolean;
  skipPublicPermission?: boolean;
  onProgress?: (pct: number) => void;
}): Promise<DriveUploadResult> {
  const {
    token,
    folderId,
    fileName,
    data,
    contentType,
    isVideo,
    folderAlreadyPublic = false,
    skipPublicPermission = false,
    onProgress,
  } = params;
  const metadata = {
    name: fileName.slice(0, 120),
    parents: [folderId],
    mimeType: contentType,
  };

  let fileId: string;
  if (data.size < MULTIPART_THRESHOLD_BYTES) {
    fileId = await uploadMultipart(token, metadata, data, contentType);
    onProgress?.(folderAlreadyPublic || skipPublicPermission ? 100 : 95);
  } else {
    fileId = await uploadResumableWithProgress(token, metadata, data, contentType, (pct) => {
      onProgress?.(folderAlreadyPublic || skipPublicPermission ? pct : Math.min(95, pct));
    });
  }

  // Only set per-file permissions when the parent folder isn't already shared publicly
  if (!folderAlreadyPublic && !skipPublicPermission) {
    await grantPublicViewPermission(token, fileId);
    onProgress?.(100);
  }

  return {
    fileId,
    viewUrl: isVideo ? getDriveVideoPreviewUrl(fileId) : getDriveImageUrl(fileId, 'full'),
    thumbUrl: isVideo ? '' : getDriveImageUrl(fileId, 'thumb'),
    downloadUrl: getDriveDownloadUrl(fileId),
    storagePath: `gdrive:${fileId}`,
    sizeBytes: data.size,
  };
}

export async function deleteFileFromDrive(token: string, storagePath: string): Promise<void> {
  const fileId = extractDriveFileId(storagePath);
  if (!fileId) return;
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  // Ignore 404 (already deleted/trashed)
  if (!res.ok && res.status !== 404) {
    throw await parseDriveError(res);
  }
}

export async function listFilesInDriveFolder(
  token: string,
  folderId: string,
  onProgress?: (countSoFar: number) => void
): Promise<DriveListedFile[]> {
  const results: DriveListedFile[] = [];
  let pageToken: string | undefined;

  do {
    const data = await retryWithBackoff(async () => {
      const params = new URLSearchParams({
        q: `'${folderId}' in parents and trashed=false and (mimeType contains 'image/' or mimeType contains 'video/')`,
        fields:
          'nextPageToken,files(id,name,mimeType,size,createdTime,imageMediaMetadata(width,height),videoMediaMetadata(width,height))',
        pageSize: '1000',
        spaces: 'drive',
        orderBy: 'createdTime desc',
      });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }
      const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw await parseDriveError(res);
      return (await res.json()) as {
        nextPageToken?: string;
        files?: Array<{
          id: string;
          name?: string;
          mimeType?: string;
          size?: string;
          createdTime?: string;
          imageMediaMetadata?: { width?: number; height?: number };
          videoMediaMetadata?: { width?: number; height?: number };
        }>;
      };
    });

    for (const f of data.files ?? []) {
      if (!f.id) continue;
      const isVideo = Boolean(f.mimeType?.startsWith('video/'));
      const width = isVideo
        ? f.videoMediaMetadata?.width ?? 0
        : f.imageMediaMetadata?.width ?? 0;
      const height = isVideo
        ? f.videoMediaMetadata?.height ?? 0
        : f.imageMediaMetadata?.height ?? 0;
      const parsedTime = f.createdTime ? Date.parse(f.createdTime) : NaN;
      results.push({
        id: f.id,
        name: f.name || '',
        mimeType: f.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg'),
        sizeBytes: f.size ? Math.max(0, Number(f.size) || 0) : 0,
        width: width > 0 ? width : 0,
        height: height > 0 ? height : 0,
        createdTime: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
      });
    }

    onProgress?.(results.length);
    pageToken = data.nextPageToken;
  } while (pageToken);

  return results;
}

export function clearDriveFolderCache(): void {
  cachedRootFolderId = null;
  inFlightRootFolder = null;
  cachedAlbumFolders.clear();
  inFlightAlbumFolders.clear();
  publicSharedFolders.clear();
  inFlightPublicFolders.clear();
}

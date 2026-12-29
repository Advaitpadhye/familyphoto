import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { clearDriveFolderCache } from './driveStorage';

const app = initializeApp(firebaseConfig);

// CRITICAL: Explicitly pass firestoreDatabaseId from firebase-applet-config.json
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

// Minimum least-privilege scope: access only files/folders created by this app
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file'] as const;

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
for (const scope of DRIVE_SCOPES) {
  googleProvider.addScope(scope);
}

export const BOOTSTRAPPED_ADMIN_EMAIL = 'advaitpadhye9@gmail.com';

// STRICT IN-MEMORY token cache (never stored in localStorage or sessionStorage)
let cachedDriveAccessToken: string | null = null;
let isSigningIn = false;

onAuthStateChanged(auth, (user: User | null) => {
  if (!user && !isSigningIn) {
    cachedDriveAccessToken = null;
    clearDriveFolderCache();
  }
});

export function getCachedDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function clearCachedDriveAccessToken(): void {
  cachedDriveAccessToken = null;
}

function isInsideIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export async function completeGoogleRedirectResult(): Promise<{
  user: User;
  accessToken: string | null;
} | null> {
  try {
    const result = await getRedirectResult(auth);
    if (!result) return null;
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedDriveAccessToken = credential.accessToken;
    }
    return { user: result.user, accessToken: cachedDriveAccessToken };
  } catch {
    return null;
  }
}

export async function signInWithGoogleAndDrive(): Promise<{
  user: User | null;
  accessToken: string | null;
  redirecting?: boolean;
}> {
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedDriveAccessToken = credential.accessToken;
    }
    return { user: result.user, accessToken: cachedDriveAccessToken };
  } catch (err) {
    const code = (err as { code?: string })?.code ?? '';
    const msg = err instanceof Error ? err.message : String(err);
    const isPopupBlocked =
      code === 'auth/popup-blocked' || msg.includes('auth/popup-blocked');

    if (isPopupBlocked && !isInsideIframe()) {
      await signInWithRedirect(auth, googleProvider);
      return { user: null, accessToken: null, redirecting: true };
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export async function signOutAdmin(): Promise<void> {
  cachedDriveAccessToken = null;
  clearDriveFolderCache();
  await signOut(auth);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isQuotaError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.toLowerCase().includes('quota exceeded');
}

export function getReadableErrorMessage(error: unknown): string {
  if (isQuotaError(error)) {
    return 'Daily database quota has been reached. Quota resets daily at midnight Pacific time.';
  }
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed.error) {
      if (parsed.error.toLowerCase().includes('missing or insufficient permissions')) {
        return 'You do not have permission to perform this action.';
      }
      return parsed.error;
    }
  } catch {
    // Plain error string
  }
  if (raw.includes('auth/popup-closed-by-user')) {
    return 'Sign-in popup was closed before completing.';
  }
  if (raw.includes('auth/cancelled-popup-request')) {
    return 'A sign-in popup is already open. Please finish or close it and try again.';
  }
  if (raw.includes('auth/popup-blocked')) {
    return 'Your browser blocked the Google sign-in popup. Allow popups for this site in your address bar (or open the app in a new tab), then click Sign in with Google again.';
  }
  if (raw.includes('auth/unauthorized-domain')) {
    return 'This domain is not yet allowlisted in Firebase Authentication → Settings → Authorized domains.';
  }
  return raw;
}

// Startup Firestore connection check
let connectionChecked = false;
export async function testConnection(): Promise<void> {
  if (connectionChecked) return;
  connectionChecked = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

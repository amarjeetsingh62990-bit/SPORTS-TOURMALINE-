import { initializeApp } from 'firebase/app';
import { getAnalytics, isSupported, Analytics } from 'firebase/analytics';
import { getAuth } from 'firebase/auth';
import { initializeFirestore, getFirestore, memoryLocalCache, setLogLevel, Firestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

// Suppress internal transport/stream console errors in sandboxed/unprovisioned environments
setLogLevel('silent');

const app = initializeApp(firebaseConfig);

export let analytics: Analytics | null = null;
if (typeof window !== 'undefined') {
  isSupported()
    .then((supported) => {
      if (supported) {
        analytics = getAnalytics(app);
      }
    })
    .catch(() => {});
}

// Initialize Firestore with auto-detected long polling and fresh memory cache
// to prevent WatchChangeAggregator TargetState (ID: ca9) race conditions.
const databaseId =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? firebaseConfig.firestoreDatabaseId
    : undefined;

let firestoreInstance: Firestore;
try {
  const settings = {
    experimentalAutoDetectLongPolling: true,
    localCache: memoryLocalCache(),
  };
  firestoreInstance = databaseId
    ? initializeFirestore(app, settings, databaseId)
    : initializeFirestore(app, settings);
} catch {
  firestoreInstance = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
}

export const db = firestoreInstance;

export const storage = getStorage(app);
export const auth = getAuth(app);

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

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errorMessage = error instanceof Error ? error.message : String(error);

  if (
    errorMessage.includes('Permission denied on the service') ||
    errorMessage.includes('ACCESS_DENIED')
  ) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('firestore-service-error', {
          detail: {
            code: 'service-permission-denied',
            projectId: firebaseConfig.projectId,
            message: errorMessage,
          },
        })
      );
    }
    console.warn(`Firestore Service Access Notice (${operationType} on ${path}):`, errorMessage);
    return;
  }

  // Ignore offline/transient reachability warnings to prevent app crash
  if (
    errorMessage.includes('permission-denied') ||
    errorMessage.includes('Missing or insufficient permissions')
  ) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('firestore-service-error', {
          detail: {
            code: 'rules-permission-denied',
            projectId: firebaseConfig.projectId,
            path,
            operationType,
            message: errorMessage,
          },
        })
      );
    }
    console.warn(`Firestore Permissions Notice (${operationType} on ${path}):`, errorMessage);
    return;
  }

  if (
    errorMessage.includes('Could not reach Cloud Firestore') ||
    errorMessage.includes('offline mode') ||
    errorMessage.includes('unavailable')
  ) {
    console.warn(`Firestore Notice (${operationType} on ${path}):`, errorMessage);
    return;
  }

  const errInfo: FirestoreErrorInfo = {
    error: errorMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.warn('Firestore Notice: ', JSON.stringify(errInfo));
}

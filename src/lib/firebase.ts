import { initializeApp, getApps, type FirebaseApp } from 'firebase/app'
import {
  getAuth,
  GoogleAuthProvider,
  getRedirectResult,
  signInWithPopup,
  signInWithRedirect,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  type Auth,
  type User,
} from 'firebase/auth'

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  // Same-domain auth handler on Netlify (proxied in netlify.toml) so Google
  // redirect sign-in stays inside the iOS PWA instead of escaping to Safari.
  authDomain:
    typeof window !== 'undefined' && window.location.hostname.endsWith('.netlify.app')
      ? window.location.hostname
      : import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId,
)

let app: FirebaseApp | null = null
let auth: Auth | null = null

if (isFirebaseConfigured) {
  app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig)
  auth = getAuth(app)
  void setPersistence(auth, browserLocalPersistence).catch(() => {})
}

const googleProvider = new GoogleAuthProvider()

function isMobileBrowser(): boolean {
  if (typeof window === 'undefined') return false
  const ua = window.navigator.userAgent || ''
  return /iPhone|iPad|iPod|Android/i.test(ua) || window.matchMedia?.('(pointer: coarse)').matches === true
}

function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

export function subscribeAuth(cb: (user: User | null) => void): () => void {
  if (!auth) {
    cb(null)
    return () => {}
  }
  // Complete any pending redirect sign-in (used in standalone iOS/Android PWAs).
  void getRedirectResult(auth).catch(() => {
    // Ignore stale/absent redirect errors; onAuthStateChanged handles signed-in user.
  })
  return onAuthStateChanged(auth, cb)
}

export async function signInWithGoogle(): Promise<User | null> {
  if (!auth) throw new Error('Firebase is not configured yet.')
  if (isStandalonePwa() || isMobileBrowser()) {
    await signInWithRedirect(auth, googleProvider)
    return null
  }
  try {
    const res = await signInWithPopup(auth, googleProvider)
    return res.user
  } catch (err) {
    const code = (err as { code?: string })?.code ?? ''
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider)
      return null
    }
    throw err
  }
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  if (!auth) throw new Error('Firebase is not configured yet.')
  const res = await signInWithEmailAndPassword(auth, email, password)
  return res.user
}

export async function signUpWithEmail(email: string, password: string): Promise<User> {
  if (!auth) throw new Error('Firebase is not configured yet.')
  const res = await createUserWithEmailAndPassword(auth, email, password)
  return res.user
}

export async function resetPassword(email: string): Promise<void> {
  if (!auth) throw new Error('Firebase is not configured yet.')
  await sendPasswordResetEmail(auth, email)
}

export async function logout(): Promise<void> {
  if (!auth) return
  await signOut(auth)
}

export async function getIdToken(): Promise<string | null> {
  if (!auth?.currentUser) return null
  return auth.currentUser.getIdToken()
}

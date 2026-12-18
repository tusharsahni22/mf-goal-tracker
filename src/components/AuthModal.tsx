import { useState } from 'react'
import {
  isFirebaseConfigured,
  resetPassword,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from '../lib/firebase'
import { haptics } from '../lib/haptics'

export default function AuthModal({
  open,
  onClose,
  onSignedIn,
}: {
  open: boolean
  onClose: () => void
  onSignedIn?: () => void
}) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  if (!open) return null

  const formatAuthError = (err: unknown, fallback: string) => {
    const code = (err as { code?: string })?.code ?? ''
    switch (code) {
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
        return 'Incorrect email or password.'
      case 'auth/email-already-in-use':
        return 'An account already exists with this email. Switch to Sign in.'
      case 'auth/weak-password':
        return 'Password must be at least 6 characters.'
      case 'auth/unauthorized-domain':
        return `Domain "${window.location.hostname}" is not authorized in Firebase Authentication. Open on localhost or add it in Firebase Console.`
      case 'auth/popup-closed-by-user':
        return 'Sign-in popup was closed before completing.'
      case 'auth/network-request-failed':
        return 'Network error — check your internet connection and try again.'
      default:
        return err instanceof Error ? err.message : fallback
    }
  }

  const handleGoogle = async () => {
    setError('')
    setInfo('')
    setBusy(true)
    const watchdog = window.setTimeout(() => {
      setBusy(false)
      setError('Google sign-in did not open. Close and reopen the app, then try again — or use email sign-in.')
    }, 15000)
    try {
      const user = await signInWithGoogle()
      if (!user) return
      haptics.success()
      onSignedIn?.()
      onClose()
    } catch (e) {
      haptics.error()
      setError(formatAuthError(e, 'Google sign-in failed.'))
    } finally {
      window.clearTimeout(watchdog)
      setBusy(false)
    }
  }

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setInfo('')
    if (!email.trim() || !password) {
      setError('Enter both email and password.')
      return
    }
    setBusy(true)
    try {
      if (mode === 'signin') {
        await signInWithEmail(email.trim(), password)
      } else {
        await signUpWithEmail(email.trim(), password)
      }
      haptics.success()
      onSignedIn?.()
      onClose()
    } catch (err) {
      haptics.error()
      setError(formatAuthError(err, 'Authentication failed.'))
    } finally {
      setBusy(false)
    }
  }

  const handleReset = async () => {
    setError('')
    setInfo('')
    if (!email.trim()) {
      setError('Enter your email address first to receive a reset link.')
      return
    }
    setBusy(true)
    try {
      await resetPassword(email.trim())
      setInfo('Password reset email sent. Check your inbox.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send reset email.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="Sign in"
    >
      <div
        className="fixed inset-0"
        style={{ background: 'rgba(4, 8, 18, 0.55)' }}
        onClick={() => {
          haptics.tap()
          onClose()
        }}
      />
      <div
        className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
        style={{
          background: 'var(--surface)',
          borderTop: '1px solid var(--border)',
          borderRadius: '32px 32px 0 0',
          maxHeight: '88vh',
          paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
          color: 'var(--text)',
        }}
      >
        <div
          style={{
            width: 44,
            height: 5,
            borderRadius: 999,
            background: 'var(--border)',
            margin: '2px auto 16px',
          }}
          aria-hidden
        />
        <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
          {mode === 'signin' ? 'Sign in' : 'Create account'}
        </h3>
        <p className="gt-sub mt-1">
          Sign-in syncs your goals, splits and settings to the cloud, so they are there on your next phone too. Holdings still come from your CAS.
        </p>

        {!isFirebaseConfigured ? (
          <div className="gt-banner amber">
            <b>Firebase environment variables not configured yet</b>
            <p>
              Add <code>VITE_FIREBASE_API_KEY</code>, <code>VITE_FIREBASE_AUTH_DOMAIN</code>, and{' '}
              <code>VITE_FIREBASE_PROJECT_ID</code> to enable cloud login and MongoDB sync.
            </p>
          </div>
        ) : (
          <form id="gt-auth-form" onSubmit={handleEmailSubmit}>
            <div className="gt-field">
              <label htmlFor="signinEmail">Email</label>
              <input
                id="signinEmail"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </div>
            <div className="gt-field">
              <label htmlFor="signinPassword">Password</label>
              <input
                id="signinPassword"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              />
            </div>

            {error && (
              <div className="gt-banner red" style={{ marginTop: 14 }}>
                <p style={{ margin: 0 }}>{error}</p>
              </div>
            )}
            {info && (
              <div className="gt-banner green" style={{ marginTop: 14 }}>
                <p style={{ margin: 0 }}>{info}</p>
              </div>
            )}

            <div className="mt-4 flex items-center justify-between text-xs" style={{ color: 'var(--muted)' }}>
              <button
                type="button"
                onClick={() => {
                  setMode(mode === 'signin' ? 'signup' : 'signin')
                  setError('')
                  setInfo('')
                }}
                className="underline hover:opacity-80"
              >
                {mode === 'signin' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
              </button>
              {mode === 'signin' && (
                <button type="button" onClick={handleReset} className="underline hover:opacity-80">
                  Forgot password?
                </button>
              )}
            </div>
          </form>
        )}

        <div className="gt-sheet-actions">
          {isFirebaseConfigured && (
            <button type="submit" form="gt-auth-form" disabled={busy} className="gt-btn">
              {busy ? 'Please wait…' : mode === 'signin' ? 'Continue with email' : 'Create account'}
            </button>
          )}
          <button
            type="button"
            className="gt-btn ghost"
            onClick={() => {
              haptics.tap()
              onClose()
            }}
          >
            Cancel
          </button>
          {isFirebaseConfigured && (
            <button
              type="button"
              disabled={busy}
              onClick={handleGoogle}
              className="gt-btn ghost gt-google-btn"
              style={{ flexBasis: '100%' }}
            >
              <span className="g" aria-hidden="true">G</span>
              Continue with Google
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

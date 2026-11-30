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

  const handleGoogle = async () => {
    setError('')
    setInfo('')
    setBusy(true)
    try {
      await signInWithGoogle()
      haptics.success()
      onSignedIn?.()
      onClose()
    } catch (e) {
      haptics.error()
      setError(e instanceof Error ? e.message : 'Google sign-in failed.')
    } finally {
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
      setError(err instanceof Error ? err.message : 'Authentication failed.')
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Sign in to Goal Tracker">
      <button
        type="button"
        onClick={onClose}
        className="absolute inset-0 bg-black/65 backdrop-blur-sm"
        aria-label="Close sign-in dialog"
      />
      <div
        className="relative z-10 w-full max-w-md rounded-2xl border p-6 shadow-2xl"
        style={{
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text)',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">
              {mode === 'signin' ? 'Sign in to sync your portfolio' : 'Create your Goal Tracker account'}
            </h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>
              Save CAS snapshots, preserve older assets, and store each goal individually in MongoDB.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm font-bold"
            style={{ color: 'var(--muted)' }}
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {!isFirebaseConfigured ? (
          <div
            className="mt-4 rounded-xl border p-4 text-xs leading-relaxed"
            style={{
              borderColor: 'rgba(245,158,11,0.4)',
              background: 'var(--amber-soft)',
              color: 'var(--text)',
            }}
          >
            <p className="font-semibold">Firebase environment variables not configured yet.</p>
            <p className="mt-1" style={{ color: 'var(--text-2)' }}>
              Add <code>VITE_FIREBASE_API_KEY</code>, <code>VITE_FIREBASE_AUTH_DOMAIN</code>, and{' '}
              <code>VITE_FIREBASE_PROJECT_ID</code> (plus <code>MONGODB_URI</code> &amp;{' '}
              <code>FIREBASE_PROJECT_ID</code> on Netlify) to enable cloud login and MongoDB sync.
            </p>
          </div>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={handleGoogle}
              className="mt-5 flex w-full items-center justify-center gap-2.5 rounded-xl border px-4 py-2.5 text-sm font-semibold transition hover:opacity-90 disabled:opacity-50"
              style={{
                borderColor: 'var(--border-strong)',
                background: 'var(--card-bg)',
                color: 'var(--text)',
              }}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M12 10.2v3.9h5.4c-.2 1.2-1.4 3.6-5.4 3.6-3.2 0-5.9-2.7-5.9-6s2.7-6 5.9-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.1 14.6 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12s4.4 9.8 9.8 9.8c5.7 0 9.4-4 9.4-9.6 0-.6-.1-1.1-.2-1.6H12z"
                />
              </svg>
              Continue with Google
            </button>

            <div className="my-4 flex items-center gap-3 text-xs" style={{ color: 'var(--muted)' }}>
              <div className="h-px flex-1" style={{ background: 'var(--border)' }} />
              <span>or with email</span>
              <div className="h-px flex-1" style={{ background: 'var(--border)' }} />
            </div>

            <form onSubmit={handleEmailSubmit} className="space-y-3">
              <label className="block text-xs font-medium" style={{ color: 'var(--text-2)' }}>
                Email
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none"
                  style={{
                    borderColor: 'var(--border-strong)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                  }}
                />
              </label>
              <label className="block text-xs font-medium" style={{ color: 'var(--text-2)' }}>
                Password
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none"
                  style={{
                    borderColor: 'var(--border-strong)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                  }}
                />
              </label>

              {error && (
                <p className="rounded-lg px-3 py-2 text-xs font-medium" style={{ background: 'var(--rose-soft)', color: 'var(--rose)' }}>
                  {error}
                </p>
              )}
              {info && (
                <p className="rounded-lg px-3 py-2 text-xs font-medium" style={{ background: 'var(--green-soft)', color: 'var(--green)' }}>
                  {info}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="btn-primary w-full justify-center disabled:opacity-50"
              >
                {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
              </button>
            </form>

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
          </>
        )}
      </div>
    </div>
  )
}

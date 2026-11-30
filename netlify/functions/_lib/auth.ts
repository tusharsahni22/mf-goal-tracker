import type { HandlerEvent } from '@netlify/functions'
import { createRemoteJWKSet, jwtVerify } from 'jose'

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
)

export interface AuthUser {
  uid: string
  email?: string
  name?: string
}

export async function requireAuth(event: HandlerEvent): Promise<AuthUser> {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID environment variable is not configured.')
  }

  const authHeader = event.headers.authorization || event.headers.Authorization || ''
  const match = authHeader.match(/^Bearer\s+(.+)$/i)
  if (!match) {
    const err = new Error('Missing Authorization Bearer token.')
    ;(err as Error & { statusCode?: number }).statusCode = 401
    throw err
  }

  try {
    const { payload } = await jwtVerify(match[1], FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
    })
    const uid = typeof payload.sub === 'string' ? payload.sub : ''
    if (!uid) {
      throw new Error('Token missing subject (uid).')
    }
    return {
      uid,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      name: typeof payload.name === 'string' ? payload.name : undefined,
    }
  } catch (e) {
    const err = new Error(e instanceof Error ? `Invalid auth token: ${e.message}` : 'Invalid auth token.')
    ;(err as Error & { statusCode?: number }).statusCode = 401
    throw err
  }
}

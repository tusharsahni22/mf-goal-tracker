import type { AppState, Goal, Holding, ParsedHolding } from './types'
import { getIdToken } from './firebase'

export interface CasSnapshotRecord {
  id: string
  uploadedAt: string
  statementDate: string
  mode: 'replace' | 'merge'
  totalInvested: number
  totalCurrentValue: number
  holdingsCount: number
  holdings: (Holding | ParsedHolding)[]
}

export interface ArchivedAssetRecord {
  assetKey: string
  name: string
  amc?: string | null
  folio?: string | null
  isin?: string | null
  schemeCode?: number | null
  broker?: string | null
  units: number
  invested: number
  currentValue: number
  nav?: number | null
  navDate?: string | null
  snapshotDate: string
  archivedAt: string
  sourceSnapshotId?: string
}

async function authedFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getIdToken()
  if (!token) {
    throw new Error('Not signed in.')
  }
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`)
  }
  return data as T
}

export async function fetchCloudState(): Promise<{ exists: boolean; state: AppState | null; updatedAt?: string | null }> {
  return authedFetch('/api/state', { method: 'GET' })
}

export async function saveCloudState(state: AppState): Promise<{ ok: boolean; updatedAt: string }> {
  return authedFetch('/api/state', {
    method: 'PUT',
    body: JSON.stringify({ state }),
  })
}

export async function fetchCloudGoals(): Promise<{ goals: Goal[] }> {
  return authedFetch('/api/goals', { method: 'GET' })
}

export async function saveIndividualGoal(goal: Goal): Promise<{ ok: boolean; goal: Goal }> {
  return authedFetch('/api/goals', {
    method: 'POST',
    body: JSON.stringify({ goal }),
  })
}

export async function deleteIndividualGoal(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return authedFetch(`/api/goals?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function fetchCasHistory(): Promise<{
  snapshots: CasSnapshotRecord[]
  archivedAssets: ArchivedAssetRecord[]
}> {
  return authedFetch('/api/cas', { method: 'GET' })
}

export async function saveCasSnapshot(payload: {
  parsedHoldings: ParsedHolding[]
  previousHoldings: Holding[]
  folios?: unknown[]
  mode: 'replace' | 'merge'
  statementDate: string
}): Promise<{ ok: boolean; snapshotId: string; archivedCount: number }> {
  return authedFetch('/api/cas', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function deleteCasSnapshot(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return authedFetch(`/api/cas?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function deleteAllCasHistory(): Promise<{ ok: boolean }> {
  return authedFetch('/api/cas?scope=all', {
    method: 'DELETE',
  })
}

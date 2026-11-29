import { useEffect, useState } from 'react'
import type { NavPoint } from './nav'
import { fetchNavHistoryCached } from './nav'

/**
 * Fetch NAV histories for a set of scheme codes, sharing the 1h module cache.
 * Returns histories by code, a loading flag, and the codes that failed.
 */
export function useNavHistories(codes: number[]) {
  const key = [...new Set(codes.filter((c) => c != null))].sort((a, b) => a - b).join(',')
  const [data, setData] = useState<Record<number, NavPoint[]>>({})
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState<number[]>([])

  useEffect(() => {
    if (!key) {
      setData({})
      setFailed([])
      return
    }
    let alive = true
    setLoading(true)
    const list = key.split(',').map(Number)
    Promise.all(
      list.map(async (c) => {
        try {
          return [c, await fetchNavHistoryCached(c)] as const
        } catch {
          return [c, null] as const
        }
      }),
    ).then((rows) => {
      if (!alive) return
      const d: Record<number, NavPoint[]> = {}
      const f: number[] = []
      for (const [c, h] of rows) {
        if (h) d[c] = h
        else f.push(c)
      }
      setData(d)
      setFailed(f)
      setLoading(false)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return { data, loading, failed }
}

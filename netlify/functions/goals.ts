import type { Handler } from '@netlify/functions'
import { requireAuth } from './_lib/auth'
import { getDb } from './_lib/db'
import { errorResponse, json, preflight } from './_lib/http'

interface GoalPayload {
  id: string
  name: string
  targetAmount: number
  targetDate: string
  monthlySip?: number
  note?: string
  isRetirement?: boolean
  isEmergency?: boolean
  safe?: boolean
  icon?: string | null
}

function sanitizeGoal(raw: unknown): GoalPayload | null {
  if (!raw || typeof raw !== 'object') return null
  const g = raw as Record<string, unknown>
  if (typeof g.id !== 'string' || !g.id.trim()) return null
  if (typeof g.name !== 'string' || !g.name.trim()) return null
  return {
    id: g.id.trim(),
    name: g.name.trim(),
    targetAmount: Number(g.targetAmount) || 0,
    targetDate: typeof g.targetDate === 'string' ? g.targetDate : '',
    monthlySip: typeof g.monthlySip === 'number' ? g.monthlySip : Number(g.monthlySip) || 0,
    note: typeof g.note === 'string' ? g.note : '',
    isRetirement: Boolean(g.isRetirement),
    isEmergency: Boolean(g.isEmergency),
    safe: Boolean(g.safe),
    icon: typeof g.icon === 'string' && g.icon ? g.icon : null,
  }
}

export const handler: Handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return preflight()

  try {
    const user = await requireAuth(event)
    const db = await getDb()
    const col = db.collection('goals')

    if (event.httpMethod === 'GET') {
      const docs = await col
        .find({ userId: user.uid }, { projection: { _id: 0, userId: 0 } })
        .sort({ createdAt: 1 })
        .toArray()
      return json(200, { goals: docs })
    }

    if (event.httpMethod === 'POST' || event.httpMethod === 'PUT') {
      const body = event.body ? JSON.parse(event.body) : {}
      const goal = sanitizeGoal(body.goal ?? body)
      if (!goal) {
        return json(400, { error: 'Invalid goal payload: id and name are required.' })
      }
      const now = new Date().toISOString()
      await col.updateOne(
        { userId: user.uid, id: goal.id },
        {
          $set: {
            ...goal,
            userId: user.uid,
            updatedAt: now,
          },
          $setOnInsert: {
            createdAt: now,
          },
        },
        { upsert: true },
      )
      return json(200, { ok: true, goal })
    }

    if (event.httpMethod === 'DELETE') {
      const idFromQuery = event.queryStringParameters?.id
      const body = event.body ? JSON.parse(event.body) : {}
      const id = (idFromQuery || body.id || '').trim()
      if (!id) {
        return json(400, { error: 'Goal id is required for deletion.' })
      }
      await col.deleteOne({ userId: user.uid, id })
      return json(200, { ok: true, deletedId: id })
    }

    return json(405, { error: 'Method not allowed' })
  } catch (err) {
    return errorResponse(err)
  }
}

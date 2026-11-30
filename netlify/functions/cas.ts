import type { Handler } from '@netlify/functions'
import { ObjectId } from 'mongodb'
import { requireAuth } from './_lib/auth'
import { getDb } from './_lib/db'
import { errorResponse, json, preflight } from './_lib/http'

interface CasHoldingInput {
  id?: string
  name: string
  amc?: string
  folio?: string | null
  isin?: string | null
  schemeCode?: number | null
  broker?: string | null
  units?: number | null
  invested?: number | null
  currentValue?: number | null
  nav?: number | null
  navDate?: string | null
  snapshotDate?: string
  source?: string
  transactions?: unknown[]
}

function assetKeyFor(h: CasHoldingInput): string {
  const folio = (h.folio || 'no-folio').trim()
  const isinOrName = (h.isin || h.name || 'unknown').trim().toLowerCase()
  return `${folio}::${isinOrName}`
}

export const handler: Handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return preflight()

  try {
    const user = await requireAuth(event)
    const db = await getDb()
    const snapshotsCol = db.collection('cas_snapshots')
    const archivedCol = db.collection('archived_assets')

    if (event.httpMethod === 'GET') {
      const snapshotId = event.queryStringParameters?.snapshotId
      if (snapshotId) {
        if (!ObjectId.isValid(snapshotId)) {
          return json(400, { error: 'Invalid snapshotId' })
        }
        const doc = await snapshotsCol.findOne({
          _id: new ObjectId(snapshotId),
          userId: user.uid,
        })
        if (!doc) return json(404, { error: 'CAS snapshot not found' })
        return json(200, {
          snapshot: {
            ...doc,
            id: doc._id.toString(),
            _id: undefined,
          },
        })
      }

      const [snapshots, archivedAssets] = await Promise.all([
        snapshotsCol
          .find(
            { userId: user.uid },
            {
              projection: {
                userId: 0,
              },
            },
          )
          .sort({ uploadedAt: -1 })
          .limit(30)
          .toArray(),
        archivedCol
          .find({ userId: user.uid }, { projection: { _id: 0, userId: 0 } })
          .sort({ archivedAt: -1 })
          .toArray(),
      ])

      return json(200, {
        snapshots: snapshots.map((s) => ({
          id: s._id.toString(),
          uploadedAt: s.uploadedAt,
          statementDate: s.statementDate,
          mode: s.mode,
          totalInvested: s.totalInvested,
          totalCurrentValue: s.totalCurrentValue,
          holdingsCount: s.holdingsCount,
          holdings: s.holdings ?? [],
        })),
        archivedAssets,
      })
    }

    if (event.httpMethod === 'POST') {
      const body = event.body ? JSON.parse(event.body) : {}
      const parsedHoldings: CasHoldingInput[] = Array.isArray(body.parsedHoldings)
        ? body.parsedHoldings
        : []
      const previousHoldings: CasHoldingInput[] = Array.isArray(body.previousHoldings)
        ? body.previousHoldings
        : []
      const mode = body.mode === 'merge' ? 'merge' : 'replace'
      const statementDate =
        typeof body.statementDate === 'string' && body.statementDate
          ? body.statementDate
          : new Date().toISOString().slice(0, 10)

      if (parsedHoldings.length === 0) {
        return json(400, { error: 'parsedHoldings is required and cannot be empty.' })
      }

      const now = new Date().toISOString()
      const totalInvested = parsedHoldings.reduce((sum, h) => sum + (Number(h.invested) || 0), 0)
      const totalCurrentValue = parsedHoldings.reduce(
        (sum, h) => sum + (Number(h.currentValue) || 0),
        0,
      )

      const insertRes = await snapshotsCol.insertOne({
        userId: user.uid,
        uploadedAt: now,
        statementDate,
        mode,
        totalInvested,
        totalCurrentValue,
        holdingsCount: parsedHoldings.length,
        holdings: parsedHoldings,
        folios: Array.isArray(body.folios) ? body.folios : [],
      })
      const snapshotId = insertRes.insertedId.toString()

      // Preserve older/exited assets:
      // 1) Any previous holding not present in the new CAS upload (or with 0 units in new CAS)
      // 2) Any holding inside parsedHoldings with 0 units (redeemed in CAS)
      const newKeys = new Set(parsedHoldings.map(assetKeyFor))
      const toArchive: CasHoldingInput[] = []

      for (const prev of previousHoldings) {
        if (!newKeys.has(assetKeyFor(prev))) {
          toArchive.push(prev)
        }
      }
      for (const h of parsedHoldings) {
        if ((Number(h.units) || 0) <= 0) {
          toArchive.push(h)
        }
      }

      for (const asset of toArchive) {
        const key = assetKeyFor(asset)
        await archivedCol.updateOne(
          { userId: user.uid, assetKey: key },
          {
            $set: {
              userId: user.uid,
              assetKey: key,
              name: asset.name,
              amc: asset.amc ?? null,
              folio: asset.folio ?? null,
              isin: asset.isin ?? null,
              schemeCode: asset.schemeCode ?? null,
              broker: asset.broker ?? null,
              units: Number(asset.units) || 0,
              invested: Number(asset.invested) || 0,
              currentValue: Number(asset.currentValue) || 0,
              nav: asset.nav ?? null,
              navDate: asset.navDate ?? null,
              snapshotDate: asset.snapshotDate || statementDate,
              sourceSnapshotId: snapshotId,
              archivedAt: now,
              transactions: Array.isArray(asset.transactions) ? asset.transactions : [],
            },
          },
          { upsert: true },
        )
      }

      return json(200, {
        ok: true,
        snapshotId,
        archivedCount: toArchive.length,
      })
    }

    if (event.httpMethod === 'DELETE') {
      const scope = event.queryStringParameters?.scope
      if (scope === 'all') {
        await Promise.all([
          snapshotsCol.deleteMany({ userId: user.uid }),
          archivedCol.deleteMany({ userId: user.uid }),
        ])
        return json(200, { ok: true, cleared: 'all' })
      }
      const id = event.queryStringParameters?.id || ''
      if (!ObjectId.isValid(id)) {
        return json(400, { error: 'Valid snapshot id is required.' })
      }
      await snapshotsCol.deleteOne({ _id: new ObjectId(id), userId: user.uid })
      return json(200, { ok: true, deletedId: id })
    }

    return json(405, { error: 'Method not allowed' })
  } catch (err) {
    return errorResponse(err)
  }
}

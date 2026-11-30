import { MongoClient, type Db } from 'mongodb'

let cachedClient: MongoClient | null = null
let cachedDb: Db | null = null
let indexesEnsured = false

export async function getDb(): Promise<Db> {
  const uri = process.env.MONGODB_URI
  if (!uri) {
    throw new Error('MONGODB_URI environment variable is not configured.')
  }
  const dbName = process.env.MONGODB_DB || 'mf_goal_tracker'

  if (cachedClient && cachedDb) {
    return cachedDb
  }

  const client = new MongoClient(uri, {
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 8000,
  })
  await client.connect()
  const db = client.db(dbName)

  if (!indexesEnsured) {
    await Promise.all([
      db.collection('goals').createIndex({ userId: 1, id: 1 }, { unique: true }),
      db.collection('portfolios').createIndex({ userId: 1 }, { unique: true }),
      db.collection('cas_snapshots').createIndex({ userId: 1, uploadedAt: -1 }),
      db.collection('archived_assets').createIndex({ userId: 1, assetKey: 1 }, { unique: true }),
    ]).catch(() => {
      // Index creation is best-effort on cold start
    })
    indexesEnsured = true
  }

  cachedClient = client
  cachedDb = db
  return db
}

import type { Handler } from '@netlify/functions'
import { requireAuth } from './_lib/auth'
import { getDb } from './_lib/db'
import { errorResponse, json, preflight } from './_lib/http'

export const handler: Handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return preflight()

  try {
    const user = await requireAuth(event)
    const db = await getDb()
    const portfoliosCol = db.collection('portfolios')
    const goalsCol = db.collection('goals')

    if (event.httpMethod === 'GET') {
      const [portfolio, goals] = await Promise.all([
        portfoliosCol.findOne({ userId: user.uid }, { projection: { _id: 0, userId: 0 } }),
        goalsCol
          .find({ userId: user.uid }, { projection: { _id: 0, userId: 0, userId_: 0 } })
          .sort({ createdAt: 1 })
          .toArray(),
      ])

      if (!portfolio && goals.length === 0) {
        return json(200, { exists: false, state: null })
      }

      const state = {
        version: 1,
        holdings: portfolio?.holdings ?? [],
        goals,
        allocations: portfolio?.allocations ?? {},
        snapshotXirr: portfolio?.snapshotXirr ?? 0,
        lastNavRefresh: portfolio?.lastNavRefresh ?? null,
        navError: portfolio?.navError ?? null,
        navFailedFunds: portfolio?.navFailedFunds ?? [],
        buckets: portfolio?.buckets ?? [],
        bucketsInitialized: portfolio?.bucketsInitialized === true,
        dateOfBirth: portfolio?.dateOfBirth,
        interestRates: portfolio?.interestRates,
        fdTdsPref: portfolio?.fdTdsPref,
        expenses: portfolio?.expenses ?? [],
        expenseBudgets: portfolio?.expenseBudgets ?? {},
        goalEvents: portfolio?.goalEvents ?? [],
        checkIns: portfolio?.checkIns ?? [],
        preCombine: portfolio?.preCombine ?? null,
        nominees: portfolio?.nominees ?? {},
        // Planner inputs + moved side settings (faults 42/46/48). Old docs
        // without them return undefined and the client fills defaults /
        // keeps its migrated local values — never a wipe.
        planner: portfolio?.planner,
        windfallSplits: portfolio?.windfallSplits,
        excludedSipIds: portfolio?.excludedSipIds,
        investLinks: portfolio?.investLinks,
        preferredBroker: portfolio?.preferredBroker,
        buyListDone: portfolio?.buyListDone,
        cashOutDone: portfolio?.cashOutDone,
        sips: portfolio?.sips ?? [],
        fundGroups: portfolio?.fundGroups ?? [],
        expenseAccounts: portfolio?.expenseAccounts ?? [],
        loans: portfolio?.loans ?? [],
        recurringExpenses: portfolio?.recurringExpenses ?? [],
        householdMembers: portfolio?.householdMembers ?? [],
      }

      return json(200, { exists: true, state, updatedAt: portfolio?.updatedAt ?? null })
    }

    if (event.httpMethod === 'PUT') {
      const body = event.body ? JSON.parse(event.body) : {}
      const s = body.state ?? body
      if (!s || typeof s !== 'object' || !Array.isArray(s.holdings)) {
        return json(400, { error: 'Invalid state payload.' })
      }

      const now = new Date().toISOString()
      await portfoliosCol.updateOne(
        { userId: user.uid },
        {
          $set: {
            userId: user.uid,
            holdings: s.holdings,
            allocations: s.allocations ?? {},
            snapshotXirr: Number(s.snapshotXirr) || 0,
            lastNavRefresh: s.lastNavRefresh ?? null,
            navError: s.navError ?? null,
            navFailedFunds: Array.isArray(s.navFailedFunds) ? s.navFailedFunds : [],
            buckets: Array.isArray(s.buckets) ? s.buckets : [],
            bucketsInitialized: s.bucketsInitialized === true,
            dateOfBirth: typeof s.dateOfBirth === 'string' ? s.dateOfBirth : undefined,
            interestRates: s.interestRates ?? undefined,
            fdTdsPref: s.fdTdsPref ?? undefined,
            expenses: Array.isArray(s.expenses) ? s.expenses : [],
            expenseBudgets: s.expenseBudgets ?? {},
            goalEvents: Array.isArray(s.goalEvents) ? s.goalEvents : [],
            checkIns: Array.isArray(s.checkIns) ? s.checkIns : [],
            preCombine: s.preCombine ?? null,
            nominees: s.nominees && typeof s.nominees === 'object' ? s.nominees : {},
            planner: s.planner && typeof s.planner === 'object' ? s.planner : {},
            windfallSplits: Array.isArray(s.windfallSplits) ? s.windfallSplits : undefined,
            excludedSipIds: Array.isArray(s.excludedSipIds) ? s.excludedSipIds : undefined,
            investLinks:
              s.investLinks && typeof s.investLinks === 'object' ? s.investLinks : undefined,
            preferredBroker:
              s.preferredBroker === 'groww' || s.preferredBroker === 'indmoney'
                ? s.preferredBroker
                : undefined,
            buyListDone:
              s.buyListDone && typeof s.buyListDone === 'object' ? s.buyListDone : undefined,
            cashOutDone:
              s.cashOutDone && typeof s.cashOutDone === 'object' ? s.cashOutDone : undefined,
            sips: Array.isArray(s.sips) ? s.sips : [],
            fundGroups: Array.isArray(s.fundGroups) ? s.fundGroups : [],
            expenseAccounts: Array.isArray(s.expenseAccounts) ? s.expenseAccounts : [],
            loans: Array.isArray(s.loans) ? s.loans : [],
            recurringExpenses: Array.isArray(s.recurringExpenses) ? s.recurringExpenses : [],
            householdMembers: Array.isArray(s.householdMembers) ? s.householdMembers : [],
            updatedAt: now,
          },
        },
        { upsert: true },
      )

      // Also sync individual goals if provided
      if (Array.isArray(s.goals)) {
        const incomingIds = new Set<string>()
        for (const g of s.goals) {
          if (g && typeof g.id === 'string' && typeof g.name === 'string') {
            incomingIds.add(g.id)
            await goalsCol.updateOne(
              { userId: user.uid, id: g.id },
              {
                $set: {
                  id: g.id,
                  name: g.name,
                  targetAmount: Number(g.targetAmount) || 0,
                  targetDate: typeof g.targetDate === 'string' ? g.targetDate : '',
                  monthlySip: Number(g.monthlySip) || 0,
                  note: typeof g.note === 'string' ? g.note : '',
                  ...(g.isRetirement ? { isRetirement: true } : { isRetirement: false }),
                  ...(g.isEmergency ? { isEmergency: true } : { isEmergency: false }),
                  ...(g.safe ? { safe: true } : { safe: false }),
                  ...(typeof g.icon === 'string' && g.icon ? { icon: g.icon } : { icon: null }),
                  userId: user.uid,
                  updatedAt: now,
                },
                $setOnInsert: { createdAt: now },
              },
              { upsert: true },
            )
          }
        }
        await goalsCol.deleteMany({
          userId: user.uid,
          id: { $nin: Array.from(incomingIds) },
        })
      }

      return json(200, { ok: true, updatedAt: now })
    }

    return json(405, { error: 'Method not allowed' })
  } catch (err) {
    return errorResponse(err)
  }
}

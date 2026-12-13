import { useMemo, useState } from 'react'
import { fmtDate, inr, pct, signedInr } from '../lib/format'
import {
  computeMoneySaver,
  insuranceMultiple,
  type FundVerdict,
} from '../lib/moneySaver'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'

interface MoneySaverTabProps {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  nominees?: Record<string, string>
  fdTdsRate?: 10 | 20
  /** User-set monthly expenses; null when never set (never assumed). */
  monthlyExpense: number | null
  onSaveMonthlyExpense: (n: number) => void
  onOpenHolding: (holdingId: string) => void
  onOpenGoals: () => void
  onOpenAnalysis: () => void
}

const COVER_KEY = 'mf-goal-tracker-money-saver-term-cover'

function loadCover(): number | null {
  try {
    const v = Number(localStorage.getItem(COVER_KEY))
    return Number.isFinite(v) && v > 0 ? v : null
  } catch {
    return null
  }
}

function loadTakeHome(): number | null {
  try {
    const v = Number(localStorage.getItem('mf-goal-tracker-take-home'))
    return Number.isFinite(v) && v > 0 ? v : null
  } catch {
    return null
  }
}

function SectionHead({ n, title, sub }: { n: number; title: string; sub: string }) {
  return (
    <>
      <div className="gt-sec-head">
        <h3>
          {n}. {title}
        </h3>
      </div>
      <p className="gt-sub" style={{ marginTop: 2 }}>
        {sub}
      </p>
    </>
  )
}

const VERDICT: Record<FundVerdict, { label: string; pill: string }> = {
  keep: { label: 'Keep ✓', pill: 'gt-pill-green' },
  watch: { label: 'Watch', pill: 'gt-pill-amber' },
  'too-early': { label: 'Too early', pill: 'gt-pill-grey' },
  'no-history': { label: 'No history', pill: 'gt-pill-grey' },
}

/**
 * Money saver — 8 read-only checks over existing state (Dec 2026).
 * Additive screen: it reads holdings/goals/tax lots through moneySaver.ts
 * and changes no existing calculation. The only values it stores are its
 * own term-cover input (localStorage) and, on explicit save, the shared
 * monthly-expense planner input.
 */
export default function MoneySaverTab({
  holdings,
  goals,
  allocations,
  buckets,
  nominees,
  fdTdsRate,
  monthlyExpense,
  onSaveMonthlyExpense,
  onOpenHolding,
  onOpenGoals,
  onOpenAnalysis,
}: MoneySaverTabProps) {
  const [cover, setCover] = useState<number | null>(loadCover)
  const [coverDraft, setCoverDraft] = useState('')
  const [expenseDraft, setExpenseDraft] = useState('')
  const takeHome = useMemo(loadTakeHome, [])

  const r = useMemo(
    () =>
      computeMoneySaver({
        holdings,
        goals,
        allocations,
        buckets,
        nominees,
        monthlyExpense,
        fdTdsRate,
      }),
    [holdings, goals, allocations, buckets, nominees, monthlyExpense, fdTdsRate],
  )

  const multiple = insuranceMultiple(cover, takeHome)
  const best = r.tax.harvest.bestCandidate

  const saveCover = () => {
    const v = Number(coverDraft.replace(/[^0-9.]/g, ''))
    if (!Number.isFinite(v) || v <= 0) return
    setCover(v)
    setCoverDraft('')
    try {
      localStorage.setItem(COVER_KEY, String(v))
    } catch {
      // ignore
    }
  }

  const saveExpense = () => {
    const v = Number(expenseDraft.replace(/[^0-9.]/g, ''))
    if (!Number.isFinite(v) || v <= 0) return
    onSaveMonthlyExpense(v)
    setExpenseDraft('')
  }

  return (
    <div>
      <div className="gt-hero-label">Money saver</div>
      <div className="gt-hero-num">{inr(r.heroEstSavingPerYear)}/yr</div>
      <p className="gt-sub" style={{ marginTop: 6 }}>
        Estimated saving + tax protected if you act on the checks below. Estimate from your
        holdings — each section shows its basis.
      </p>

      {/* 1. Regular → Direct leak */}
      <SectionHead
        n={1}
        title="Regular → Direct leak"
        sub="Expense-ratio leak per fund, every year, zero market risk."
      />
      {r.regularLeak.rows.length === 0 ? (
        <div className="gt-banner green">
          <b>₹0 leak — you are on Direct ✓</b>
          <p>
            No Regular plan found in your mutual funds ({r.regularLeak.directCount} Direct holding
            {r.regularLeak.directCount === 1 ? '' : 's'} checked).
          </p>
        </div>
      ) : (
        <>
          <div className="gt-rows">
            {r.regularLeak.rows.map((row) => (
              <button
                key={row.holdingId}
                type="button"
                className="gt-row"
                onClick={() => onOpenHolding(row.holdingId)}
              >
                <span className="main">
                  <b>{row.name}</b>
                  <span>
                    {row.explicitRegular
                      ? 'Regular plan'
                      : "No 'Direct' in scheme name — verify plan type"}
                    {row.context ? ` · ${row.context}` : ''} · Current value {inr(row.currentValue)}
                  </span>
                </span>
                <span className="amt">
                  <b>Save ≈ {inr(row.estLeakPerYear)}/yr</b>
                  <span>est. leak</span>
                </span>
              </button>
            ))}
            <div className="gt-row">
              <span className="main">
                <b>All funds total</b>
                <span>Estimated yearly leak</span>
              </span>
              <span className="amt">
                <b>≈ {inr(r.regularLeak.totalEstLeakPerYear)}/yr</b>
              </span>
            </div>
          </div>
          <p className="gt-sub" style={{ marginTop: 8 }}>
            Estimate assumes a {r.regularLeak.gapAssumptionPct}%/yr Regular–Direct expense gap —
            expense ratios are not stored in the app, so check the actual gap before switching.
            Switch checklist: exit load first, then tax (short vs long term), switch within the
            same AMC where possible, and move the SIP to the Direct plan.
          </p>
        </>
      )}

      {/* 2. Tax calendar + loss harvest */}
      <SectionHead
        n={2}
        title="Tax calendar + loss harvest"
        sub="Never miss the 31 Mar exemption, advance tax or TDS."
      />
      <div className="gt-rows">
        <div className="gt-row">
          <span className="main">
            <b>LTCG exemption left</b>
            <span>
              {r.tax.fyLabel} · harvest by {fmtDate(r.tax.fyEndDate)} ({r.tax.daysToFyEnd} days
              left)
            </span>
          </span>
          <span className="amt">
            <b>{inr(r.tax.exemptionRemaining)} left</b>
            <span>of {inr(r.tax.exemptionLimit)}</span>
          </span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Unrealised gains</b>
            <span>
              Long-term {signedInr(r.tax.unrealisedLtcg)} · Short-term{' '}
              {signedInr(r.tax.unrealisedStcg)}
              {r.tax.noHistoryCount > 0
                ? ` · ${r.tax.noHistoryCount} holding${r.tax.noHistoryCount === 1 ? '' : 's'} without transaction history excluded`
                : ''}
            </span>
          </span>
          <span className="amt">
            <b>{signedInr(r.tax.unrealisedLtcg + r.tax.unrealisedStcg)}</b>
            <span>total gain</span>
          </span>
        </div>
        {best && r.tax.harvest.hasWorthwhileHarvest ? (
          <button type="button" className="gt-row" onClick={onOpenAnalysis}>
            <span className="main">
              <b>Harvest candidate: {best.name}</b>
              <span>
                Redeem ≈ {inr(best.suggestedAmount)} of long-term units before{' '}
                {fmtDate(r.tax.fyEndDate)} — see Tax lots in Analysis
              </span>
            </span>
            <span className="amt">
              <b>Save ≈ {inr(best.taxSaved)}</b>
              <span>future tax</span>
            </span>
          </button>
        ) : (
          <div className="gt-row">
            <span className="main">
              <b>Harvest candidate</b>
              <span>
                {r.tax.exemptionRemaining <= 0
                  ? 'Exemption already used this year'
                  : 'No worthwhile long-term gain to harvest right now'}
              </span>
            </span>
            <span className="amt">
              <b>—</b>
            </span>
          </div>
        )}
        <div className="gt-row">
          <span className="main">
            <b>Loss booking</b>
            <span>
              {r.tax.losses.length === 0
                ? 'No unrealised losses in your lots'
                : `Book losses to offset gains before ${fmtDate(r.tax.fyEndDate)} · short-term ${signedInr(r.tax.totalStLoss)} · long-term ${signedInr(r.tax.totalLtLoss)}`}
            </span>
          </span>
          <span className="amt">
            <b>{r.tax.estLossBookingSaving > 0 ? `Save ≈ ${inr(r.tax.estLossBookingSaving)}` : '—'}</b>
            <span>{r.tax.estLossBookingSaving > 0 ? 'est., if offset' : 'nothing to offset'}</span>
          </span>
        </div>
        {r.tax.losses.slice(0, 5).map((loss) => (
          <button
            key={loss.holdingId}
            type="button"
            className="gt-row"
            onClick={() => onOpenHolding(loss.holdingId)}
          >
            <span className="main">
              <b>{loss.name}</b>
              <span>
                {loss.context ? `${loss.context} · ` : ''}
                {loss.stLoss < 0 ? `Short-term loss ${signedInr(loss.stLoss)}` : ''}
                {loss.stLoss < 0 && loss.ltLoss < 0 ? ' · ' : ''}
                {loss.ltLoss < 0 ? `Long-term loss ${signedInr(loss.ltLoss)}` : ''}
              </span>
            </span>
            <span className="amt">
              <b>{signedInr(loss.stLoss + loss.ltLoss)}</b>
              <span>unrealised loss</span>
            </span>
          </button>
        ))}
        <div className="gt-row">
          <span className="main">
            <b>FD interest TDS</b>
            <span>
              {r.tax.fdTds.length === 0
                ? 'No FD entries'
                : `${r.tax.fdTdsRate}% TDS on interest · check Form 15G if your total income is below the taxable limit`}
            </span>
          </span>
          <span className="amt">
            <b>{r.tax.fdTds.length > 0 ? `≈ ${inr(r.tax.totalEstFdTds)}/yr` : '—'}</b>
            <span>est. TDS</span>
          </span>
        </div>
        {r.tax.fdTds.map((fd) => (
          <button
            key={fd.holdingId}
            type="button"
            className="gt-row"
            onClick={() => onOpenHolding(fd.holdingId)}
          >
            <span className="main">
              <b>{fd.name}</b>
              <span>
                Principal {inr(fd.principal)}
                {fd.ratePct != null
                  ? ` · ${fd.ratePct}% · est. yearly interest ${inr(fd.estYearlyInterest ?? 0)}`
                  : ' · rate not added — TDS cannot be estimated'}
              </span>
            </span>
            <span className="amt">
              <b>{fd.estTds != null ? `≈ ${inr(fd.estTds)}` : '—'}</b>
              <span>est. TDS/yr</span>
            </span>
          </button>
        ))}
        <div className="gt-row">
          <span className="main">
            <b>Advance tax</b>
            <span>Next instalment date (15 Jun / 15 Sep / 15 Dec / 15 Mar)</span>
          </span>
          <span className="amt">
            <b>{fmtDate(r.tax.nextAdvanceTaxDate)}</b>
          </span>
        </div>
      </div>
      <p className="gt-sub" style={{ marginTop: 8 }}>
        Estimates only, not tax advice. TDS estimate assumes yearly interest ≈ principal × rate;
        banks deduct TDS only above the yearly interest threshold, and actual TDS depends on total
        interest across banks and PAN status.
      </p>

      {/* 3. Nominee + KYC check */}
      <SectionHead n={3} title="Nominee + KYC check" sub="Every holding should name a nominee." />
      {r.nominee.missing.length > 0 ? (
        <div className="gt-banner amber">
          <b>
            {r.nominee.missing.length} holding{r.nominee.missing.length === 1 ? '' : 's'} missing
            nominee
          </b>
          <p>Tap a holding to open it and add the nominee name.</p>
        </div>
      ) : (
        <div className="gt-banner green">
          <b>All holdings have a nominee recorded ✓</b>
          <p>Nothing outstanding for family to chase.</p>
        </div>
      )}
      <div className="gt-rows">
        <div className="gt-row">
          <span className="main">
            <b>Mutual fund folios</b>
            <span>
              {r.nominee.mfFolioTotal} folio{r.nominee.mfFolioTotal === 1 ? '' : 's'}
            </span>
          </span>
          <span className="amt">
            <b>
              {r.nominee.mfFolioDone} done
              {r.nominee.mfFolioTotal - r.nominee.mfFolioDone > 0
                ? ` · ${r.nominee.mfFolioTotal - r.nominee.mfFolioDone} missing`
                : ''}
            </b>
          </span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Other holdings</b>
            <span>
              {r.nominee.otherTotal} entr{r.nominee.otherTotal === 1 ? 'y' : 'ies'} (FD, RD, PPF,
              EPF, gold, stocks…)
            </span>
          </span>
          <span className="amt">
            <b>
              {r.nominee.otherDone} done
              {r.nominee.otherTotal - r.nominee.otherDone > 0
                ? ` · ${r.nominee.otherTotal - r.nominee.otherDone} missing`
                : ''}
            </b>
          </span>
        </div>
        {r.nominee.missing.map((row) => (
          <button
            key={row.holdingId}
            type="button"
            className="gt-row"
            onClick={() => onOpenHolding(row.holdingId)}
          >
            <span className="main">
              <b>{row.name}</b>
              <span>
                {row.typeLabel}
                {row.context ? ` · ${row.context}` : ''} · Nominee not added
              </span>
            </span>
            <span className="amt">
              <b>{inr(row.currentValue)}</b>
              <span>current value</span>
            </span>
          </button>
        ))}
      </div>
      <p className="gt-sub" style={{ marginTop: 8 }}>
        KYC status is not stored in the app — verify KYC on MFCentral or your AMC portal. Standard
        CAS PDFs do not include nominee names, so a folio can show missing here even if the AMC has
        one recorded.
      </p>

      {/* 4. Fund health check */}
      <SectionHead
        n={4}
        title="Fund health check"
        sub="Switch only if underperformance beats exit load + tax."
      />
      {r.fundHealth.length === 0 ? (
        <p className="gt-sub">No mutual funds with a known current value yet.</p>
      ) : (
        <div className="gt-rows">
          {r.fundHealth.map((row) => (
            <button
              key={row.holdingId}
              type="button"
              className="gt-row"
              onClick={() => onOpenHolding(row.holdingId)}
            >
              <span className="main">
                <b>{row.name}</b>
                <span>
                  {row.context ? `${row.context} · ` : ''}
                  {row.realXirr != null
                    ? `Real XIRR ${pct(row.realXirr * 100, 1)} p.a. (after inflation)`
                    : 'Real XIRR not available'}
                  {row.yearsHeld != null ? ` · held ${row.yearsHeld.toFixed(1)} yrs` : ''}
                  {row.verdict === 'watch' && row.switchCost != null
                    ? ` · switch cost ≈ ${inr(row.switchCost)} (exit load ${inr(row.exitLoad ?? 0)} + tax ${inr(row.switchTax ?? 0)}, before LTCG exemption)`
                    : ''}
                </span>
              </span>
              <span className="amt">
                <span className={`gt-pill ${VERDICT[row.verdict].pill}`}>
                  {VERDICT[row.verdict].label}
                </span>
                <span>Current value {inr(row.currentValue)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <p className="gt-sub" style={{ marginTop: 8 }}>
        Basis: your inflation-adjusted return (real XIRR, same figure as Holdings). Watch = behind
        inflation after a year or more. The app stores no benchmark or category returns, so this
        cannot judge a fund against its peers — switch only if a better fund's edge beats the
        switch cost shown.
      </p>

      {/* 5. Overlap detector */}
      <SectionHead
        n={5}
        title="Overlap detector"
        sub="Duplicate funds split your money, not risk."
      />
      {r.overlap.length === 0 ? (
        <div className="gt-banner green">
          <b>No duplicate folios found ✓</b>
          <p>Each scheme is held in a single folio.</p>
        </div>
      ) : (
        <div className="gt-rows">
          {r.overlap.map((group) => (
            <div key={group.schemeName}>
              <div className="gt-row">
                <span className="main">
                  <b>
                    {group.schemeName} × {group.count} folios
                  </b>
                  <span>Same scheme, {group.count} folios — consolidate into one folio, keep goal links</span>
                </span>
                <span className="amt">
                  <b>{inr(group.totalCurrent)}</b>
                  <span>current value</span>
                </span>
              </div>
              {group.rows.map((row) => (
                <button
                  key={row.holdingId}
                  type="button"
                  className="gt-row"
                  onClick={() => onOpenHolding(row.holdingId)}
                >
                  <span className="main">
                    <b>{row.context ?? 'No goal linked'}</b>
                    <span>Invested {inr(row.invested)}</span>
                  </span>
                  <span className="amt">
                    <b>{inr(row.currentValue)}</b>
                    <span>current value</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      <p className="gt-sub" style={{ marginTop: 8 }}>
        This detects the same scheme in multiple folios. True portfolio overlap % between different
        funds needs fund portfolio data, which the app does not store.
      </p>

      {/* 6. Maturity alerts */}
      <SectionHead
        n={6}
        title="Maturity alerts"
        sub="FD/RD/PPF ending soon — reinvest before money sits idle."
      />
      {r.maturity.rows.length === 0 ? (
        <p className="gt-sub">
          No maturities recorded.
          {r.maturity.missingDateCount > 0
            ? ` ${r.maturity.missingDateCount} FD/RD/PPF entr${r.maturity.missingDateCount === 1 ? 'y has' : 'ies have'} no maturity or opened date — add it in Holdings to see alerts here.`
            : ''}
        </p>
      ) : (
        <div className="gt-rows">
          {r.maturity.rows.map((row) => (
            <button
              key={row.holdingId}
              type="button"
              className="gt-row"
              onClick={() => onOpenHolding(row.holdingId)}
            >
              <span className="main">
                <b>{row.name}</b>
                <span>
                  {row.typeLabel} ·{' '}
                  {row.daysLeft < 0
                    ? `Matured ${fmtDate(row.maturityDate)} — decide renewal or goal`
                    : row.daysLeft === 0
                      ? `Matures today, ${fmtDate(row.maturityDate)}`
                      : `Matures ${fmtDate(row.maturityDate)} · in ${row.daysLeft} days`}
                  {row.interest != null ? ` · interest ≈ ${inr(row.interest)}` : ''}
                </span>
              </span>
              <span className="amt">
                <b>
                  {row.amountIsEstimate ? '≈ ' : ''}
                  {inr(row.amount)}
                </b>
                <span>{row.amountIsEstimate ? 'maturity amount (est.)' : 'current value'}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {r.maturity.missingDateCount > 0 && r.maturity.rows.length > 0 && (
        <p className="gt-sub" style={{ marginTop: 8 }}>
          {r.maturity.missingDateCount} FD/RD/PPF entr
          {r.maturity.missingDateCount === 1 ? 'y has' : 'ies have'} no maturity or opened date —
          add it in Holdings to see {r.maturity.missingDateCount === 1 ? 'it' : 'them'} here.
        </p>
      )}

      {/* 7. Emergency + insurance gap */}
      <SectionHead n={7} title="Emergency + insurance gap" sub="Safety net in one screen." />
      <div className="gt-rows">
        <div className="gt-row">
          <span className="main">
            <b>Emergency cover</b>
            <span>
              {r.emergency.goalName
                ? `${r.emergency.goalName} · Current value ${inr(r.emergency.current)}${r.emergency.target ? ` of ${inr(r.emergency.target)} target` : ''}`
                : 'No emergency goal yet — create one in Goals'}
            </span>
          </span>
          <span className="amt">
            <b>
              {r.emergency.monthsCover != null
                ? `${r.emergency.monthsCover.toFixed(1)} months`
                : r.emergency.progressPct != null
                  ? `${Math.round(r.emergency.progressPct)}% funded`
                  : '—'}
            </b>
            <span>Target {r.emergency.targetMonths} months</span>
          </span>
        </div>
        {r.emergency.monthsCover != null && r.emergency.gapToTargetMonths != null && (
          <div className="gt-row">
            <span className="main">
              <b>Gap to {r.emergency.targetMonths} months</b>
              <span>At monthly expenses of {inr(r.emergency.monthlyExpense ?? 0)}</span>
            </span>
            <span className="amt">
              <b>{r.emergency.gapToTargetMonths > 0 ? inr(r.emergency.gapToTargetMonths) : 'Covered ✓'}</b>
              <span>still needed</span>
            </span>
          </div>
        )}
        <div className="gt-row">
          <span className="main">
            <b>Term insurance</b>
            <span>
              {cover != null
                ? `Cover ${inr(cover)}${multiple != null ? ` · ${multiple.toFixed(1)}× annual take-home` : ''} · rule of thumb 10–15× annual income`
                : 'Cover not added — the app stores no insurance data'}
            </span>
          </span>
          <span className="amt">
            <b>{cover != null ? inr(cover) : 'Not added'}</b>
            <span>term cover</span>
          </span>
        </div>
      </div>
      {r.emergency.monthlyExpense == null && (
        <div className="gt-field">
          <label htmlFor="ms-expense">Monthly expenses (₹) — to see months of cover</label>
          <input
            id="ms-expense"
            inputMode="numeric"
            placeholder="e.g. 50000"
            value={expenseDraft}
            onChange={(e) => setExpenseDraft(e.target.value)}
          />
          <button type="button" className="gt-btn small" onClick={saveExpense}>
            Save monthly expenses
          </button>
        </div>
      )}
      <div className="gt-field">
        <label htmlFor="ms-cover">{cover != null ? 'Update term cover (₹)' : 'Add term cover (₹)'}</label>
        <input
          id="ms-cover"
          inputMode="numeric"
          placeholder="e.g. 10000000 for ₹1 Cr"
          value={coverDraft}
          onChange={(e) => setCoverDraft(e.target.value)}
        />
        <button type="button" className="gt-btn small" onClick={saveCover}>
          Save term cover
        </button>
      </div>
      {takeHome == null && cover != null && (
        <p className="gt-sub" style={{ marginTop: 8 }}>
          Add take-home pay in Expenses to see cover as a multiple of annual income.
        </p>
      )}

      {/* 8. Goal rescue */}
      <SectionHead n={8} title="Goal rescue" sub="Behind goals get the exact fix." />
      {r.rescue.length === 0 ? (
        <div className="gt-banner green">
          <b>No goal is behind ✓</b>
          <p>Every goal is funded or on track at its current SIP.</p>
        </div>
      ) : (
        <div className="gt-rows">
          {r.rescue.map((row) => (
            <button key={row.goalId} type="button" className="gt-row" onClick={onOpenGoals}>
              <span className="main">
                <b>{row.name}</b>
                <span>
                  {Math.round(row.progressPct)}% funded ·{' '}
                  {row.monthsLeft > 0 ? `${row.monthsLeft} months left` : 'target date reached'} ·
                  Current value {inr(row.current)} of {inr(row.target)} · Gap {inr(row.gap)}
                  {row.extendMonths != null && row.extendMonths > 0
                    ? ` · or extend ${row.extendMonths} month${row.extendMonths === 1 ? '' : 's'} at current SIP`
                    : ''}
                </span>
              </span>
              <span className="amt">
                <b>
                  {row.currentSip > 0
                    ? `+${inr(row.extraSip)}/mo`
                    : `Start SIP ${inr(row.sipNeededTotal)}/mo`}
                </b>
                <span>
                  {row.currentSip > 0
                    ? `extra SIP (now ${inr(row.currentSip)}/mo)`
                    : 'SIP needed'}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      <p className="gt-sub" style={{ marginTop: 8 }}>
        Extra SIP assumes 10% p.a. returns (same basis as the Goals screen); extend-months assumes
        11% p.a. at the current SIP (same basis as the On track check). Illustrative, not a
        guarantee.
      </p>
    </div>
  )
}

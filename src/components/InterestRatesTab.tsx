import { useEffect, useState } from 'react'
import type { Holding, InterestRatesConfig } from '../lib/types'
import { fmtDate, inr } from '../lib/format'
import { haptics } from '../lib/haptics'
import { rateNote, rateStale, resolveInterestRates, updateRateEntry } from '../lib/rates'

function addMonthsIso(iso: string, months: number): string {
  const parts = iso.split('-').map(Number)
  if (parts.length !== 3 || parts.some(Number.isNaN)) return ''
  const [y, m, d] = parts
  const dt = new Date(y, m - 1 + months, 1)
  const last = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate()
  dt.setDate(Math.min(d, last))
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

export function ppfMaturityFromOpened(opened: string, extensions = 0): string {
  if (!opened) return ''
  const parts = opened.split('-').map(Number)
  if (parts.length !== 3 || parts.some(Number.isNaN)) return ''
  const [y, m] = parts
  const fyEndYear = m >= 4 ? y + 1 : y
  const base = `${fyEndYear + 15}-03-31`
  return extensions > 0 ? addMonthsIso(base, extensions * 5 * 12) : base
}

export function projectPpfValue(
  balance: number,
  opened: string,
  ratePct: number,
  extensions = 0,
  extendDeposits = true,
  plannedYearly = 0,
): number | null {
  const matIso = ppfMaturityFromOpened(opened, extensions)
  if (!matIso) return null
  const mat = new Date(`${matIso}T00:00:00`)
  const base = new Date(`${ppfMaturityFromOpened(opened, 0)}T00:00:00`)
  const now = Date.now()
  const r = ratePct / 100
  const yearsTo = (d: Date) => Math.max(0, (d.getTime() - now) / (365.25 * 24 * 3600 * 1000))
  const withDeposits = (years: number) => {
    let fv = balance * Math.pow(1 + r, years)
    if (plannedYearly > 0) {
      fv += r > 0 ? plannedYearly * ((Math.pow(1 + r, years) - 1) / r) * (1 + r) : plannedYearly * years
    }
    return fv
  }
  if (extensions > 0 && !extendDeposits && plannedYearly > 0) {
    return withDeposits(yearsTo(base)) * Math.pow(1 + r, Math.max(0, yearsTo(mat) - yearsTo(base)))
  }
  return withDeposits(yearsTo(mat))
}

export function projectEpfValue(balance: number, ratePct: number): number | null {
  if (!(balance > 0)) return null
  const targetMs = new Date(2058, 6, 22).getTime()
  const years = Math.max(0, (targetMs - Date.now()) / (365.25 * 24 * 3600 * 1000))
  return balance * Math.pow(1 + ratePct / 100, years)
}

export default function InterestRatesTab({
  holdings,
  interestRates,
  onSaveRates,
  onShowNotice,
}: {
  holdings: Holding[]
  interestRates?: InterestRatesConfig
  onSaveRates: (next: InterestRatesConfig) => void
  onShowNotice?: (msg: string) => void
}) {
  const resolved = resolveInterestRates(interestRates)
  const [ppfInput, setPpfInput] = useState(String(resolved.ppf.rate))
  const [epfInput, setEpfInput] = useState(String(resolved.epf.rate))

  useEffect(() => {
    setPpfInput(String(resolved.ppf.rate))
    setEpfInput(String(resolved.epf.rate))
  }, [resolved.ppf.rate, resolved.epf.rate])

  const ppfItems = holdings.filter((h) => (h.assetType ?? 'mf') === 'ppf' && !h.hidden && !h.valuePending)
  const ppfBal = ppfItems.reduce((s, h) => s + h.currentValue, 0)
  const ppfPrimary = ppfItems[0]
  const ppfProj = ppfPrimary?.purchaseDate
    ? projectPpfValue(
        ppfBal,
        ppfPrimary.purchaseDate,
        resolved.ppf.rate,
        ppfPrimary.ppfExtensions ?? 0,
        ppfPrimary.ppfExtendDeposits ?? true,
        ppfPrimary.ppfPlannedYearly ?? 0,
      )
    : null

  const epfItems = holdings.filter((h) => (h.assetType ?? 'mf') === 'epf' && !h.hidden && !h.valuePending)
  const epfBal = epfItems.reduce((s, h) => s + h.currentValue, 0)
  const epfProj = projectEpfValue(epfBal, resolved.epf.rate)

  const handleSave = (key: 'ppf' | 'epf') => {
    const raw = key === 'ppf' ? ppfInput : epfInput
    const val = parseFloat(raw)
    if (raw.trim() === '' || !(val >= 0) || val > 20) {
      onShowNotice?.('Enter a rate between 0 and 20%')
      return
    }
    const next = updateRateEntry(resolved, key, val)
    onSaveRates(next)
    haptics.success()
    const proj =
      key === 'ppf'
        ? ppfPrimary?.purchaseDate
          ? projectPpfValue(
              ppfBal,
              ppfPrimary.purchaseDate,
              val,
              ppfPrimary.ppfExtensions ?? 0,
              ppfPrimary.ppfExtendDeposits ?? true,
              ppfPrimary.ppfPlannedYearly ?? 0,
            )
          : null
        : projectEpfValue(epfBal, val)
    onShowNotice?.(
      `${key === 'ppf' ? 'PPF' : 'EPF'} rate saved · ${val}% p.a.${proj != null ? ` · projection now ${inr(proj)}` : ' · projections updated'}`,
    )
  }

  const renderPanel = (
    key: 'ppf' | 'epf',
    title: string,
    tone: 'green' | 'violet',
    iconPath: string,
    inputVal: string,
    setInputVal: (v: string) => void,
    projLabel: string,
    projVal: number | null,
    projEmpty: string,
  ) => {
    const r = resolved[key]
    const stale = rateStale(r)
    return (
      <div className="gt-acct-panel">
        <div className="gt-rate-head">
          <span className={`ic gt-ic-${tone}`} aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d={iconPath} />
            </svg>
          </span>
          <span className="main">
            <b>{title}</b>
            <span>As of {r.asOf} · {rateNote(key, r)}</span>
          </span>
          <span className="amt">
            <b>{r.rate}% p.a.</b>
          </span>
        </div>

        {stale && (
          <div className="gt-banner amber" style={{ marginTop: 12 }}>
            <b>Rate may be revised — check and update</b>
            <p>Next review (~{fmtDate(r.nextReview)}) has passed since it was last checked.</p>
          </div>
        )}

        <div className="gt-field">
          <label htmlFor={`rate-${key}`}>{title} (% p.a.)</label>
          <input
            id={`rate-${key}`}
            inputMode="decimal"
            aria-label={`${title} in percent per annum`}
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
          />
        </div>

        <div className="gt-row">
          <span className="main">
            <b>As of</b>
            <span>{rateNote(key, r)}</span>
          </span>
          <span className="amt"><b>{r.asOf}</b></span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Last checked</b>
            <span>Next review ~{fmtDate(r.nextReview)}</span>
          </span>
          <span className="amt"><b>{fmtDate(r.lastChecked)}</b></span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>{projLabel}</b>
            <span>{projVal != null ? `At ${r.rate}% p.a. — updates when you save a new rate` : projEmpty}</span>
          </span>
          <span className="amt"><b>{projVal != null ? inr(projVal) : '—'}</b></span>
        </div>

        <button type="button" className="gt-btn" onClick={() => handleSave(key)}>
          Save {key.toUpperCase()} rate
        </button>
      </div>
    )
  }

  return (
    <div>
      <p className="gt-sub" style={{ margin: '4px 0 0' }}>
        PPF and EPF rates change by government declaration, so they are never hard-coded. Edit a rate here and every projection that uses it updates.
      </p>

      {renderPanel(
        'ppf',
        'PPF rate',
        'green',
        'M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Z',
        ppfInput,
        setPpfInput,
        'Projected PPF maturity value',
        ppfProj,
        'Add the PPF opened date to see the projection',
      )}

      {renderPanel(
        'epf',
        'EPF rate',
        'violet',
        'M3 8a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8Zm6-1V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1M3 13h7m4 0h7M10 11.5h4V15h-4z',
        epfInput,
        setEpfInput,
        'Projected EPF value at age 58',
        epfProj,
        'Add an EPF contribution to see the projection',
      )}

      <p className="gt-sub" style={{ margin: '16px 0 0' }}>
        Bank FD and RD rates are per deposit — each one keeps the rate you entered on its form.
      </p>
    </div>
  )
}

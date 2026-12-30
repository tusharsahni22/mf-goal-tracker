import { useMemo, useState } from 'react'
import { buildYearReview, lastCompletedReviewYear } from '../lib/yearReview'
import { haptics } from '../lib/haptics'
import { useNavHistories } from '../lib/useNavHistory'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'

interface YearReviewProps {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  onDone?: () => void
  inflationPct?: number
}

function SlideIcon({ name }: { name: string }) {
  const path =
    name === 'layers'
      ? 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5'
      : name === 'chart'
        ? 'M4 20V10m6 10V4m6 16v-7m4 7H2'
        : name === 'trophy'
          ? 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-4.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z'
          : 'M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Z'
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  )
}

export default function YearReview({
  holdings,
  goals,
  allocations,
  buckets,
  onDone,
  inflationPct = 6,
}: YearReviewProps) {
  // Review year = last completed calendar year, labelled as such in the
  // heading and slides (fault 22). NAV histories let the XIRR value
  // holdings at 31 Dec of that year instead of mixing in today's value.
  const year = lastCompletedReviewYear()
  const schemeCodes = useMemo(
    () => holdings.map((h) => h.schemeCode).filter((c): c is number => c != null),
    [holdings],
  )
  const { data: histories, loading: historiesLoading } = useNavHistories(schemeCodes)
  const review = useMemo(
    () =>
      buildYearReview(holdings, goals, allocations, buckets, {
        year,
        histories,
        historiesLoading,
        inflationPct,
      }),
    [holdings, goals, allocations, buckets, year, histories, historiesLoading, inflationPct],
  )
  const [slideIdx, setSlideIdx] = useState(0)
  const [copied, setCopied] = useState(false)

  if (holdings.length === 0 || review.slides.length === 0) {
    return (
      <div className="gt-banner gold">
        <b>Your first review arrives in January</b>
        <p>Import your Detailed CAS so your annual money summary can be generated.</p>
      </div>
    )
  }

  const s = review.slides[Math.min(slideIdx, review.slides.length - 1)]
  const isLast = slideIdx >= review.slides.length - 1

  const markViewed = () => {
    try {
      localStorage.setItem(`mf-goal-tracker-review-viewed-${year}`, 'true')
    } catch {
      // ignore
    }
    onDone?.()
  }

  const handleShare = async () => {
    const text = review.slides.map((sl) => `${sl.label}: ${sl.big} — ${sl.body}`).join('\n')
    try {
      if (navigator.share) {
        await navigator.share({ title: `My ${year} in money (last completed year)`, text })
      } else {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2500)
      }
    } catch {
      // ignore
    }
  }

  return (
    <div>
      <div className="gt-hero-label" style={{ textAlign: 'center' }}>
        Year in review · {year}
      </div>
      <p className="gt-sub" style={{ textAlign: 'center', marginTop: 2 }}>
        Last completed calendar year · valued at 31 Dec {year}
      </p>
      <div className="gt-big-slide">
        <div className="orb">
          <SlideIcon name={s.icon} />
        </div>
        <div className="gt-hero-label">{s.label}</div>
        <div className="big">{s.big}</div>
        <p className="gt-sub" style={{ maxWidth: 300, margin: '0 auto' }}>
          {s.body}
        </p>
        <div className="gt-dots">
          {review.slides.map((sl, i) => (
            <button
              key={sl.id}
              type="button"
              aria-label={`Slide ${i + 1}`}
              className={i === slideIdx ? 'on' : ''}
              onClick={() => {
                haptics.tap()
                setSlideIdx(i)
              }}
            />
          ))}
        </div>
      </div>

      <div className="gt-btn-row">
        <button
          type="button"
          className="gt-btn ghost"
          style={{ opacity: slideIdx === 0 ? 0.4 : 1 }}
          disabled={slideIdx === 0}
          onClick={() => {
            haptics.tap()
            setSlideIdx((i) => Math.max(0, i - 1))
          }}
        >
          Back
        </button>
        <button
          type="button"
          className="gt-btn"
          onClick={() => {
            haptics.tap()
            if (isLast) {
              markViewed()
            } else {
              setSlideIdx((i) => Math.min(review.slides.length - 1, i + 1))
            }
          }}
        >
          {isLast ? 'Finish' : 'Next'}
        </button>
      </div>

      {isLast && (
        <button
          type="button"
          className="gt-btn ghost"
          onClick={() => void handleShare()}
        >
          {copied ? 'Summary copied ✓' : 'Share summary'}
        </button>
      )}
    </div>
  )
}

import { useMemo, useState } from 'react'
import { buildYearReview } from '../lib/yearReview'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'

interface YearReviewProps {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  onDone?: () => void
}

export default function YearReview({
  holdings,
  goals,
  allocations,
  buckets,
  onDone,
}: YearReviewProps) {
  const year = new Date().getFullYear() - 1
  const review = useMemo(
    () => buildYearReview(holdings, goals, allocations, buckets, { year }),
    [holdings, goals, allocations, buckets, year],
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
        await navigator.share({ title: `My ${year} in money`, text })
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
    <div className="py-4 text-center">
      <div
        className="mx-auto mb-5 grid h-20 w-20 place-items-center rounded-full text-2xl font-extrabold"
        style={{ background: 'var(--primary-soft)', color: 'var(--primary)' }}
        aria-hidden
      >
        {s.icon === 'layers' ? '₹' : s.icon === 'chart' ? '%' : s.icon === 'trophy' ? '★' : '◎'}
      </div>

      <div className="gt-hero-label">{s.label}</div>
      <div className="my-2 text-4xl font-extrabold tracking-tight" style={{ color: 'var(--text)' }}>
        {s.big}
      </div>
      <p className="gt-sub mx-auto max-w-xs">{s.body}</p>

      <div className="my-6 flex justify-center gap-2">
        {review.slides.map((sl, i) => (
          <button
            key={sl.id}
            type="button"
            aria-label={`Slide ${i + 1}`}
            onClick={() => setSlideIdx(i)}
            className="h-2 rounded-full transition-all"
            style={{
              width: i === slideIdx ? 22 : 8,
              background: i === slideIdx ? 'var(--primary)' : 'var(--border)',
            }}
          />
        ))}
      </div>

      <div className="flex gap-3">
        <button
          type="button"
          className="gt-btn ghost"
          style={{ marginTop: 0, opacity: slideIdx === 0 ? 0.4 : 1 }}
          disabled={slideIdx === 0}
          onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}
        >
          Back
        </button>
        <button
          type="button"
          className="gt-btn"
          style={{ marginTop: 0 }}
          onClick={() => {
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
          className="gt-btn ghost mt-3"
          onClick={() => void handleShare()}
        >
          {copied ? 'Summary copied ✓' : 'Share summary'}
        </button>
      )}
    </div>
  )
}

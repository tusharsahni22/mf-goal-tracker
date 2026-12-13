interface SlabSelectorProps {
  slabRate: number
  onChange: (rate: number) => void
}

const SLABS = [0, 0.05, 0.2, 0.3]

/**
 * Tax-slab assumption picker + basis line. Debt/short-term gains are taxed
 * at slab + 4% cess; equity LTCG 13% incl. cess after the ₹1.25L equity-only
 * exemption; gold LTCG 13% incl. cess with no exemption.
 */
export default function SlabSelector({ slabRate, onChange }: SlabSelectorProps) {
  return (
    <div>
      <div className="gt-hero-label">Your tax slab (for debt / short-term gains)</div>
      <div className="gt-chips" role="group" aria-label="Tax slab">
        {SLABS.map((r) => (
          <button
            key={r}
            type="button"
            className={slabRate === r ? 'on' : ''}
            aria-pressed={slabRate === r}
            onClick={() => onChange(r)}
          >
            {Math.round(r * 100)}%
          </button>
        ))}
      </div>
      <p className="gt-sub" style={{ marginTop: 4 }}>
        Tax basis: slab gains at {Math.round(slabRate * 100)}% + 4% cess ={' '}
        {(slabRate * 104).toFixed(1).replace(/\.0$/, '')}%; equity long-term gains 13% incl. cess
        after the ₹1.25L yearly exemption (equity only); gold long-term gains 13% incl. cess, no
        exemption. Estimate only, not tax advice.
      </p>
    </div>
  )
}

/**
 * Basis line for tax surfaces without the slab picker (fault 54): every
 * tax figure states its rate incl. cess and the exemption it assumes.
 * Equity LTCG harvesting figures do not depend on the slab; where a
 * saving estimate does, the surface says so next to the figure.
 */
export function TaxBasisNote() {
  return (
    <p className="gt-sub" style={{ marginTop: 6 }}>
      Tax basis: equity long-term gains 13% incl. 4% cess after the ₹1.25L yearly exemption
      (equity mutual funds only — not gold, debt or FD); short-term and debt gains at your tax
      slab + 4% cess (set your slab in the redeem preview). Estimate only, not tax advice.
    </p>
  )
}

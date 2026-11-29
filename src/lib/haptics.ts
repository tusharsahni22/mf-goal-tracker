// Haptics — tiny wrapper around navigator.vibrate. A light tick only, never a buzz.
// No-op on desktop / unsupported browsers; never throws. Default ON; the user can
// turn it off from Backup > Settings ("Vibration"). Only ever fired from the user's
// own taps — never on page load, never on an automatic event (e.g. a NAV refresh
// finishing by itself).

const KEY = 'mf-goal-tracker-haptics'

export function isHapticsEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

export function setHapticsEnabled(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // Storage unavailable — haptics stay at their default.
  }
}

function buzz(pattern: number | number[]): void {
  if (!isHapticsEnabled()) return
  try {
    if ('vibrate' in navigator) navigator.vibrate(pattern)
  } catch {
    // Unsupported browser — silent no-op.
  }
}

export const haptics = {
  /** Light tick for ordinary taps (nav, dismiss, theme toggle). */
  tap: () => buzz(10),
  /** Slightly firmer tick for the primary action (Upload FAB, Refresh NAV, Parse CAS). */
  primary: () => buzz(15),
  /** Two short ticks for a save that landed (goal added, fund added, CAS parsed). */
  success: () => buzz([10, 40, 10]),
  /** Two firmer ticks for an error the user needs to fix (CAS could not be read). */
  error: () => buzz([20, 40, 20]),
  /** Faintest tick for a selection change (goal chip). */
  selection: () => buzz(8),
}

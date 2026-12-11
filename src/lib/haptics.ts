// Haptics — cross-platform tactile feedback powered by web-haptics.
// Uses native navigator.vibrate on Android/Chrome and the WebKit <input switch>
// DOM trigger for Taptic Engine on iOS 17.4+/18+ Safari & standalone PWAs.
// Default ON; the user can toggle it in Backup & Settings ("Vibration").
import { WebHaptics, type HapticInput } from 'web-haptics'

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

let instance: WebHaptics | null = null

function getEngine(): WebHaptics | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  if (!instance) {
    instance = new WebHaptics()
  }
  return instance
}

function fire(input: HapticInput): void {
  if (!isHapticsEnabled()) return
  try {
    const engine = getEngine()
    if (!engine) return
    void engine.trigger(input)
  } catch {
    // Unsupported environment — silent no-op.
  }
}

export const haptics = {
  /** Light tick for ordinary taps (nav, dismiss, theme toggle). */
  tap: () => fire('light'),
  /** Slightly firmer tick for the primary action (Upload FAB, Refresh NAV, Parse CAS). */
  primary: () => fire('medium'),
  /** Two short ticks for a save that landed (goal added, fund added, CAS parsed). */
  success: () => fire('success'),
  /** Firmer ticks for an error the user needs to fix (CAS could not be read). */
  error: () => fire('error'),
  /** Faintest tick for a selection change (goal chip). */
  selection: () => fire('light'),
}

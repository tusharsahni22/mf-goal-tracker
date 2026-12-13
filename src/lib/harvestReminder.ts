/**
 * March LTCG-harvest reminder (fault 63): the "Remind me in March"
 * button used to write a flag nobody read. Now the stored date is the
 * next 1 March, and notifications surface it through that March —
 * the button does what it promises.
 */
export const HARVEST_REMINDER_KEY = 'mf-goal-tracker-harvest-reminder'

/** Next 1 March strictly after `today` (ISO yyyy-mm-dd in/out). */
export function nextMarchFirst(todayISO: string): string {
  const [y, m] = todayISO.split('-').map(Number)
  const year = m < 3 ? y : y + 1
  return `${year}-03-01`
}

export function readHarvestReminder(): string | null {
  try {
    const v = localStorage.getItem(HARVEST_REMINDER_KEY)
    return v && /^\d{4}-03-01$/.test(v) ? v : null
  } catch {
    return null
  }
}

export function writeHarvestReminder(dateISO: string | null): void {
  try {
    if (dateISO) localStorage.setItem(HARVEST_REMINDER_KEY, dateISO)
    else localStorage.removeItem(HARVEST_REMINDER_KEY)
  } catch {
    // ignore
  }
}

/**
 * Due from the stored 1 March through 31 March of that year — the
 * window where harvesting still saves this FY's exemption.
 */
export function isHarvestReminderDue(stored: string | null, todayISO: string): boolean {
  if (!stored) return false
  const year = stored.slice(0, 4)
  return todayISO >= stored && todayISO <= `${year}-03-31`
}

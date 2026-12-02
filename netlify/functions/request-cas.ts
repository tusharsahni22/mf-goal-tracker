import type { Handler } from '@netlify/functions'
import puppeteer from 'puppeteer-core'
import { json, preflight } from './_lib/http'

// ---------------------------------------------------------------------------
// CAMS submit — headless-browser approach (2026-12-03).
//
// Endpoint (observed in the user's own DevTools, 3 Dec 2026):
//   POST https://www.camsonline.com/api/v1/camsonline  →  200 OK
// BUT the request body is a SINGLE encrypted field:
//   {"data": "<~2,700-char base64url blob>"}
// CAMS encrypts the form data in its own page JavaScript before sending.
// The cipher/key live in CAMS's JS bundle, which cannot be fetched with
// curl (every first-party asset returns the generic index.html shell), so
// a plain server-side POST cannot reproduce the body — do NOT try, and do
// NOT guess field names for a direct POST. The only reliable path is to
// drive the REAL CAMS page in a headless browser, exactly as a user does:
// the page's own JS encrypts and submits, and the invisible reCAPTCHA
// executes in a real browser context.
//
// That is what this handler does (puppeteer-core + @sparticuz/chromium).
// The form is proven to work in a real browser: three successful
// submissions observed (references CP233385258 / CP233385352 / CP233385368).
//
// Netlify notes:
// - netlify.toml sets [functions] external_node_modules =
//   ["@sparticuz/chromium"] so the bundler does not inline/relocate the
//   package — its bin/*.br files must resolve at runtime (see
//   Sparticuz/chromium#24). Without this the function fails with ENOENT
//   on the .br files.
// - Unzipped bundle is ~90 MB (chromium 78 MB + puppeteer-core 6.5 MB),
//   under the 250 MB unzipped ceiling in the official Netlify docs. The
//   zipped size is ~76 MB: old support threads cite a 50 MB zipped
//   ceiling, the current docs cite only the 250 MB unzipped limit — a
//   test deploy is the only way to prove which one is enforced.
// - Synchronous execution limit: the current docs say 60 s, but the live
//   function is killed at exactly 30 s (observed 3 Dec 2026: three
//   invocations, duration exactly 30000 ms, response never delivered —
//   LAMBDA_RUNTIME "Failed to post handler success response ...
//   Invalid request ID"). The whole flow is therefore budgeted at 25 s
//   (launch + page load + fill + submit + wait) so the handler always
//   returns a clean, diagnosable result before the wall. Cold start
//   includes inflating the chromium binary to /tmp (~2–5 s); warm
//   invocations reuse /tmp/chromium.
// ---------------------------------------------------------------------------
export const CAMS_CAS_PAGE =
  'https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement'

/** Observed submit endpoint — documented only. NEVER posted to directly:
 *  the body is a single encrypted `data` field the page JS produces. */
export const CAMS_API_URL = 'https://www.camsonline.com/api/v1/camsonline'

export interface RequestCasInput {
  email: string
  pdfPassword: string
  statementType: 'detailed' | 'summary'
  asOn: string
  folioListing: 'without-zero' | 'with-zero' | 'transacted'
  /** CAMS "Period" — Detailed defaults to the current financial year. */
  period: 'current-financial-year'
  /** 1 Apr of the financial year containing asOn. */
  fromDate: string
  /** To Date on the CAMS form — the same as asOn. */
  toDate: string
}

export type RequestCasReason =
  | 'invalid-email'
  | 'password-required'
  | 'password-weak'
  | 'invalid-request'
  | 'cams-captcha'
  | 'cams-rejected'
  | 'cams-unreachable'
  | 'cams-unknown-response'

/** First day (1 Apr) of the financial year containing the given ISO date. */
export function fyStartDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00')
  const year = Number.isNaN(d.getTime()) ? new Date().getFullYear() : d.getFullYear()
  const startYear = d.getMonth() >= 3 ? year : year - 1
  return `${startYear}-04-01`
}

export function validateRequestCasBody(body: unknown): { ok: true; value: RequestCasInput } | { ok: false; reason: RequestCasReason } {
  if (typeof body !== 'object' || body === null) return { ok: false, reason: 'invalid-request' }
  const b = body as Record<string, unknown>
  const email = typeof b.email === 'string' ? b.email.trim() : ''
  const pdfPassword = typeof b.pdfPassword === 'string' ? b.pdfPassword : ''
  if (!/.+@.+\..+/.test(email)) return { ok: false, reason: 'invalid-email' }
  if (pdfPassword.length === 0) return { ok: false, reason: 'password-required' }
  // CAMS password rule (observed on the live form, probe round 1): at least
  // one special character from @ # $ * _.
  if (!/[@#$*_]/.test(pdfPassword)) return { ok: false, reason: 'password-weak' }
  const statementType = b.statementType === 'summary' ? 'summary' : 'detailed'
  const asOn = typeof b.asOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.asOn) ? b.asOn : new Date().toISOString().slice(0, 10)
  const folioListing =
    b.folioListing === 'with-zero' || b.folioListing === 'transacted' ? b.folioListing : 'without-zero'
  return {
    ok: true,
    value: {
      email,
      pdfPassword,
      statementType,
      asOn,
      folioListing,
      period: 'current-financial-year',
      fromDate: fyStartDate(asOn),
      toDate: asOn,
    },
  }
}

/**
 * Pull the CAMS reference number out of a success page, e.g.
 * "Your reference number is CP233385258." Returns null when absent.
 */
export function extractReferenceNumber(bodyText: string): string | null {
  const m = /reference\s+number\s*(?:is|:)?\s*([A-Z0-9]{6,})/i.exec(bodyText ?? '')
  return m ? m[1].toUpperCase() : null
}

/**
 * Map a CAMS success screen onto the { ok, reason, referenceNumber } the
 * UI consumes. Fails safe: a 2xx with no recognisable success marker is
 * NOT a success — the UI must fall back to the manual steps rather than
 * tell the user a CAS is on its way when it may not be.
 *
 * Note (probe round 2, 3 Dec 2026): CAMS accepted a dummy, unregistered
 * email and returned a success screen + reference number. A "success"
 * response therefore proves the request was ACCEPTED, not that the email
 * is registered or that the PDF will arrive — the UI must say so.
 */
export function mapCamsResponse(
  status: number,
  bodyText: string,
): { ok: boolean; reason?: RequestCasReason; referenceNumber?: string } {
  if (status < 200 || status >= 300) return { ok: false, reason: 'cams-rejected' }
  const text = bodyText ?? ''
  if (/captcha|recaptcha/i.test(text)) return { ok: false, reason: 'cams-captcha' }
  const referenceNumber = extractReferenceNumber(text)
  if (referenceNumber) return { ok: true, referenceNumber }
  if (/success|request (received|submitted)|statement .* (sent|emailed)|will be sent to your registered email|thank you/i.test(text)) {
    return { ok: true }
  }
  if (/invalid|not registered|incorrect|error/i.test(text)) return { ok: false, reason: 'cams-rejected' }
  return { ok: false, reason: 'cams-unknown-response' }
}

// ---------------------------------------------------------------------------
// Headless-browser submit
// ---------------------------------------------------------------------------

/** Minimal browser surface the submit flow uses — kept narrow so tests can
 *  fake it without a real browser. The real puppeteer objects satisfy it
 *  (applied with a cast at the launch site). */
export interface CamsPage {
  goto(url: string, options?: { waitUntil?: string; timeout?: number }): Promise<unknown>
  waitForFunction(fn: (...args: never[]) => unknown, options?: { timeout?: number; polling?: number }): Promise<void>
  evaluate(fn: (...args: never[]) => unknown, ...args: unknown[]): Promise<unknown>
  content(): Promise<string>
}

export interface CamsBrowser {
  newPage(): Promise<CamsPage>
  close(): Promise<void>
}

export type LaunchBrowser = () => Promise<CamsBrowser>

/** Overall budget for one submit (launch + load + fill + submit + wait).
 *  Netlify's synchronous limit is 30 s in practice (observed live
 *  3 Dec 2026 — the sandbox kills the function at exactly 30000 ms and
 *  the response is never delivered), so the flow must finish with margin
 *  inside 25 s. A fast cams-unknown-response is diagnosable; a 504 at
 *  30 s is not. */
export const SUBMIT_TIMEOUT_MS = 25_000

/**
 * Production launcher: puppeteer-core + @sparticuz/chromium.
 * CAMS_CHROMIUM_PATH overrides the binary (used by local tests to point at
 * a system Chromium; on Netlify it is unset and @sparticuz/chromium's
 * bundled binary is inflated to /tmp).
 */
export async function realLaunchBrowser(): Promise<CamsBrowser> {
  // Dynamic import, not a static one: @sparticuz/chromium v158 is
  // ESM-only, and Netlify bundles this function as CommonJS — a static
  // import becomes require() of an ES module and the function 502s with
  // ERR_REQUIRE_ESM (seen live 3 Dec 2026). Dynamic import() works from
  // CommonJS and is what Node's own error message suggests.
  const chromium = (await import('@sparticuz/chromium')).default
  const executablePath =
    process.env.CAMS_CHROMIUM_PATH ?? (await chromium.executablePath())
  const browser = await puppeteer.launch({
    args: chromium.args,
    defaultViewport: { width: 1280, height: 800 },
    executablePath,
    headless: 'shell',
    timeout: 30_000,
    protocolTimeout: 60_000,
  })
  return browser as unknown as CamsBrowser
}

export interface FillResult {
  ok: boolean
  missing: string[]
  /** Email that was filled in (password is never echoed back). */
  email?: string
  /** Input types present on the page (no values) — diagnostics only, so a
   *  failed fill can be understood from the log line alone. */
  inputSummary?: string
  /** Which email strategy matched (1–5, see findEmailInput); 0/absent
   *  when no strategy found the field. Diagnostics only. */
  emailStrategy?: number
  /** Whether the Submit button was disabled when the fill clicked it.
   *  A disabled button ignores the click, so the submit never fires.
   *  Diagnostics only. */
  submitDisabled?: boolean
}

/**
 * Runs INSIDE the CAMS page. Finds the form fields by label / input type
 * (Angular gives the controls no stable ids), fills them and submits.
 * Self-contained — references nothing outside its own scope except the
 * `input` argument, so puppeteer can serialise it. The email lookup is
 * Angular-Material-aware (see findEmailInput): on the live page the email
 * input is type="text" inside a mat-form-field with a mat-label, not
 * input[type="email"] with a <label for>.
 *
 * Order matters: choosing Detailed reveals the Period section, so the
 * fill waits briefly after that click before looking for period controls.
 * The form defaults already match the app's defaults (Current Financial
 * Year, 1 Apr → today, Without zero balance folios), so a field the
 * script cannot find is left at its default rather than failing — except
 * email / password / statement-type / folio-listing / Submit, which are
 * required and reported in `missing`.
 */
export async function fillCamsForm(input: RequestCasInput): Promise<FillResult> {
  const missing: string[] = []
  const doc = document

  function setValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (setter) setter.call(el, value)
    else el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function inputByLabel(...labels: string[]): HTMLInputElement | null {
    // Angular Material labels are <mat-label> elements or <label
    // class="mat-mdc-floating-label"> — never a plain <label for>. The
    // input is a sibling inside the same mat-form-field, so when a
    // matching label has no `for` target and no nested input, take the
    // input of the enclosing mat-form-field.
    for (const lab of Array.from(doc.querySelectorAll('label, mat-label, .mat-mdc-floating-label'))) {
      const t = (lab.textContent || '').trim().toLowerCase()
      if (!labels.some((l) => t.includes(l))) continue
      const forId = lab.getAttribute('for')
      if (forId) {
        const el = doc.getElementById(forId)
        if (el instanceof HTMLInputElement) return el
      }
      const nested = lab.querySelector('input')
      if (nested) return nested
      const field = lab.closest('mat-form-field, .mat-mdc-form-field')
      if (field) {
        const el = field.querySelector('input')
        if (el) return el
      }
    }
    return null
  }

  function radioByLabel(...labels: string[]): HTMLInputElement | null {
    for (const r of Array.from(doc.querySelectorAll('input[type="radio"]')) as HTMLInputElement[]) {
      const wrap = r.closest('label')?.textContent || r.parentElement?.textContent || ''
      if (labels.some((l) => wrap.trim().toLowerCase().includes(l))) return r
    }
    return null
  }

  function clickRadio(r: HTMLInputElement): void {
    // Click the label when there is one (Angular Material wraps the input);
    // otherwise click the input itself.
    ;(r.closest('label') as HTMLElement | null)?.click() ?? r.click()
  }

  // Which email strategy matched (1–5); 0 when none did. Diagnostics only
  // — returned in FillResult so the submit outcome log can say which
  // strategy found the field on the live page.
  let emailStrategy = 0

  /**
   * Find the email field on the live Angular Material page. On the real
   * CAMS page the email input is NOT input[type="email"] and has no
   * <label for> (Material renders mat-label / MDC floating labels), which
   * is why the old lookup missed it and the fill aborted (seen live
   * 3 Dec 2026: "form fields missing email" on all three invocations).
   * Tried in order, first hit wins.
   */
  function findEmailInput(): HTMLInputElement | null {
    // 1. Native email type.
    const byType = doc.querySelector('input[type="email"]') as HTMLInputElement | null
    if (byType) {
      emailStrategy = 1
      return byType
    }
    // 2. Angular reactive-forms control name (lowercase in the DOM).
    const byControl = doc.querySelector('input[formcontrolname="email"]') as HTMLInputElement | null
    if (byControl) {
      emailStrategy = 2
      return byControl
    }
    // 3. By label — Material-aware (see inputByLabel).
    const byLabel = inputByLabel('email')
    if (byLabel) {
      emailStrategy = 3
      return byLabel
    }
    // 4. Placeholder / aria-label.
    for (const el of Array.from(doc.querySelectorAll('input')) as HTMLInputElement[]) {
      const ph = (el.getAttribute('placeholder') || '').toLowerCase()
      const aria = (el.getAttribute('aria-label') || '').toLowerCase()
      if (ph.includes('email') || aria.includes('email')) {
        emailStrategy = 4
        return el
      }
    }
    // 5. First visible text-like input in the form — on the CAMS form the
    //    email field is first. Last resort only.
    const scope = doc.querySelector('form') ?? doc.body
    for (const el of Array.from(scope.querySelectorAll('input')) as HTMLInputElement[]) {
      if (el.disabled) continue
      const t = (el.type || '').toLowerCase()
      if (t !== 'text' && t !== 'search' && t !== '' && t !== 'email') continue
      if (el.offsetParent !== null || el.getClientRects().length > 0) {
        emailStrategy = 5
        return el
      }
    }
    return null
  }

  /** "8 inputs: text,password,password,radio,radio,radio,radio,radio" —
   *  types only, no values. */
  function inputSummary(): string {
    const types = Array.from(doc.querySelectorAll('input')).map((el) =>
      ((el as HTMLInputElement).type || 'text').toLowerCase(),
    )
    return `${types.length} input${types.length === 1 ? '' : 's'}: ${types.join(',') || 'none'}`
  }

  // Email — Material-aware lookup (see findEmailInput). The live page has
  // no input[type="email"] and no <label for>, so the old two-step lookup
  // missed it and aborted the fill.
  const summary = inputSummary()
  const emailEl = findEmailInput()
  if (!emailEl) missing.push('email')
  else setValue(emailEl, input.email)

  // Password + confirm — the two password inputs, in order.
  const pwEls = Array.from(doc.querySelectorAll('input[type="password"]')) as HTMLInputElement[]
  if (pwEls.length < 2) missing.push('password')
  else {
    setValue(pwEls[0], input.pdfPassword)
    setValue(pwEls[1], input.pdfPassword)
  }

  // Statement type — Detailed (reveals the Period section).
  const detailed = radioByLabel('detailed')
  if (!detailed) missing.push('statement-type')
  else {
    clickRadio(detailed)
    // Let Angular re-render the Period section before looking for it.
    await new Promise((resolve) => setTimeout(resolve, 400))
  }

  // Period — Current Financial Year (select or radios; default already).
  const periodSelect = doc.querySelector('select')
  if (periodSelect) {
    const opt = Array.from(periodSelect.options).find((o) =>
      o.text.toLowerCase().includes('current financial year'),
    )
    if (opt) setValue(periodSelect, opt.value)
  } else {
    const periodRadio = radioByLabel('current financial year')
    if (periodRadio) clickRadio(periodRadio)
  }

  // As On date — only when found by label; the form defaults to today,
  // which matches the app's default asOn, so a miss is not fatal.
  const asOnEl = inputByLabel('as on')
  if (asOnEl) setValue(asOnEl, input.asOn)

  // Folio listing — Without zero balance folios.
  const folio = radioByLabel('without zero balance')
  if (!folio) missing.push('folio-listing')
  else clickRadio(folio)

  if (missing.length > 0) return { ok: false, missing, inputSummary: summary, emailStrategy }

  const submitBtn = Array.from(doc.querySelectorAll('button')).find(
    (b) => (b.textContent || '').trim().toLowerCase() === 'submit',
  )
  if (!submitBtn) return { ok: false, missing: ['submit-button'], inputSummary: summary, emailStrategy }
  // Record whether the button was disabled: a disabled button ignores the
  // click, so the submit never fires — worth knowing from the log alone.
  const submitDisabled = submitBtn.disabled
  submitBtn.click()
  return { ok: true, missing: [], email: input.email, inputSummary: summary, emailStrategy, submitDisabled }
}

export interface SubmitDeps {
  launchBrowser?: LaunchBrowser
  /** Page to submit — defaults to the real CAMS page; tests pass a local URL. */
  pageUrl?: string
  /** Overall budget in ms (default SUBMIT_TIMEOUT_MS). */
  timeoutMs?: number
}

/** Page-text markers (booleans only — never page content) for the submit
 *  diagnostics line. Distinguishes "submit never fired" from "CAMS
 *  rejected it" from "success wording missed" without logging values. */
export function pageMarkers(text: string): {
  hasReference: boolean
  hasCaptcha: boolean
  hasError: boolean
  hasInvalid: boolean
  hasSubmit: boolean
  hasEmail: boolean
} {
  const t = (text ?? '').toLowerCase()
  return {
    hasReference: t.includes('reference number'),
    hasCaptcha: /captcha|recaptcha/.test(t),
    hasError: t.includes('error'),
    hasInvalid: t.includes('invalid'),
    hasSubmit: t.includes('submit'),
    hasEmail: t.includes('email'),
  }
}

/** One structured diagnostics line per submit attempt (timeout and
 *  success alike). Logs structure only: the email strategy that matched,
 *  whether Submit was disabled, page-text booleans, and the page URL.
 *  Never the email, password, or page content. */
function logSubmitOutcome(
  url: string,
  diag: { emailStrategy: number; submitDisabled: boolean },
  text: string,
): void {
  console.info(
    '[request-cas] submit outcome',
    JSON.stringify({
      url,
      emailStrategy: diag.emailStrategy,
      submitDisabled: diag.submitDisabled,
      ...pageMarkers(text),
    }),
  )
}

/**
 * Drive the real CAMS page in a headless browser and submit the CAS
 * request. Returns the reference number on the CAMS success screen.
 * Never logs the email or password — callers log status/reason only.
 */
export async function submitViaBrowser(
  input: RequestCasInput,
  deps: SubmitDeps = {},
): Promise<{ ok: boolean; reason?: RequestCasReason; referenceNumber?: string }> {
  const launchBrowser = deps.launchBrowser ?? realLaunchBrowser
  const pageUrl = deps.pageUrl ?? CAMS_CAS_PAGE
  const deadline = Date.now() + (deps.timeoutMs ?? SUBMIT_TIMEOUT_MS)
  // Puppeteer treats timeout: 0 as "no timeout" — never pass 0.
  const budget = (stepMs: number) => Math.max(1_000, Math.min(stepMs, deadline - Date.now()))
  let browser: CamsBrowser | null = null
  try {
    browser = await launchBrowser()
    const page = await browser.newPage()
    if (Date.now() >= deadline) return { ok: false, reason: 'cams-unreachable' }
    // domcontentloaded, not networkidle2: reCAPTCHA keeps the CAMS page's
    // network busy, so networkidle2 never settles and the goto eats the
    // whole budget (observed live 3 Dec 2026). The heading wait below is
    // what actually gates on the form being ready.
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: budget(25_000) })
    // The form is ready once the CAS heading is on the page.
    await page.waitForFunction(
      () => document.body.innerText.includes('CAS - CAMS'),
      { timeout: budget(10_000), polling: 500 },
    )
    let filled: FillResult
    try {
      filled = (await page.evaluate(fillCamsForm, input)) as FillResult
    } catch {
      return { ok: false, reason: 'cams-unknown-response' }
    }
    if (!filled.ok) {
      console.info(
        '[request-cas] form fields missing',
        filled.missing.join(',') +
          (filled.inputSummary ? ` | page: ${filled.inputSummary}` : '') +
          (typeof filled.emailStrategy === 'number' ? ` | emailStrategy: ${filled.emailStrategy}` : ''),
      )
      return { ok: false, reason: 'cams-unknown-response' }
    }
    const diag = {
      emailStrategy: filled.emailStrategy ?? 0,
      submitDisabled: filled.submitDisabled ?? false,
    }
    // Wait for the success screen (reference number) after submit.
    // Capped well inside the overall deadline: a fast, diagnosable
    // cams-unknown-response beats a 504 at the 30 s sandbox wall.
    try {
      await page.waitForFunction(
        () => document.body.innerText.toLowerCase().includes('reference number'),
        { timeout: budget(15_000), polling: 500 },
      )
    } catch {
      // Submit may have happened without the success marker — read what
      // the page actually says instead of guessing.
      const text = await page.content().catch(() => '')
      logSubmitOutcome(pageUrl, diag, text)
      return mapCamsResponse(200, text)
    }
    const text = await page.content()
    logSubmitOutcome(pageUrl, diag, text)
    return mapCamsResponse(200, text)
  } catch (err) {
    console.info('[request-cas] browser submit failed', err instanceof Error ? err.message : 'unknown')
    return { ok: false, reason: 'cams-unreachable' }
  } finally {
    await browser?.close().catch(() => undefined)
  }
}

export const handler: Handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return preflight()
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' })

  let parsed: unknown
  try {
    parsed = JSON.parse(event.body ?? '')
  } catch {
    return json(400, { ok: false, reason: 'invalid-request' satisfies RequestCasReason })
  }
  const validated = validateRequestCasBody(parsed)
  if (!validated.ok) return json(400, { ok: false, reason: validated.reason })

  const result = await submitViaBrowser(validated.value)
  // Log status/reason only — never the email or password.
  console.info('[request-cas] result', result.ok ? 'ok' : result.reason)
  return json(200, result)
}

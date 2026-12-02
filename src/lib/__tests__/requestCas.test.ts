import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import {
  extractReferenceNumber,
  fyStartDate,
  handler,
  mapCamsResponse,
  realLaunchBrowser,
  submitViaBrowser,
  validateRequestCasBody,
} from '../../../netlify/functions/request-cas'
import type {
  CamsBrowser,
  CamsPage,
  FillResult,
  LaunchBrowser,
  RequestCasInput,
} from '../../../netlify/functions/request-cas'

describe('validateRequestCasBody', () => {
  it('accepts a valid email + password and applies defaults', () => {
    const res = validateRequestCasBody({ email: '  a@b.com ', pdfPassword: 'secret1#' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.email).toBe('a@b.com')
      expect(res.value.statementType).toBe('detailed')
      expect(res.value.folioListing).toBe('without-zero')
      expect(res.value.period).toBe('current-financial-year')
      expect(res.value.fromDate).toBe(fyStartDate(res.value.asOn))
      expect(res.value.toDate).toBe(res.value.asOn)
    }
  })

  it('rejects a password with no special character (CAMS rule)', () => {
    // Same dummy password the live probe used in round 1 — CAMS client-side
    // validation blocked it for having no special character.
    expect(validateRequestCasBody({ email: 'a@b.com', pdfPassword: 'TestPass123' })).toEqual({
      ok: false,
      reason: 'password-weak',
    })
    expect(validateRequestCasBody({ email: 'a@b.com', pdfPassword: 'TestPass123#' }).ok).toBe(true)
  })

  it('rejects a bad email and an empty password', () => {
    expect(validateRequestCasBody({ email: 'not-an-email', pdfPassword: 'x' })).toEqual({
      ok: false,
      reason: 'invalid-email',
    })
    expect(validateRequestCasBody({ email: 'a@b.com', pdfPassword: '' })).toEqual({
      ok: false,
      reason: 'password-required',
    })
    expect(validateRequestCasBody(null)).toEqual({ ok: false, reason: 'invalid-request' })
  })

  it('keeps explicit statement options', () => {
    const res = validateRequestCasBody({
      email: 'a@b.com',
      pdfPassword: 'x#',
      statementType: 'summary',
      asOn: '2026-12-03',
      folioListing: 'transacted',
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.statementType).toBe('summary')
      expect(res.value.asOn).toBe('2026-12-03')
      expect(res.value.folioListing).toBe('transacted')
      expect(res.value.period).toBe('current-financial-year')
      expect(res.value.fromDate).toBe('2026-04-01')
      expect(res.value.toDate).toBe('2026-12-03')
    }
  })
})

describe('fyStartDate', () => {
  it('returns 1 Apr of the financial year containing the date', () => {
    expect(fyStartDate('2026-12-03')).toBe('2026-04-01')
    expect(fyStartDate('2026-04-01')).toBe('2026-04-01')
    expect(fyStartDate('2026-02-15')).toBe('2025-04-01')
  })
})

describe('mapCamsResponse', () => {
  it('treats a recognisable success as ok', () => {
    expect(mapCamsResponse(200, '{"status":"success","message":"CAS request received"}')).toEqual({ ok: true })
    expect(mapCamsResponse(200, 'Your request has been submitted. The statement will be emailed.')).toEqual({ ok: true })
  })

  it('recognises the real CAMS success screen and its reference number', () => {
    // Observed text from the live CAMS probe, round 2 (dummy data only):
    // "CAS-CAMS + KFintech will be sent to your registered email id
    // test@example.com. Your reference number is CP233385258."
    // Note: CAMS accepted a dummy, unregistered email — success means
    // ACCEPTED, not that the email is registered or delivery will happen.
    expect(
      mapCamsResponse(
        200,
        'CAS-CAMS + KFintech will be sent to your registered email id test@example.com. Your reference number is CP233385258.',
      ),
    ).toEqual({ ok: true, referenceNumber: 'CP233385258' })
    expect(extractReferenceNumber('no reference here')).toBeNull()
    expect(extractReferenceNumber('Reference number: AB1234567')).toBe('AB1234567')
  })

  it('fails safe on captcha, errors and unknown 2xx bodies', () => {
    expect(mapCamsResponse(200, 'please complete the recaptcha')).toEqual({ ok: false, reason: 'cams-captcha' })
    expect(mapCamsResponse(200, 'Invalid email — not registered')).toEqual({ ok: false, reason: 'cams-rejected' })
    expect(mapCamsResponse(200, '<html>some page with no marker</html>')).toEqual({
      ok: false,
      reason: 'cams-unknown-response',
    })
    expect(mapCamsResponse(500, 'boom')).toEqual({ ok: false, reason: 'cams-rejected' })
  })
})

const validInput = (overrides: Partial<RequestCasInput> = {}): RequestCasInput => ({
  email: 'a@b.com',
  pdfPassword: 'secret1#',
  statementType: 'detailed',
  asOn: '2026-12-03',
  folioListing: 'without-zero',
  period: 'current-financial-year',
  fromDate: '2026-04-01',
  toDate: '2026-12-03',
  ...overrides,
})

interface FakeBehavior {
  launchThrows?: boolean
  /** First waitForFunction (form ready) rejects when false. */
  formReady?: boolean
  /** Second waitForFunction (success screen) rejects when false. */
  successReady?: boolean
  pageText?: string
  fillResult?: FillResult
}

function makeFakeLauncher(behavior: FakeBehavior = {}): { launcher: LaunchBrowser; calls: string[] } {
  const calls: string[] = []
  const page: CamsPage = {
    async goto() {
      calls.push('goto')
    },
    async waitForFunction() {
      calls.push('waitForFunction')
      const n = calls.filter((c) => c === 'waitForFunction').length
      if (n === 1 && behavior.formReady === false) throw new Error('timeout waiting for form')
      if (n === 2 && behavior.successReady === false) throw new Error('timeout waiting for success')
    },
    async evaluate() {
      calls.push('evaluate')
      return behavior.fillResult ?? { ok: true, missing: [], email: 'a@b.com' }
    },
    async content() {
      calls.push('content')
      return behavior.pageText ?? ''
    },
  }
  const browser: CamsBrowser = {
    async newPage() {
      calls.push('newPage')
      return page
    },
    async close() {
      calls.push('close')
    },
  }
  return {
    calls,
    launcher: async () => {
      calls.push('launch')
      if (behavior.launchThrows) throw new Error('no chromium')
      return browser
    },
  }
}

describe('submitViaBrowser (fake browser)', () => {
  const successText =
    'CAS-CAMS + KFintech will be sent to your registered email id a@b.com. Your reference number is CP233385999.'

  it('returns the reference number on the success screen and closes the browser', async () => {
    const { launcher, calls } = makeFakeLauncher({ pageText: successText })
    const res = await submitViaBrowser(validInput(), { launchBrowser: launcher })
    expect(res).toEqual({ ok: true, referenceNumber: 'CP233385999' })
    expect(calls).toEqual(['launch', 'newPage', 'goto', 'waitForFunction', 'evaluate', 'waitForFunction', 'content', 'close'])
  })

  it('maps a launch failure to cams-unreachable', async () => {
    const { launcher } = makeFakeLauncher({ launchThrows: true })
    expect(await submitViaBrowser(validInput(), { launchBrowser: launcher })).toEqual({
      ok: false,
      reason: 'cams-unreachable',
    })
  })

  it('maps a form that never renders to cams-unreachable', async () => {
    const { launcher } = makeFakeLauncher({ formReady: false })
    expect(await submitViaBrowser(validInput(), { launchBrowser: launcher })).toEqual({
      ok: false,
      reason: 'cams-unreachable',
    })
  })

  it('maps missing form fields to cams-unknown-response without waiting for success', async () => {
    const { launcher, calls } = makeFakeLauncher({ fillResult: { ok: false, missing: ['email'] } })
    expect(await submitViaBrowser(validInput(), { launchBrowser: launcher })).toEqual({
      ok: false,
      reason: 'cams-unknown-response',
    })
    expect(calls).not.toContain('content')
  })

  it('reads what the page says when no success screen appears', async () => {
    const { launcher } = makeFakeLauncher({ successReady: false, pageText: '<html>some page with no marker</html>' })
    expect(await submitViaBrowser(validInput(), { launchBrowser: launcher })).toEqual({
      ok: false,
      reason: 'cams-unknown-response',
    })
    const captcha = makeFakeLauncher({ successReady: false, pageText: 'please complete the recaptcha' })
    expect(await submitViaBrowser(validInput(), { launchBrowser: captcha.launcher })).toEqual({
      ok: false,
      reason: 'cams-captcha',
    })
  })

  it('accepts a success screen with no reference number', async () => {
    const { launcher } = makeFakeLauncher({
      pageText: 'Your request has been submitted. The statement will be emailed.',
    })
    expect(await submitViaBrowser(validInput(), { launchBrowser: launcher })).toEqual({ ok: true })
  })

  it('logs submit diagnostics on the timeout path', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { launcher } = makeFakeLauncher({
        successReady: false,
        pageText: 'please complete the recaptcha before submitting',
        fillResult: { ok: true, missing: [], email: 'a@b.com', emailStrategy: 3, submitDisabled: false },
      })
      expect(await submitViaBrowser(validInput(), { launchBrowser: launcher })).toEqual({
        ok: false,
        reason: 'cams-captcha',
      })
      const outcome = info.mock.calls.find((call) => call[0] === '[request-cas] submit outcome')
      expect(outcome).toBeDefined()
      const parsed = JSON.parse(String(outcome?.[1]))
      expect(parsed.emailStrategy).toBe(3)
      expect(parsed.submitDisabled).toBe(false)
      expect(parsed.hasCaptcha).toBe(true)
      expect(parsed.hasReference).toBe(false)
      expect(parsed.hasSubmit).toBe(true)
      expect(parsed.hasEmail).toBe(false)
      expect(parsed.url).toBe(
        'https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement',
      )
    } finally {
      info.mockRestore()
    }
  })

  it('logs submit diagnostics on the success path', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { launcher } = makeFakeLauncher({
        pageText: successText,
        fillResult: { ok: true, missing: [], email: 'a@b.com', emailStrategy: 2, submitDisabled: false },
      })
      expect(await submitViaBrowser(validInput(), { launchBrowser: launcher })).toEqual({
        ok: true,
        referenceNumber: 'CP233385999',
      })
      const outcome = info.mock.calls.find((call) => call[0] === '[request-cas] submit outcome')
      expect(outcome).toBeDefined()
      const parsed = JSON.parse(String(outcome?.[1]))
      expect(parsed.emailStrategy).toBe(2)
      expect(parsed.submitDisabled).toBe(false)
      expect(parsed.hasReference).toBe(true)
      expect(parsed.hasCaptcha).toBe(false)
    } finally {
      info.mockRestore()
    }
  })
})

describe('request-cas handler', () => {
  const event = (body: string) =>
    ({
      httpMethod: 'POST',
      body,
      headers: {},
      multiValueHeaders: {},
      queryStringParameters: null,
      multiValueQueryStringParameters: null,
      path: '/api/request-cas',
      rawUrl: 'http://localhost/api/request-cas',
      rawQuery: '',
      isBase64Encoded: false,
      stageVariables: null,
    }) as Parameters<typeof handler>[0]

  const run = async (ev: Parameters<typeof handler>[0]) => {
    const res = await handler(ev, {} as never, () => {})
    if (!res) throw new Error('handler returned no response')
    return res
  }

  it('rejects bad input without touching a browser', async () => {
    const res = await run(event(JSON.stringify({ email: 'nope', pdfPassword: '' })))
    expect(res.statusCode).toBe(400)
    expect(JSON.parse(res.body ?? '{}')).toEqual({ ok: false, reason: 'invalid-email' })
  })

  it('answers OPTIONS with a preflight and rejects GET', async () => {
    const options = await run({ ...event(''), httpMethod: 'OPTIONS' })
    expect(options.statusCode).toBe(204)
    const get = await run({ ...event(''), httpMethod: 'GET' })
    expect(get.statusCode).toBe(405)
  })
})

// --- Real-browser integration tests ------------------------------------------
// Drive LOCAL pages that mirror the CAMS form through the real production
// launcher (@sparticuz/chromium). This proves the fill/submit/wait/extract
// flow against a real browser. It does NOT prove a live CAMS submit: this
// VM's Chromium has no internet to camsonline.com, so the real CAMS page
// can only be proven on a deployed preview.
//
// The pages vary only in how the email field is marked up — the live
// Angular Material page has no input[type="email"] and no <label for>
// (diagnosed 3 Dec 2026 from the function logs: "form fields missing
// email" on every live invocation), so the Material variant is the one
// that must pass.
const FAKE_SUBMIT_SCRIPT = `<script>
  document.querySelector('input[value="detailed"]').addEventListener('change', () => {
    document.getElementById('period').hidden = false;
  });
  document.getElementById('cas-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const pw = document.getElementById('password').value;
    const email = document.getElementById('email').value;
    if (!/[@#$*_]/.test(pw)) {
      const err = document.getElementById('error');
      err.hidden = false;
      err.textContent = 'Must contain at least one special character (@, #, $, *, _).';
      return;
    }
    document.body.innerHTML = '<h1>Success</h1><p>CAS-CAMS + KFintech</p><p>Your CAS-CAMS + KFintech will be sent to your registered email id ' + email + '. Your reference number is CP233385999.</p>';
  });
</script>`

const NO_SUCCESS_SUBMIT_SCRIPT = `<script>
  document.getElementById('cas-form').addEventListener('submit', (e) => {
    e.preventDefault();
  });
</script>`

const PLAIN_PASSWORD_FIELDS = `<label for="password">Password</label>
  <input type="password" id="password">
  <label for="confirmPassword">Confirm Password</label>
  <input type="password" id="confirmPassword">`

const PLAIN_AS_ON_FIELD = `<label for="asOn">As On</label>
  <input type="date" id="asOn">`

function fakeCamsPage(opts: {
  emailField: string
  passwordFields?: string
  asOnField?: string
  /** Submit does nothing visible — the success screen never appears. */
  noSuccess?: boolean
}): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>CAS - CAMS+KFintech</title></head>
<body>
<h1>CAS - CAMS+KFintech</h1>
<form id="cas-form">
  ${opts.emailField}
  ${opts.passwordFields ?? PLAIN_PASSWORD_FIELDS}
  <fieldset><legend>Statement Type</legend>
    <label><input type="radio" name="stmt" value="summary"> Summary</label>
    <label><input type="radio" name="stmt" value="detailed"> Detailed</label>
  </fieldset>
  <div id="period" hidden>
    <label for="periodSelect">Period</label>
    <select id="periodSelect"><option>Current Financial Year</option><option>Previous Financial Year</option></select>
    ${opts.asOnField ?? PLAIN_AS_ON_FIELD}
  </div>
  <fieldset><legend>Folio Listing</legend>
    <label><input type="radio" name="folio" value="with-zero"> With zero balance folios</label>
    <label><input type="radio" name="folio" value="without-zero"> Without zero balance folios</label>
    <label><input type="radio" name="folio" value="transacted"> Transacted folios and folios with balance</label>
  </fieldset>
  <button type="submit">Submit</button>
  <button type="reset">Reset</button>
</form>
${opts.noSuccess ? '' : '<div id="error" hidden></div>'}
${opts.noSuccess ? NO_SUCCESS_SUBMIT_SCRIPT : FAKE_SUBMIT_SCRIPT}
</body></html>`
}

// Angular Material markup as rendered on the live CAMS page: the email
// input is type="text" inside a mat-form-field with a <mat-label> (no
// <label for>, no formcontrolname), passwords are type="password" in
// mat-form-fields, and As On is a text input under a MDC floating label.
const MATERIAL_EMAIL_FIELD = `<mat-form-field class="mat-mdc-form-field">
  <div class="mat-mdc-text-field-wrapper">
    <div class="mat-mdc-form-field-flex">
      <div class="mat-mdc-form-field-infix">
        <input type="text" class="mat-mdc-input-element" id="email" name="email">
        <mat-label class="mdc-floating-label mat-mdc-floating-label">Email *</mat-label>
      </div>
    </div>
  </div>
</mat-form-field>`

const MATERIAL_PASSWORD_FIELDS = `<mat-form-field class="mat-mdc-form-field">
  <mat-label class="mdc-floating-label mat-mdc-floating-label">Password *</mat-label>
  <input type="password" class="mat-mdc-input-element" id="password">
</mat-form-field>
<mat-form-field class="mat-mdc-form-field">
  <mat-label class="mdc-floating-label mat-mdc-floating-label">Confirm Password *</mat-label>
  <input type="password" class="mat-mdc-input-element" id="confirmPassword">
</mat-form-field>`

const MATERIAL_AS_ON_FIELD = `<mat-form-field class="mat-mdc-form-field">
  <div class="mat-mdc-text-field-wrapper">
    <div class="mat-mdc-form-field-flex">
      <div class="mat-mdc-form-field-infix">
        <input type="text" class="mat-mdc-input-element" id="asOn">
        <label class="mdc-floating-label mat-mdc-floating-label">As On</label>
      </div>
    </div>
  </div>
</mat-form-field>`

async function runAgainstFakePage(html: string, timeoutMs = 30_000) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    return await submitViaBrowser(validInput(), {
      launchBrowser: realLaunchBrowser,
      pageUrl: `http://127.0.0.1:${port}/`,
      timeoutMs,
    })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('submitViaBrowser (real browser, local fake CAMS pages)', () => {
  const cases: Array<{ name: string; html: string }> = [
    {
      name: 'plain labels (original mirror)',
      html: fakeCamsPage({
        emailField: '<label for="email">Email</label>\n  <input type="email" id="email" name="email">',
      }),
    },
    {
      name: 'Angular Material markup (mat-form-field + mat-label, email type=text)',
      html: fakeCamsPage({
        emailField: MATERIAL_EMAIL_FIELD,
        passwordFields: MATERIAL_PASSWORD_FIELDS,
        asOnField: MATERIAL_AS_ON_FIELD,
      }),
    },
    {
      name: 'formcontrolname only (no label)',
      html: fakeCamsPage({
        emailField: '<input type="text" formcontrolname="email" id="email" name="email">',
      }),
    },
    {
      name: 'placeholder only (no label)',
      html: fakeCamsPage({
        emailField: '<input type="text" placeholder="Enter your registered email" id="email" name="email">',
      }),
    },
    {
      name: 'unlabeled text input (first-visible fallback)',
      html: fakeCamsPage({ emailField: '<input type="text" id="email" name="email">' }),
    },
  ]
  it.each(cases)(
    'fills the form, submits and extracts the reference number: $name',
    async ({ html }) => {
      const res = await runAgainstFakePage(html)
      expect(res).toEqual({ ok: true, referenceNumber: 'CP233385999' })
    },
    60_000,
  )

  it(
    'returns cams-unknown-response quickly when the success screen never appears',
    async () => {
      // Regression test for the live 30 s sandbox kill (3 Dec 2026): the
      // old 25 s success wait ran the flow to ~30 s and the response was
      // never delivered. With the capped budget the handler must answer
      // well before the wall.
      const start = Date.now()
      const res = await runAgainstFakePage(
        fakeCamsPage({
          emailField: '<label for="email">Email</label>\n  <input type="email" id="email" name="email">',
          noSuccess: true,
        }),
        8_000,
      )
      const elapsed = Date.now() - start
      expect(res).toEqual({ ok: false, reason: 'cams-unknown-response' })
      expect(elapsed).toBeLessThan(20_000)
    },
    60_000,
  )
})

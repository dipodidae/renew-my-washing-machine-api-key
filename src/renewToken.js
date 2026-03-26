'use strict';

/**
 * renewToken.js
 *
 * Main CLI entrypoint.  Run with:
 *   npm run renew
 *
 * Flow:
 *   1. Load and validate config from .env
 *   2. Launch Chromium (headless by default)
 *   3. Log in to SmartThings via Samsung SSO (with one retry)
 *   4. Navigate to the Personal Access Token management page
 *   5. Generate a new PAT
 *   6. Extract the token string from the DOM
 *   7. Write it atomically to OUTPUT_PATH
 *   8. Exit 0 on success, 1 on any failure
 *      (error screenshot saved to storage/error.png on failure)
 */

const fs      = require('fs');
const os      = require('os');
const path    = require('path');

// playwright-extra + stealth plugin patches 11 bot-detection vectors:
// navigator.webdriver, window.chrome, navigator.plugins, WebGL vendor,
// hairline feature, broken image, permissions, iframe contentWindow,
// media.codecs, sourceURL, and chrome.runtime.
const { chromium } = require('playwright-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
chromium.use(StealthPlugin());

const config           = require('./config');
const { loginWithRetry } = require('./login');

// ── Token regex — SmartThings PATs are UUID-like long hex strings ─────────────
//   Known formats:
//     • Standard UUID:       xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
//     • Prefixed long token: a very long base64/hex string (60–80+ chars)
const TOKEN_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const ERROR_SCREENSHOT_PATH = path.join(path.dirname(config.outputPath), 'error.png');

(async () => {
  let browser;
  try {
    // ── 2. Launch Chromium ─────────────────────────────────────────────────
    browser = await chromium.launch(config.launchOptions);
    const context = await browser.newContext(config.contextOptions);
    const page    = await context.newPage();
    // Extra init patches on top of the stealth plugin — belt-and-suspenders
    await page.addInitScript(() => {
      // Ensure webdriver is gone even if stealth plugin missed it
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      // Spoof a realistic hardware concurrency (4-core desktop)
      Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
      // Spoof device memory (GB)
      Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
    });
    page.setDefaultTimeout(config.actionTimeout);

    // ── 3. Login ──────────────────────────────────────────────────────────
    await loginWithRetry(page, config);

    // ── 4. Navigate to token management page ─────────────────────────────
    console.log('Navigating to token page...');
    await page.goto(config.tokenUrl, { waitUntil: 'networkidle' });

    // ── 5. Generate a new token ───────────────────────────────────────────
    console.log('Generating token...');
    await _clickGenerateToken(page, config);

    // Handle the token-name / scope form that appears after clicking generate
    await _fillTokenForm(page, config);

    // ── 6. Extract the token string ───────────────────────────────────────
    const token = await _extractToken(page, config);
    if (!token) {
      throw new Error('Could not find a token string on the page after generation. The UI may have changed — run with HEADLESS=false to inspect.');
    }

    // ── 7. Write atomically ───────────────────────────────────────────────
    await _writeTokenAtomic(config.outputPath, token);

    // ── Success ───────────────────────────────────────────────────────────
    console.log(`Token renewed successfully`);
    console.log(`Stored at: ${config.outputPath}`);
    console.log(`Token preview: ${token.slice(0, 6)}...`);
    process.exit(0);

  } catch (err) {
    console.error(`[ERROR] Token renewal failed: ${err.message}`);

    // Capture screenshot for diagnosis
    try {
      if (browser) {
        const pages = browser.contexts().flatMap(c => c.pages());
        if (pages.length > 0) {
          await pages[0].screenshot({ path: ERROR_SCREENSHOT_PATH, fullPage: true });
          console.error(`[ERROR] Screenshot saved to: ${ERROR_SCREENSHOT_PATH}`);
        }
      }
    } catch (screenshotErr) {
      console.error(`[ERROR] Could not save screenshot: ${screenshotErr.message}`);
    }

    process.exit(1);

  } finally {
    if (browser) {
      await browser.close();
    }
  }
})();

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Click "Generate new token" on the /tokens list page.
 *
 * Verified SmartThings UI (March 2026): the button is a link that navigates
 * to /tokens/new.  We wait for that navigation to complete before returning.
 */
async function _clickGenerateToken(page, config) {
  // The page may already be on /tokens/new if a previous run navigated there
  if (page.url().includes('/tokens/new')) return;

  const strategies = [
    () => page.getByRole('link',   { name: /generate.*token/i }).click(),
    () => page.getByRole('button', { name: /generate.*token/i }).click(),
    () => page.getByRole('link',   { name: /new.*token/i }).click(),
    () => page.getByRole('button', { name: /new.*token/i }).click(),
    () => page.getByRole('link',   { name: /create.*token/i }).click(),
    () => page.locator('a[href*="tokens/new"]').first().click(),
  ];

  for (const strategy of strategies) {
    try {
      await strategy();
      // Wait for the /tokens/new form to load
      await page.waitForSelector('form#create-form, input[name="inputTokenName"]',
        { timeout: 10_000 });
      return;
    } catch { /* try next */ }
  }

  // Last resort: navigate directly
  await page.goto('https://account.smartthings.com/tokens/new', { waitUntil: 'networkidle' });
}

/**
 * Fill the New Access Token form and submit it.
 *
 * Verified DOM (March 2026, account.smartthings.com/tokens/new):
 *   - Token name:  input[name="inputTokenName"]  (form-control, type text)
 *   - Scopes:      input[type="checkbox"] inside form#create-form
 *   - Submit:      button[type="submit"] inside form#create-form
 *                  (button text is "Generate token" or similar)
 */
async function _fillTokenForm(page, config) {
  // Ensure we're on the form page
  await page.waitForSelector('form#create-form, input[name="inputTokenName"]',
    { timeout: 10_000 });

  // ── Token name ─────────────────────────────────────────────────────────
  const nameInput = page.locator('input[name="inputTokenName"], input[id="inputTokenName"]').first();
  await nameInput.fill('');
  await nameInput.fill('auto-renewed');

  // ── Check all scope checkboxes ─────────────────────────────────────────
  //    They live inside form#create-form, avoiding any checkbox on login pages.
  await page.waitForTimeout(500); // let React render all scope groups
  const boxes = page.locator('form#create-form input[type="checkbox"]');
  const total = await boxes.count();
  for (let i = 0; i < total; i++) {
    await boxes.nth(i).check({ force: true, timeout: 3_000 }).catch(() => {});
  }
  console.log(`Checked ${total} scope checkbox(es).`);

  // ── Submit ─────────────────────────────────────────────────────────────
  const submitBtn = page.locator('form#create-form button[type="submit"]').first();
  if (await submitBtn.count() > 0) {
    await submitBtn.click();
  } else {
    // Fallback: any prominent button inside the form
    await page.locator('form#create-form button').last().click();
  }
}

/**
 * Extract the PAT from the page after the form is submitted.
 *
 * SmartThings shows the generated token once after submit — it typically
 * appears in a read-only input or a highlighted text block.  We wait for
 * the UUID pattern to appear anywhere on the page rather than sleeping.
 */
async function _extractToken(page, config) {
  // Wait for a UUID-like string to appear in the DOM (up to 15 s)
  try {
    await page.waitForFunction(
      (pattern) => {
        const re = new RegExp(pattern, 'i');
        return re.test(document.body.innerText);
      },
      '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
      { timeout: 15_000 }
    );
  } catch {
    // Token may not be UUID format — fall through to other strategies
  }

  // Strategy 1: read-only or text input containing a UUID
  const inputs = page.locator('input[readonly], input.form-control, input[type="text"]');
  const inputCount = await inputs.count();
  for (let i = 0; i < inputCount; i++) {
    const val = await inputs.nth(i).inputValue().catch(() => '');
    const match = val.match(TOKEN_PATTERN);
    if (match) return match[0];
  }

  // Strategy 2: <code>, <pre>, or <samp>
  const codeEls = page.locator('code, pre, samp');
  const codeCount = await codeEls.count();
  for (let i = 0; i < codeCount; i++) {
    const text = await codeEls.nth(i).textContent().catch(() => '');
    const match = (text || '').match(TOKEN_PATTERN);
    if (match) return match[0];
  }

  // Strategy 3: any element labelled with "token" or "secret"
  const labelledEls = page.locator('[aria-label*="token" i], [data-testid*="token" i], .token-value, #token-value');
  const labelCount = await labelledEls.count();
  for (let i = 0; i < labelCount; i++) {
    const text = await labelledEls.nth(i).textContent().catch(() => '');
    const match = (text || '').match(TOKEN_PATTERN);
    if (match) return match[0];
  }

  // Strategy 4: full-page text scan
  const bodyText = await page.evaluate(() => document.body.innerText);
  const match = bodyText.match(TOKEN_PATTERN);
  if (match) return match[0];

  return null;
}

/**
 * Write `content` to `filePath` atomically using a temp file + rename.
 * Ensures the directory exists before writing.
 *
 * Uses temp file in same directory as output to avoid cross-device link errors.
 */
async function _writeTokenAtomic(filePath, content) {
  const dir     = path.dirname(filePath);
  const tmpFile = path.join(dir, `.st-token.tmp`);

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpFile, content + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, filePath);
  } catch (err) {
    // Clean up temp file if rename failed
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    throw err;
  }
}

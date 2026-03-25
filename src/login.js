'use strict';

/**
 * login.js — Samsung SSO login flow for SmartThings token renewal.
 *
 * Verified selectors (March 2026):
 *   Email field:    input[name="account"]  (type="text", NOT type="email")
 *   Remember ID:    input[type="checkbox"] first
 *   Next button:    button.MuiButton-contained first (locale-independent)
 *   CAPTCHA:        iframe[src*="recaptcha"]  (appears when account flagged)
 *   Password field: input[type="password"]
 *   Sign-in button: button.MuiButton-contained first
 */

function _rand(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function _humanDelay(page, min = 600, max = 1400) {
  await page.waitForTimeout(_rand(min, max));
}

async function _attemptLogin(page, config) {
  console.log('Logging in...');
  page.setDefaultTimeout(config.actionTimeout);

  // 1. Navigate — Samsung SSO redirect follows
  await page.goto(config.tokenUrl, { waitUntil: 'networkidle' });

  // 2. Wait for email field
  await page.waitForSelector('input[name="account"]', { timeout: config.actionTimeout });
  await _humanDelay(page, 800, 1600);

  // 3. Tick "Remember my ID" — looks like a returning user
  try {
    const rememberBox = page.locator('input[type="checkbox"]').first();
    if (!await rememberBox.isChecked({ timeout: 2000 })) {
      await rememberBox.check({ timeout: 3000 });
      await _humanDelay(page, 200, 500);
    }
  } catch { /* not always present */ }

  // 4. Type email
  await page.click('input[name="account"]');
  await _humanDelay(page, 200, 400);
  await page.keyboard.type(config.email, { delay: _rand(60, 120) });
  await _humanDelay(page, 400, 900);

  // 5. Click Next
  const nextBtn = page.locator('button.MuiButton-contained').first();
  await nextBtn.hover();
  await _humanDelay(page, 200, 500);
  await nextBtn.click();

  // 6. Post-email checks
  await page.waitForTimeout(3000);
  await _assertNotBlocked(page);
  await _handleCaptchaIfPresent(page, config);

  // 7. Fill password
  await page.waitForSelector('input[type="password"]', { timeout: config.actionTimeout });
  await _humanDelay(page, 500, 1000);
  await page.locator('input[type="password"]').first().click();
  await _humanDelay(page, 150, 300);
  await page.keyboard.type(config.password, { delay: _rand(55, 110) });
  await _humanDelay(page, 400, 900);

  // 8. Click Sign in
  const signInBtn = page.locator('button.MuiButton-contained').first();
  await signInBtn.hover();
  await _humanDelay(page, 200, 400);
  await signInBtn.click();
  await page.waitForTimeout(3000);

  // 9. Post-sign-in block check
  await _assertNotBlocked(page);

  // 10. MFA detection — wait for redirect instead of sleeping
  if (await _detectMFA(page)) {
    console.warn('[WARNING] MFA / 2-step verification detected.');
    console.warn('[WARNING] Complete the verification in the browser window.');
    console.warn('[WARNING] Script continues automatically once done (up to 3 min).');
    await page.waitForFunction(
      () => window.location.hostname.includes('smartthings.com'),
      { timeout: 180_000 }
    );
    console.log('MFA completed, continuing...');
    return;
  }

  // 11. Wait for SmartThings redirect
  await _assertNotBlocked(page);
  await page.waitForFunction(
    () => window.location.hostname.includes('smartthings.com'),
    { timeout: config.actionTimeout }
  );
  console.log('Login successful.');
}

async function _handleCaptchaIfPresent(page, config) {
  const captchaFrame = await page.$('iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], iframe[src*="captcha"]')
    .catch(() => null);

  if (!captchaFrame) return;

  console.log('reCAPTCHA detected — attempting auto-solve...');

  // The checkbox lives inside the reCAPTCHA iframe.
  // We get the frame context and click the checkbox element directly.
  try {
    const frame = await captchaFrame.contentFrame();
    if (frame) {
      // Move mouse naturally toward the iframe before clicking
      const box = await captchaFrame.boundingBox();
      if (box) {
        await page.mouse.move(
          box.x + box.width * 0.3 + _rand(0, 10),
          box.y + box.height * 0.5 + _rand(-3, 3),
          { steps: _rand(8, 15) }
        );
        await page.waitForTimeout(_rand(200, 500));
      }

      // Click the reCAPTCHA checkbox span
      await frame.waitForSelector('.recaptcha-checkbox-border, #recaptcha-anchor', { timeout: 8000 });
      await frame.click('.recaptcha-checkbox-border, #recaptcha-anchor');
      console.log('reCAPTCHA checkbox clicked, waiting for result...');
    }
  } catch (e) {
    console.warn('[WARNING] Could not click reCAPTCHA checkbox automatically:', e.message);
  }

  // Wait up to 8 s to see if we passed (password field appears = success)
  // or if a visual challenge appeared (canvas/bframe iframe = puzzle)
  const result = await Promise.race([
    page.waitForSelector('input[type="password"]', { timeout: 8000 }).then(() => 'passed'),
    page.waitForSelector('iframe[src*="bframe"], iframe[title*="challenge"]', { timeout: 8000 }).then(() => 'challenge'),
  ]).catch(() => 'timeout');

  if (result === 'passed') {
    console.log('reCAPTCHA passed automatically.');
    await page.waitForTimeout(600);
    return;
  }

  // Auto-solve failed — need human intervention
  if (config.headless) {
    throw new Error(
      'reCAPTCHA could not be solved automatically in headless mode.\n' +
      'Fix:\n' +
      '  1. Set HEADLESS=false in .env\n' +
      '  2. Run: npm run renew\n' +
      '  3. Solve the CAPTCHA in the browser window\n' +
      '  4. After success, set HEADLESS=true for cron\n' +
      'CAPTCHA clears after one successful interactive login.'
    );
  }

  if (result === 'challenge') {
    console.warn('[WARNING] reCAPTCHA image challenge appeared — please solve it in the browser window.');
  } else {
    console.warn('[WARNING] reCAPTCHA auto-solve timed out — please click "I\'m not a robot" in the browser.');
  }
  console.warn('[WARNING] Script continues automatically once solved (up to 120 s).');
  await page.waitForSelector('input[type="password"]', { timeout: 120_000 });
  console.log('CAPTCHA resolved, continuing...');
  await page.waitForTimeout(800);
}

async function _assertNotBlocked(page) {
  if (page.url().includes('/blocked')) {
    throw new Error(
      'Samsung Account temporarily blocked this session (unusual activity).\n' +
      'Wait 1–4 hours, then run with HEADLESS=false for your first retry.\n' +
      'Do NOT re-run repeatedly while blocked — it extends the lock.'
    );
  }
}

async function _detectMFA(page) {
  try {
    await page.waitForFunction(
      () => {
        const t = document.body.innerText.toLowerCase();
        return t.includes('two-step') || t.includes('2-step') ||
          t.includes('verification code') || t.includes('authenticat') ||
          t.includes('one-time') || t.includes('otp') ||
          t.includes('verify your identity') || t.includes('verificatiecode');
      },
      { timeout: 4_000 }
    );
    return true;
  } catch { return false; }
}

async function loginWithRetry(page, config) {
  try {
    await _attemptLogin(page, config);
  } catch (firstError) {
    // Don't retry errors that need human action
    if (
      firstError.message.includes('blocked') ||
      firstError.message.includes('reCAPTCHA') ||
      firstError.message.includes('has been closed') ||
      firstError.message.includes('Target page')
    ) {
      throw firstError;
    }

    console.warn(`[WARNING] First login attempt failed: ${firstError.message}`);
    console.warn('[WARNING] Retrying login once...');
    await page.goto('about:blank');
    await page.waitForTimeout(3_000);
    await _attemptLogin(page, config);
  }
}

module.exports = { loginWithRetry };

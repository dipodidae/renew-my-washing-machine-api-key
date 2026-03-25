'use strict';

const path = require('path');
require('dotenv').config();

/**
 * Validate that a required environment variable is set.
 * Throws a clear error if missing so the script aborts before the browser opens.
 */
function requireEnv(name) {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}\nCopy .env.example to .env and fill in your values.`);
  }
  return value.trim();
}

const email    = requireEnv('SMARTTHINGS_EMAIL');
const password = requireEnv('SMARTTHINGS_PASSWORD');

const tokenUrl   = (process.env.SMARTTHINGS_TOKEN_URL || 'https://account.smartthings.com/tokens').trim();
const outputPath = path.resolve(process.env.OUTPUT_PATH || './storage/token.txt');
const headless   = (process.env.HEADLESS || 'true').trim().toLowerCase() !== 'false';

// 30-second timeout for every browser action
const actionTimeout = 30_000;

// Chromium launch options — --no-sandbox is required on Raspberry Pi and most
// Linux environments that run without a user namespace.
// --disable-blink-features=AutomationControlled is an extra layer on top of the
// stealth plugin (playwright-extra + puppeteer-extra-plugin-stealth).
const launchOptions = {
  headless,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-blink-features=AutomationControlled',
    // Match the window dimensions a regular desktop user would have
    '--window-size=1280,800',
  ],
  timeout: 60_000,
};

// Browser context options.
// IMPORTANT: the User-Agent major version (145) MUST match the Playwright
// Chromium build (145.0.7632.6) — a mismatch is a strong bot signal.
// The stealth plugin patches navigator.webdriver, window.chrome, plugins, etc.
const contextOptions = {
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
  viewport: { width: 1280, height: 800 },
  locale: 'en-GB',
  timezoneId: 'Europe/Amsterdam',
  colorScheme: 'light',
  // Pretend to have a real screen behind the viewport
  screen: { width: 1920, height: 1080 },
};

module.exports = {
  email,
  password,
  tokenUrl,
  outputPath,
  headless,
  actionTimeout,
  launchOptions,
  contextOptions,
};

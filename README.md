# SmartThings Token Renewer

Automates SmartThings Personal Access Token renewal with Playwright.

This project logs into Samsung Account, navigates to the SmartThings token page, creates a fresh Personal Access Token, and writes it atomically to disk. It is intended for unattended Linux or Raspberry Pi setups where another service needs a current token available in a local file.

## What It Does

- Opens Chromium through Playwright
- Logs into Samsung Account with your credentials from `.env`
- Handles SmartThings redirect flow
- Detects MFA and waits for you to complete it in the browser when required
- Attempts to pass the reCAPTCHA checkbox automatically, with interactive fallback
- Opens the new-token form, names the token `auto-renewed`, and selects all available scopes
- Extracts the generated token from the page
- Writes the token to `storage/token.txt` or your configured `OUTPUT_PATH`

## Why This Exists

SmartThings Personal Access Tokens are shown once and have to be recreated through the web UI. If you run home automation or appliance integrations on a Raspberry Pi, doing that manually is annoying and brittle. This script turns the browser flow into a repeatable command that can be run on demand or from cron.

## Requirements

| Dependency | Version |
| --- | --- |
| Node.js | 18+ |
| npm | 9+ |
| OS | Linux / Raspberry Pi OS tested |
| Browser | Playwright Chromium |

## Stack

- Node.js
- Playwright
- `playwright-extra`
- `puppeteer-extra-plugin-stealth`
- `dotenv`

The browser is configured with Linux-friendly launch flags such as `--no-sandbox`, plus a realistic desktop fingerprint to reduce Samsung bot-detection issues.

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Install Chromium for Playwright

```bash
npx playwright install chromium
```

### 3. Create your environment file

```bash
cp .env.example .env
```

Fill in your Samsung credentials:

```env
SMARTTHINGS_EMAIL=you@example.com
SMARTTHINGS_PASSWORD=your-password
OUTPUT_PATH=./storage/token.txt
HEADLESS=true
SMARTTHINGS_TOKEN_URL=https://account.smartthings.com/tokens
```

### 4. Run the renewal

```bash
npm run renew
```

On success, the script writes the token to `OUTPUT_PATH` and logs a short preview.

## First Run Recommendation

Use headful mode the first time:

```env
HEADLESS=false
```

Then run:

```bash
npm run renew
```

This gives you a visible browser window so you can handle any MFA or CAPTCHA flow that Samsung decides to show.

After one successful interactive run, switch back to headless mode for automation.

## How It Works

1. Loads configuration from `.env`
2. Launches Chromium with Playwright Extra and the stealth plugin
3. Navigates to SmartThings token management
4. Completes Samsung login using the current live selectors
5. Detects reCAPTCHA and tries the checkbox automatically
6. Detects MFA and waits up to 3 minutes for completion
7. Opens the new token form
8. Sets the token name to `auto-renewed`
9. Checks every available scope checkbox
10. Submits the form and extracts the generated token
11. Writes the token atomically using a temp file plus rename

## Environment Variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SMARTTHINGS_EMAIL` | Yes | - | Samsung account email |
| `SMARTTHINGS_PASSWORD` | Yes | - | Samsung account password |
| `OUTPUT_PATH` | No | `./storage/token.txt` | Where the generated token is written |
| `HEADLESS` | No | `true` | Set to `false` for visible browser debugging |
| `SMARTTHINGS_TOKEN_URL` | No | `https://account.smartthings.com/tokens` | Entry URL for token management |

## Output

Successful runs produce a file containing a single token line:

```text
xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

The file is written with owner-only permissions where supported and replaced atomically to avoid partial writes.

Default output:

```text
storage/token.txt
```

## Running From Cron

Example: renew every 6 hours.

```cron
0 */6 * * * cd /home/pi/renew-my-washing-machine-api-key && npm run renew >> /home/pi/logs/smartthings-token.log 2>&1
```

Create the log directory first if needed:

```bash
mkdir -p /home/pi/logs
```

## Failure Behavior

If renewal fails:

- The process exits with code `1`
- An error screenshot is saved to `storage/error.png`
- The console logs the failing step

The screenshot is useful when Samsung changes the UI or shows a new verification step.

## Raspberry Pi Notes

- The script is designed for Linux-style environments and includes `--no-sandbox`
- Playwright installs an ARM-compatible Chromium build on Raspberry Pi
- First-run interactive login is strongly recommended on Pi devices because MFA and CAPTCHA are more likely to appear during repeated failed attempts

## Known Limitations

### MFA

The script does not enter one-time verification codes for you. If Samsung prompts for MFA, the browser stays open and the script waits for completion.

### CAPTCHA

The script can try the reCAPTCHA checkbox automatically, but image challenges may still require manual intervention. In headless mode, unresolved CAPTCHA will fail the run.

### Scope Selection

The current implementation checks every available scope in the token form. If you want a narrower token, update the form logic in `src/renewToken.js`.

### UI Drift

Samsung and SmartThings can change markup, button labels, or flow order at any time. If that happens, the selectors in `src/login.js` or `src/renewToken.js` may need updating.

## Troubleshooting

### Browser closes early or login fails

Set `HEADLESS=false` and rerun so you can watch the exact failure.

### Samsung temporarily blocks the account

If Samsung flags repeated attempts as unusual activity, stop retrying and wait before trying again. Repeated reruns while blocked usually make recovery slower.

### Token not found after submit

Check `storage/error.png` and inspect the post-submit page. SmartThings may have changed how the token is displayed.

### Want to inspect the live page manually

You can use Playwright tooling directly to inspect the DOM:

```bash
npx @playwright/cli open https://account.smartthings.com/tokens
```

## Repository Layout

```text
.
├── src/
│   ├── config.js
│   ├── login.js
│   └── renewToken.js
├── storage/
│   └── token.txt
├── .env.example
├── package.json
└── README.md
```

## Security Notes

- Do not commit `.env`
- Do not commit generated tokens
- Rotate the Samsung password immediately if it was ever exposed
- Treat the token file as a secret used by downstream automation

## License

No license file is included in this repository yet. Add one if you plan to publish or share the project broadly.

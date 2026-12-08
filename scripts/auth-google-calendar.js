#!/usr/bin/env node
// One-time helper that creates a CALENDAR-ONLY Google key for the Hub.
//
// It saves GOOGLE_CALENDAR_REFRESH_TOKEN to .env.local and prints it so it can
// be pasted into Vercel. It never touches GOOGLE_REFRESH_TOKEN (the Hub's main
// Drive/Sheets key), so nothing else in the Hub changes.
//
// Used by src/lib/recap-review-block.ts to book "Review recap" blocks.
// Permissions asked for:
//   • calendar.events   — see, add and edit events (the booker only ever adds)
//   • calendar.freebusy — see when you're busy (no event details)
//
// Run with:  node --env-file=.env.local scripts/auth-google-calendar.js
// (From the hub-claude worktree: ENV_PATH=../hub/.env.local node --env-file=../hub/.env.local scripts/auth-google-calendar.js)
// Sign in as peyton@pstgm.com when the browser asks.

const fs = require('fs');
const path = require('path');
const http = require('http');
const { URL } = require('url');
const { google } = require('googleapis');

const CID = process.env.GOOGLE_CLIENT_ID;
const CSEC = process.env.GOOGLE_CLIENT_SECRET;
if (!CID || !CSEC) {
  console.error('Missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET. Run with --env-file=.env.local');
  process.exit(1);
}

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
];

async function main() {
  // 1. One-shot listener on 127.0.0.1 for Google's redirect (same as auth-google-drive.js).
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const redirectUri = `http://127.0.0.1:${port}`;

  const oauth2 = new google.auth.OAuth2(CID, CSEC, redirectUri);
  const url = oauth2.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES });

  console.log('\nOpening Google in your browser now. Sign in as peyton@pstgm.com and click Allow.');
  console.log('(If nothing opens, copy this link into Chrome on THIS Mac:)\n');
  console.log(url);
  console.log('\nWaiting for Google (15 minutes)...\n');
  try { require('child_process').spawn('open', [url], { stdio: 'ignore', detached: true }).unref(); } catch {}

  let timer;
  const code = await new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout waiting for Google')), 15 * 60 * 1000);
    server.on('request', (req, res) => {
      const u = new URL(req.url, redirectUri);
      const err = u.searchParams.get('error');
      const c = u.searchParams.get('code');
      if (err) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(`<html><body><h1>Sign-in failed</h1><p>${err}</p><p>You can close this tab.</p></body></html>`);
        return reject(new Error(`Google returned: ${err}`));
      }
      if (c) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>Done.</h1><p>You can close this tab and go back to Terminal.</p></body></html>');
        return resolve(c);
      }
      res.writeHead(204).end();
    });
  }).finally(() => {
    clearTimeout(timer);
    server.close();
  });

  const { tokens } = await oauth2.getToken(code);
  if (!tokens.refresh_token) {
    console.error('\nGoogle did not return a key. Remove the app at https://myaccount.google.com/permissions and run this again.');
    process.exit(2);
  }

  // 2. Quick check: can this key see the work calendar's busy times?
  oauth2.setCredentials(tokens);
  const cal = google.calendar({ version: 'v3', auth: oauth2 });
  const now = new Date();
  const fb = await cal.freebusy.query({
    requestBody: {
      timeMin: now.toISOString(),
      timeMax: new Date(now.getTime() + 86400000).toISOString(),
      items: [{ id: 'peyton@pstgm.com' }],
    },
  });
  const errs = fb.data.calendars?.['peyton@pstgm.com']?.errors;
  if (errs?.length) {
    console.error(`\nThe key was made, but it can't see peyton@pstgm.com (${errs[0].reason}). Did you sign in as a different account?`);
    process.exit(3);
  }
  console.log('Check passed: the key can see your work calendar.');

  // 3. Print for Vercel first, then try to save to .env.local (only this one line).
  console.log('\nPaste this into Vercel as the value of GOOGLE_CALENDAR_REFRESH_TOKEN (treat it like a password):\n');
  console.log(tokens.refresh_token + '\n');

  const envPath = process.env.ENV_PATH || path.resolve(__dirname, '..', '.env.local');
  try {
    let env = fs.readFileSync(envPath, 'utf8');
    const line = `GOOGLE_CALENDAR_REFRESH_TOKEN=${tokens.refresh_token}`;
    env = /^GOOGLE_CALENDAR_REFRESH_TOKEN=/m.test(env)
      ? env.replace(/^GOOGLE_CALENDAR_REFRESH_TOKEN=.*$/m, line)
      : env + (env.endsWith('\n') ? '' : '\n') + line + '\n';
    fs.writeFileSync(envPath, env);
    console.log(`Also saved to ${envPath}`);
  } catch {
    console.log(`(Couldn't save to ${envPath}; that's fine, Vercel is what matters.)`);
  }
}

main().catch((e) => { console.error('Failed:', e.message); process.exit(1); });

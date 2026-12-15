// ============================================================
// GET /api/cron/posting-content-sync — approved content fills posting pages.
//
// Every 10 minutes this checks each campaign's sheet. When an athlete's
// content is ticked as brand-approved and their Content cell links to a Drive
// folder, the video, cover, carousel photos and post dates are put on that
// athlete's posting page. Only empty slots are filled; nothing is replaced.
// The work is in src/lib/posting-content-sync.ts.
//
// WHO CAN CALL IT
//   - Vercel's scheduler, with `Authorization: Bearer <CRON_SECRET>`
//   - a signed-in Hub staff member, in the browser
//
// MODES
//   (no params)   do the work
//   ?dry=1        only report what WOULD be added; copy and change nothing
// ============================================================

import { NextResponse } from 'next/server';
import { getHubStaff } from '@/lib/staff-auth';
import { syncApprovedContent } from '@/lib/posting-content-sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const TIME_BUDGET_MS = 240_000; // stop well inside the 300 s limit

async function authorized(req: Request): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret && (req.headers.get('authorization') || '') === `Bearer ${secret}`) return true;
  if (!secret && process.env.NODE_ENV !== 'production') return true;
  const staff = await getHubStaff();
  return staff.ok;
}

export async function GET(req: Request) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  }
  const dryRun = new URL(req.url).searchParams.get('dry') === '1';
  const reports = await syncApprovedContent({ dryRun, budgetMs: TIME_BUDGET_MS });
  for (const r of reports) {
    if (r.added.length || r.needsAPerson.length || r.error) {
      console.log('[posting-content-sync]', JSON.stringify(r));
    }
  }
  return NextResponse.json({ dryRun, reports });
}

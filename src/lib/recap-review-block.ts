// src/lib/recap-review-block.ts
// ─────────────────────────────────────────────────────────────
// Books a 30-minute "Review recap" block on Peyton's work calendar the
// moment a recap request arrives, then DMs him one line about it.
//
// Replaces the Claude "Recap watcher" scheduled task, which polled Slack
// three times a day. Called from:
//   • the Slack "Request a recap" form (api/slack/recap → startRequest)
//   • the Recap Queue List intake cron (api/cron/recap-intake), for
//     requests still coming through the old #campaign-recaps channel
//
// Safe to call twice for the same recap: it looks for an existing block
// (by a hidden recap key, then by title) and won't book a second one.
// Never throws — a calendar problem must not break the recap build.
// ─────────────────────────────────────────────────────────────

import { google } from "googleapis";
import { slack, RECAP_OWNER_ID } from "@/lib/slack-recap/api";
import { pickReviewSlot, TZ, type Busy } from "@/lib/recap-review-slot";

const WORK_CAL = process.env.RECAP_REVIEW_CALENDAR_ID || "peyton@pstgm.com";
const PERSONAL_CAL = process.env.RECAP_REVIEW_PERSONAL_CALENDAR_ID || "peytonjula@gmail.com";
const TITLE_PREFIX = "Review recap:";

export interface ReviewRequest {
  /** Stable id for this recap, e.g. the campaign_recaps id or "queue:921". */
  key: string;
  /** "Brand · Campaign" as people say it. */
  name: string;
  /** Slack user id of the person who asked (optional). */
  requesterId?: string;
  /** YYYY-MM-DD, Eastern. */
  due?: string;
  /** Where it came from, e.g. "Slack recap form" or "#campaign-recaps Queue List". */
  source: string;
  trackerUrl?: string;
  folderUrl?: string;
}

export type ReviewOutcome =
  | { status: "booked"; start: Date; note?: string; eventLink?: string }
  | { status: "exists"; start?: Date }
  | { status: "failed"; reason: string };

const fmt = (d: Date) =>
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);

const fmtDue = (ymd?: string) => {
  if (!ymd) return "no deadline given";
  const [y, m, d] = ymd.split("-").map(Number);
  return "due " + new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

async function requesterFirstName(userId?: string): Promise<string | undefined> {
  if (!userId) return undefined;
  try {
    const r = await slack("users.info", { user: userId });
    const p = r?.user?.profile;
    const full: string = p?.first_name || p?.real_name || p?.display_name || "";
    return full.split(" ")[0] || undefined;
  } catch {
    return undefined;
  }
}

/** Book the review block (if none exists) and DM Peyton. Never throws. */
export async function bookRecapReview(req: ReviewRequest, now = new Date()): Promise<ReviewOutcome> {
  let outcome: ReviewOutcome;
  try {
    outcome = await book(req, now);
  } catch (e: any) {
    outcome = { status: "failed", reason: e?.message || String(e) };
  }
  try {
    await dmOwner(req, outcome);
  } catch {
    // DM is best-effort
  }
  return outcome;
}

/**
 * Calendar-only Google key (GOOGLE_CALENDAR_REFRESH_TOKEN, made by
 * scripts/auth-google-calendar.js). Kept separate from the Hub's main
 * Drive/Sheets key so adding calendar access can't break anything else.
 */
function calendarAuth() {
  const token = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;
  if (!token) throw new Error("the Hub has no calendar key yet (GOOGLE_CALENDAR_REFRESH_TOKEN isn't set in Vercel)");
  const client = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
  client.setCredentials({ refresh_token: token });
  return client;
}

async function book(req: ReviewRequest, now: Date): Promise<ReviewOutcome> {
  const calendar = google.calendar({ version: "v3", auth: calendarAuth() });
  const timeMin = new Date(now.getTime() - 7 * 86400000).toISOString();
  const timeMax = new Date(now.getTime() + 21 * 86400000).toISOString();

  // 1. Already booked? First by hidden key, then by title.
  const byKey = await calendar.events.list({
    calendarId: WORK_CAL,
    timeMin,
    timeMax,
    singleEvents: true,
    privateExtendedProperty: [`recapKey=${req.key}`],
  });
  const keyHit = byKey.data.items?.[0];
  if (keyHit) return { status: "exists", start: keyHit.start?.dateTime ? new Date(keyHit.start.dateTime) : undefined };

  const byTitle = await calendar.events.list({ calendarId: WORK_CAL, timeMin, timeMax, singleEvents: true, q: TITLE_PREFIX });
  const titleHit = (byTitle.data.items || []).find((ev) => norm(ev.summary || "").includes(norm(req.name)));
  if (titleHit) return { status: "exists", start: titleHit.start?.dateTime ? new Date(titleHit.start.dateTime) : undefined };

  // 2. Busy times on both calendars (personal is read-only, and optional).
  const fb = await calendar.freebusy.query({
    requestBody: { timeMin: now.toISOString(), timeMax, timeZone: TZ, items: [{ id: WORK_CAL }, { id: PERSONAL_CAL }] },
  });
  const cals = fb.data.calendars || {};
  if (cals[WORK_CAL]?.errors?.length) {
    return { status: "failed", reason: `couldn't read your work calendar (${cals[WORK_CAL].errors![0].reason})` };
  }
  const busy: Busy[] = [];
  for (const id of [WORK_CAL, PERSONAL_CAL]) {
    for (const b of cals[id]?.busy || []) {
      if (b.start && b.end) busy.push({ start: new Date(b.start), end: new Date(b.end) });
    }
  }

  // 3. Pick and book.
  const slot = pickReviewSlot(now, req.due, busy);
  if (!slot) return { status: "failed", reason: "no free 30 minutes in the next week" };

  const who = await requesterFirstName(req.requesterId);
  const summary = `${TITLE_PREFIX} ${req.name} (${who ? `to ${who}, ` : ""}${fmtDue(req.due)})`;
  const description = [
    `Requested by: ${who ?? (req.requesterId ? `<@${req.requesterId}>` : "unknown")}`,
    `From: ${req.source}`,
    `Asked: ${fmt(now)}`,
    `Deadline: ${req.due ? fmtDue(req.due).replace("due ", "") : "none given"}`,
    req.trackerUrl ? `Tracker: ${req.trackerUrl}` : "",
    req.folderUrl ? `Content folder: ${req.folderUrl}` : "",
    slot.note ? `\nNote: ${slot.note}` : "",
  ].filter(Boolean).join("\n");

  const ev = await calendar.events.insert({
    calendarId: WORK_CAL,
    sendUpdates: "none",
    requestBody: {
      summary,
      description,
      start: { dateTime: slot.start.toISOString(), timeZone: TZ },
      end: { dateTime: slot.end.toISOString(), timeZone: TZ },
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 15 }] },
      extendedProperties: { private: { recapKey: req.key } },
    },
  });
  return { status: "booked", start: slot.start, note: slot.note, eventLink: ev.data.htmlLink || undefined };
}

async function dmOwner(req: ReviewRequest, o: ReviewOutcome) {
  if (o.status === "exists") return; // already told him when it was booked
  const who = req.requesterId ? `<@${req.requesterId}>` : "Someone";
  const line =
    o.status === "booked"
      ? `*New recap request:* ${req.name}, from ${who}, ${fmtDue(req.due)}.\nReview block booked: *${fmt(o.start)}*${o.eventLink ? ` (<${o.eventLink}|open>)` : ""}.${o.note ? `\n_${o.note}_` : ""}`
      : `*New recap request:* ${req.name}, from ${who}, ${fmtDue(req.due)}.\n:warning: I couldn't book your review block: ${o.reason}. Please add one yourself.`;
  await slack("chat.postMessage", { channel: RECAP_OWNER_ID, text: line });
}

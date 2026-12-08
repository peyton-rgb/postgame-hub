// src/lib/recap-review-slot.ts
// ─────────────────────────────────────────────────────────────
// Pure slot picker for the "Review recap" calendar block.
//
// Given "now", an optional due date and Peyton's busy times, it picks the
// 30-minute window to book. No Google calls here, so it can be unit-tested.
//
// Rules (carried over from the old Claude "Recap watcher" scheduled task):
//   • 30 minutes, between 9:00 AM and 5:00 PM Eastern.
//   • On the due date if there is one, otherwise the next weekday.
//   • Prefer mid-afternoon (2:00–4:00 PM). On a due date, end at least
//     2 hours before 5 PM (so the latest start is 2:30 PM).
//   • Never a weekend unless the deadline itself is on that weekend day.
//   • Never overlap a busy time; never in the past.
//   • If the due day is full or already over, take the earliest free slot
//     on the following weekdays (up to 5), and say so via `note`.
// ─────────────────────────────────────────────────────────────

export const TZ = "America/New_York";
export const SLOT_MINUTES = 30;

export interface Busy {
  start: Date;
  end: Date;
}

export interface PickedSlot {
  start: Date;
  end: Date;
  /** Plain-English note when the slot isn't on the preferred day. */
  note?: string;
}

/** YYYY-MM-DD for a moment, as seen on an Eastern wall clock. */
export function easternDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Minutes past midnight UTC→Eastern offset for that moment (e.g. -300 in winter). */
function easternOffsetMinutes(d: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((asUtc - d.getTime()) / 60000);
}

/** The real moment that is `hh:mm` on an Eastern wall clock on `ymd`. */
export function easternTime(ymd: string, hh: number, mm: number): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  // Correct by the offset at that moment (twice, to settle across DST edges).
  let t = new Date(guess.getTime() - easternOffsetMinutes(guess) * 60000);
  t = new Date(guess.getTime() - easternOffsetMinutes(t) * 60000);
  return t;
}

function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function isWeekend(ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 || day === 6;
}

function nextWeekday(ymd: string): string {
  let d = addDays(ymd, 1);
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
}

/** Start times (minutes after midnight) in order of preference. */
function startOrder(latestStart: number, preferAfternoon: boolean): number[] {
  const all: number[] = [];
  for (let t = 9 * 60; t <= latestStart; t += SLOT_MINUTES) all.push(t);
  if (!preferAfternoon) return all; // earliest first
  const pref = all.filter((t) => t >= 14 * 60 && t < 16 * 60);
  const before = all.filter((t) => t < 14 * 60).reverse(); // closest to 2 PM first
  const after = all.filter((t) => t >= 16 * 60);
  return [...pref, ...before, ...after];
}

function overlaps(start: Date, end: Date, busy: Busy[]): boolean {
  return busy.some((b) => start < b.end && end > b.start);
}

function firstFree(ymd: string, order: number[], now: Date, busy: Busy[]): PickedSlot | null {
  const earliest = new Date(now.getTime() + 15 * 60000);
  for (const mins of order) {
    const start = easternTime(ymd, Math.floor(mins / 60), mins % 60);
    const end = new Date(start.getTime() + SLOT_MINUTES * 60000);
    if (start < earliest) continue;
    if (overlaps(start, end, busy)) continue;
    return { start, end };
  }
  return null;
}

/**
 * Pick the review slot.
 * @param due  YYYY-MM-DD (Eastern) or undefined.
 */
export function pickReviewSlot(now: Date, due: string | undefined, busy: Busy[]): PickedSlot | null {
  const today = easternDate(now);
  const validDue = due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : undefined;

  // 1. The preferred day.
  let day: string;
  let latest = 16 * 60 + 30; // 4:30 PM start = ends 5:00 PM
  if (validDue && validDue >= today) {
    day = validDue; // a weekend due date is allowed: the deadline is on that day
    latest = 14 * 60 + 30; // end 2h before a 5 PM deadline
  } else {
    day = nextWeekday(today);
  }
  const overdue = !!validDue && validDue < today;
  if (!overdue) {
    const preferred = firstFree(day, startOrder(latest, true), now, busy);
    if (preferred) return preferred;
  }

  // 2. Fallback: earliest free slot, today first if it's a weekday or the
  //    due day, then the following weekdays.
  const tried: string[] = [];
  let d = validDue && validDue < today ? today : day;
  if (validDue && validDue < today && isWeekend(d)) d = nextWeekday(d);
  for (let i = 0; i < 6; i++) {
    if (!tried.includes(d)) {
      tried.push(d);
      const slot = firstFree(d, startOrder(16 * 60 + 30, false), now, busy);
      if (slot) {
        const why = validDue && validDue < today
          ? "The due date has already passed, so I booked the earliest free time."
          : validDue
            ? "The due day had no free 30 minutes, so I booked the earliest free time after it."
            : "That day was full, so I booked the earliest free time after it.";
        return { ...slot, note: why };
      }
    }
    d = nextWeekday(d);
  }
  return null;
}

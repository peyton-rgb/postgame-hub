import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickReviewSlot, easternTime, easternDate } from './recap-review-slot.ts';

const et = (ymd: string, h: number, m = 0) => easternTime(ymd, h, m);
const label = (d: Date) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(d);

test('easternTime handles winter (EST) offset', () => {
  assert.equal(et('2026-12-09', 14).toISOString(), '2026-12-09T19:00:00.000Z');
});

test('easternTime handles summer (EDT) offset', () => {
  assert.equal(et('2026-07-09', 14).toISOString(), '2026-07-09T18:00:00.000Z');
});

test('no due date → next weekday at 2:00 PM', () => {
  const now = et('2026-12-08', 17, 30); // Tue evening
  const s = pickReviewSlot(now, undefined, [])!;
  assert.equal(easternDate(s.start), '2026-12-09');
  assert.equal(label(s.start), 'Wed 2:00 PM');
  assert.equal(s.note, undefined);
});

test('no due date on Friday → Monday, never the weekend', () => {
  const now = et('2026-12-11', 10); // Fri
  const s = pickReviewSlot(now, undefined, [])!;
  assert.equal(easternDate(s.start), '2026-12-14');
});

test('due date → that day, skipping busy times, latest start 2:30 PM', () => {
  const now = et('2026-12-08', 9);
  const busy = [{ start: et('2026-12-10', 13), end: et('2026-12-10', 15) }];
  const s = pickReviewSlot(now, '2026-12-10', busy)!;
  assert.equal(label(s.start), 'Thu 12:30 PM'); // 2:00/2:30 busy, then closest earlier
});

test('weekend due date is kept (deadline is that day)', () => {
  const now = et('2026-12-10', 9);
  const s = pickReviewSlot(now, '2026-12-12', [])!;
  assert.equal(easternDate(s.start), '2026-12-12');
});

test('due today, late afternoon → earliest free time left today, with a note', () => {
  const now = et('2026-12-08', 15, 10);
  const s = pickReviewSlot(now, '2026-12-08', [])!;
  assert.equal(label(s.start), 'Tue 3:30 PM');
  assert.ok(s.note);
});

test('due today after 5 PM → 9:00 AM next weekday', () => {
  const now = et('2026-12-08', 17, 30);
  const s = pickReviewSlot(now, '2026-12-08', [])!;
  assert.equal(label(s.start), 'Wed 9:00 AM');
});

test('past due date → earliest free time from today', () => {
  const now = et('2026-12-08', 10);
  const s = pickReviewSlot(now, '2026-12-01', [])!;
  assert.equal(label(s.start), 'Tue 10:30 AM');
  assert.ok(s.note);
});

test('never overlaps a busy block', () => {
  const now = et('2026-12-08', 17, 30);
  const busy = [{ start: et('2026-12-09', 9), end: et('2026-12-09', 17) }];
  const s = pickReviewSlot(now, undefined, busy)!;
  assert.equal(easternDate(s.start), '2026-12-10');
});

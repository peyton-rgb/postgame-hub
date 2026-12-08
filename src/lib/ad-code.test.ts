import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAdCode } from './post-link.ts';

test('a TikTok Spark code with # + / = passes and is trimmed', () => {
  const r = checkAdCode('tiktok', '  #KsX3/aB+9zQ==Lm0pR7tYwE2  ');
  assert.deepEqual(r, { ok: true, code: '#KsX3/aB+9zQ==Lm0pR7tYwE2' });
});

test('an Instagram ad code passes', () => {
  assert.equal(checkAdCode('instagram', 'AbC123dEf456').ok, true);
});

test('a pasted post link is refused', () => {
  const r = checkAdCode('instagram', 'https://www.instagram.com/reel/C9xAmPLE/');
  assert.equal(r.ok, false);
  const r2 = checkAdCode('tiktok', 'tiktok.com/@someone/video/123');
  assert.equal(r2.ok, false);
});

test('blank, spaced, too short and too long codes are refused', () => {
  assert.equal(checkAdCode('tiktok', '   ').ok, false);
  assert.equal(checkAdCode('tiktok', '#abc def ghi').ok, false);
  assert.equal(checkAdCode('instagram', 'abc').ok, false);
  assert.equal(checkAdCode('instagram', 'x'.repeat(601)).ok, false);
});

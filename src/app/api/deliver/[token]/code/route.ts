// ============================================================
// POST /api/deliver/[token]/code — the athlete sends one platform's ad code
//
// Public endpoint — no auth; the token is the gate. Body:
//   { postId, platform: 'instagram' | 'tiktok', code }
//
//   • Same gate as /link: postId only resolves if it belongs to the token's
//     own athlete (loadPackageState) — anything else is a 404.
//   • The code is shape-checked (checkAdCode, the same check the page runs).
//   • The link for that platform must be saved first; the code is stored on
//     that link row (migration 101).
//   • Never overwrites: a code already in is a 409. Staff can clear it.
//   • After the write, the code is mirrored to the campaign sheet and
//     maybeMarkPosted() runs — Posted now waits for both codes.
//
// Answers with the page's whole view, so the page can re-render from it.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { loadDeliverView, writeCode } from '@/lib/deliver-package';
import { CODE_PLATFORMS, checkAdCode, type CodePlatform } from '@/lib/post-link';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: { token: string } }
) {
  const body = await request.json().catch(() => ({}));
  const postId = typeof body?.postId === 'string' ? body.postId : null;
  const platform = body?.platform as CodePlatform;
  if (!CODE_PLATFORMS.includes(platform)) {
    return NextResponse.json({ error: 'Unknown platform' }, { status: 400 });
  }

  const check = checkAdCode(platform, body?.code);
  if (!check.ok) {
    return NextResponse.json({ error: check.error }, { status: 400 });
  }

  const result = await writeCode(params.token, postId, platform, check.code);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(await loadDeliverView(params.token));
}

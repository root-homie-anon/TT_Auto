/**
 * Auto-post approval-gate API route (D2c — route half).
 *
 * GET  /api/approval  — current run, post_ready queue, and any pending approval
 * POST /api/approval  — operator action: approve specific videoIds, or cancel
 *
 * Writes the per-run gate file (`state/approved-to-post.json`) consumed by the
 * poster (D2b), per `docs/architecture/auto-post-gate.md`. Approval is granular
 * by design (§1) — the operator passes each videoId explicitly, no "approve
 * all". The gate only causes posting when `features.autoPost` is on.
 *
 * SECURITY FLAG: This route mutates the auto-post gate and has no authentication
 * (SEC2). If the dashboard is not behind auth or network-level protection, this
 * endpoint is unauthenticated — same posture as /api/dead-letter. The gate stays
 * inert while features.autoPost is false, but a malicious write could pre-stage
 * an approval; gate it before exposing the dashboard beyond localhost.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { approveVideos, cancelPendingApproval, getApprovalState } from '@/lib/approval';

export const dynamic = 'force-dynamic';

// ─── GET ──────────────────────────────────────────────────────────────────────

export function GET(): NextResponse {
  try {
    return NextResponse.json(getApprovalState());
  } catch (err) {
    // The dashboard is unauthenticated (see SECURITY FLAG above), and fs errors
    // carry the server's absolute paths — `EACCES: ... open '/Users/.../state/x.json'`.
    // Log the real cause, hand the caller a fixed string.
    console.error('[api] handler failed', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// ─── POST ─────────────────────────────────────────────────────────────────────

const PostBodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('approve'),
    videoIds: z.array(z.string().min(1)).min(1).max(500),
  }),
  z.object({ action: z.literal('cancel') }),
]);

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = PostBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', issues: parsed.error.issues },
      { status: 400 },
    );
  }

  try {
    if (parsed.data.action === 'cancel') {
      const result = cancelPendingApproval();
      return NextResponse.json({ ok: true, action: 'cancel', cancelled: result.cancelled });
    }

    // action === 'approve'
    const result = approveVideos(parsed.data.videoIds);
    if (!result.ok) {
      if (result.reason === 'no_run') {
        return NextResponse.json({ error: 'no_run' }, { status: 409 });
      }
      // result.reason === 'unknown_ids'
      return NextResponse.json(
        { error: 'unknown_ids', unknownIds: result.unknownIds },
        { status: 400 },
      );
    }
    return NextResponse.json({
      ok: true,
      action: 'approve',
      approval: result.approval,
      duplicateIds: result.duplicateIds,
    });
  } catch (err) {
    // The dashboard is unauthenticated (see SECURITY FLAG above), and fs errors
    // carry the server's absolute paths — `EACCES: ... open '/Users/.../state/x.json'`.
    // Log the real cause, hand the caller a fixed string.
    console.error('[api] handler failed', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

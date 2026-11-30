// ============================================================
// /admin/content/captions — Captions tool.
//
// Paste the Drive link to a final video without captions → "Add captions".
// The FFmpeg worker adds the approved glass + red-fill karaoke captions and
// saves "<name> - Captioned.mp4" to the athlete's "Captions" folder (next to
// "No Captions"). Every caption line is checked against Kirsten's safe-zone
// guide and for a full red fill before anything is saved.
// Rows: public.caption_jobs (migration 099). Worker: ffmpeg-worker/captions/.
// ============================================================

import { requireAdmin } from "@/lib/admin/auth";
import { createServiceSupabase } from "@/lib/supabase-server";
import { PageHeader } from "@/components/admin/ui";
import { CaptionsTool } from "@/components/admin/content/CaptionsTool";
import { CAPTION_JOB_COLUMNS, type CaptionJob } from "@/lib/admin/content/caption-jobs";

export const dynamic = "force-dynamic";

export default async function CaptionsPage() {
  await requireAdmin("staff");
  const { data } = await createServiceSupabase()
    .from("caption_jobs")
    .select(CAPTION_JOB_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(50);

  return (
    <div className="max-w-3xl">
      <PageHeader title="Captions" subtitle="Paste the Drive link to a final video without captions, or to a folder of them (like an athlete's No Captions folder)." />
      <CaptionsTool initialJobs={(data ?? []) as CaptionJob[]} />
    </div>
  );
}

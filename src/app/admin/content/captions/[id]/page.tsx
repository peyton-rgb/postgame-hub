// ============================================================
// /admin/content/captions/[id] — Fix captions.
//
// Opens one finished run from the Captions page. Shows each caption line on a
// caption-free still with the Reels safe zone drawn on it; a line's words can be
// retyped and the line dragged up or down (never past the safe zone). Saving
// re-queues the same caption_jobs row and the worker re-renders from the saved
// lines. Rows: public.caption_jobs (migrations 099 + 105).
// ============================================================

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/admin/auth";
import { createServiceSupabase } from "@/lib/supabase-server";
import { PageHeader } from "@/components/admin/ui";
import { CaptionFixer } from "@/components/admin/content/CaptionFixer";
import { CAPTION_JOB_DETAIL_COLUMNS, type CaptionJobDetail } from "@/lib/admin/content/caption-jobs";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FixCaptionsPage({ params }: { params: { id: string } }) {
  await requireAdmin("staff");
  if (!UUID.test(params.id)) notFound();
  const { data } = await createServiceSupabase()
    .from("caption_jobs")
    .select(CAPTION_JOB_DETAIL_COLUMNS)
    .eq("id", params.id)
    .maybeSingle();
  if (!data) notFound();
  const job = data as unknown as CaptionJobDetail;

  return (
    <div className="max-w-5xl">
      <Link href="/admin/content/captions" className="text-[13px] font-semibold text-[#D73F09] hover:underline">
        ← Back to Captions
      </Link>
      <div className="mt-2">
        <PageHeader title="Fix captions" subtitle={job.source_name || "Video"} />
      </div>
      <CaptionFixer job={job} />
    </div>
  );
}

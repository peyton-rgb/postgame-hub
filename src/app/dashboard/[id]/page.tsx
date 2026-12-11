
"use client";

import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useParams } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase";
import type { Campaign, Athlete, Media, VisibleSections, KpiTargets, HeroMetricOverrideKey, CollabGroup } from "@/lib/types";
import { SchoolBadge } from "@/components/SchoolBadge";
import { ThumbnailModal } from "@/components/ThumbnailModal";
import { ThumbnailGate, type BlockingCard } from "@/components/ThumbnailGate";
import { MasonryPreview } from "@/components/MasonryPreview";
import { parseMetricsCSV, mergeAthleteData, detectCollabGroups, type ParsedAthlete } from "@/lib/csv-parser";
import { normalizeHandle } from "@/lib/handles";
import { deriveContainerCollab, containerGroupId } from "@/lib/collab-reconcile";
import { consolidateCollabGroups, rekeyCollabMedia } from "@/lib/collab-consolidate";
import MetricsSpreadsheet from "@/components/MetricsSpreadsheet";
import Link from "next/link";
// heic2any is browser-only; imported dynamically inside convertHeicIfNeeded()
import DrivePicker from "@/components/DrivePicker";
import AthleteDriveFolderPicker from "@/components/AthleteDriveFolderPicker";
import TeamCollabCard from "@/components/TeamCollabCard";
import CampaignEditorBanner from "@/components/CampaignEditorBanner";
import Tier3Picker from "@/components/Tier3Picker";
import { supabaseImageUrl } from "@/lib/supabase-image";
import { computeStats, pct, dollar, getTopPerformers, getTopPerformersByImpressions, formatEngagementRate, collabViewMismatches } from "@/lib/recap-helpers";
import dynamic from "next/dynamic";
const RichTextEditor = dynamic(() => import("@/components/RichTextEditor"), { ssr: false });

// Drag-and-drop reordering for the Step 3 (Select Posts) athletes list.
// @dnd-kit was already in package.json (used on the pitch editor page);
// this just wires the same primitives into the recap dashboard.
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { ReadinessCheckButton } from "@/components/ReadinessCheckButton";
const SECTION_LABELS: { key: keyof VisibleSections; label: string }[] = [
  { key: "brief", label: "Campaign Overview" },
  { key: "key_takeaways", label: "Key Takeaways" },
  { key: "kpi_targets", label: "KPI Targets" },
  { key: "metrics", label: "Campaign Metrics" },
  { key: "platform_breakdown", label: "Platform Breakdown" },
  { key: "top_performers", label: "Top Performers" },
  { key: "content_gallery", label: "Best In Class Content" },
  { key: "roster", label: "Campaign Roster" },
  { key: "clicks", label: "Clicks & Conversions" },
  { key: "sales", label: "Sales" },
];

const HERO_METRICS: { key: HeroMetricOverrideKey; label: string }[] = [
  { key: "athlete_count", label: "Athletes" },
  { key: "school_count", label: "Colleges" },
  { key: "sport_count", label: "Sports" },
  { key: "total_posts", label: "Total Posts" },
  { key: "combined_followers", label: "Total Followers" },
  { key: "total_impressions", label: "Total Impressions" },
  { key: "total_engagements", label: "Total Engagements" },
  { key: "ig_avg_engagement_rate", label: "IG Avg Eng Rate" },
  { key: "tiktok_avg_engagement_rate", label: "TikTok Avg Eng Rate" },
  { key: "total_clicks", label: "Clicks" },
  { key: "total_orders", label: "Orders" },
  { key: "total_sales", label: "Sales" },
];

function fmt(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, "") + "K";
  return n.toLocaleString();
}

// Placeholder crest initials from a school/team name (NEVER a real school mark).
// Strips filler words, then 3 letters of a single word or the leading initials.
function crestInitials(name: string): string {
  const stop = new Set(["university", "college", "of", "the", "state", "at", "softball", "baseball", "volleyball", "football"]);
  const words = name
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z]/gi, ""))
    .filter((w) => w && !stop.has(w.toLowerCase()));
  if (words.length === 0) return name.replace(/[^a-z]/gi, "").slice(0, 3).toUpperCase() || "—";
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.map((w) => w[0]).join("").slice(0, 3).toUpperCase();
}

// Order-independent key for an athlete-id set — used to match a detected collab
// group to the collab_containers row that covers the same set of athletes.
const collabSetKey = (ids: string[]) => [...ids].sort().join("|");

function generateDescription(campaignName: string, clientName: string, parsed: ParsedAthlete[]): {
  description: string;
  platform: string;
  tags: string[];
} {
  const athleteCount = parsed.length;

  // Gather available data
  const schools = new Set(parsed.map((a) => a.school).filter(Boolean));
  const sports = new Set(parsed.map((a) => a.sport).filter(Boolean));
  const schoolCount = schools.size;
  const sportCount = sports.size;

  let totalFollowers = 0;
  let hasIgFeed = false;
  let hasIgReel = false;
  let hasIgStory = false;
  let hasTiktok = false;

  for (const a of parsed) {
    totalFollowers += a.ig_followers || 0;
    if (a.metrics.ig_feed?.post_url) hasIgFeed = true;
    if (a.metrics.ig_reel?.post_url) hasIgReel = true;
    if (a.metrics.ig_story?.count) hasIgStory = true;
    if (a.metrics.tiktok?.post_url) hasTiktok = true;
  }

  const reachStr = fmt(totalFollowers);

  // Build platform string from actual data
  const igParts: string[] = [];
  if (hasIgFeed) igParts.push("Feed");
  if (hasIgReel) igParts.push("Reels");
  if (hasIgStory) igParts.push("Stories");
  const platformStr = [
    igParts.length > 0 ? `Instagram (${igParts.join(" + ")})` : null,
    hasTiktok ? "TikTok" : null,
  ].filter(Boolean).join(" + ") || "Instagram";

  // Build content type descriptions from actual data
  const contentTypes: string[] = [];
  if (hasIgFeed) contentTypes.push("feed posts");
  if (hasIgReel) contentTypes.push("Reels");
  if (hasIgStory) contentTypes.push("Stories");
  if (hasTiktok) contentTypes.push("TikTok");

  // Build description dynamically — only include what we know
  let line1 = `The ${clientName} ${campaignName} campaign activates ${athleteCount} college athletes`;
  if (schoolCount > 0 && sportCount > 0) {
    line1 += ` representing ${schoolCount} universities and ${sportCount} sports`;
  } else if (schoolCount > 0) {
    line1 += ` from ${schoolCount} universities`;
  } else if (sportCount > 0) {
    line1 += ` across ${sportCount} sports`;
  }

  if (contentTypes.length > 0) {
    line1 += ` through ${contentTypes.join(", ")} content`;
  }
  line1 += ".";

  let line2 = "";
  if (totalFollowers > 0) {
    line2 = `\n\nWith a combined social reach of ${reachStr}+ followers`;
    if (sportCount > 0) {
      const sportList = Array.from(sports).slice(0, 5).join(", ");
      line2 += `, this roster delivers audience coverage across ${sportList}`;
    }
    line2 += ` for ${clientName}.`;
  }

  const autoTags = [clientName, "Product Seeding", "Social First", "NIL Campaign"];

  return { description: line1 + line2, platform: platformStr, tags: autoTags };
}

// ── Top 50 Roster Editor (inline) ────────────────────────────

function Top50RosterEditor({
  athletes,
  setAthletes,
  campaignId,
  supabase,
  uploadFile,
  convertHeicIfNeeded,
}: {
  athletes: Athlete[];
  setAthletes: React.Dispatch<React.SetStateAction<Athlete[]>>;
  campaignId: string;
  supabase: ReturnType<typeof createBrowserSupabase>;
  uploadFile: (file: File, path: string) => Promise<string | null>;
  convertHeicIfNeeded: (file: File) => Promise<File>;
}) {
  const [saving, setSaving] = useState(false);
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvDragging, setCsvDragging] = useState(false);
  const csvDragCounter = useRef(0);
  const [headshotFetching, setHeadshotFetching] = useState(false);
  const [headshotProgress, setHeadshotProgress] = useState<{ done: number; total: number; found: number } | null>(null);

  async function handleCsvImport(file: File) {
    if (athletes.length > 0) {
      const ok = window.confirm(`This will replace all ${athletes.length} existing athletes. Continue?`);
      if (!ok) return;
    }

    setCsvImporting(true);

    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) { setCsvImporting(false); return; }

      // Parse header row — normalize to lowercase, trim whitespace
      const rawHeaders = lines[0].split(",").map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_ ]/g, ""));
      const colIndex = (variants: string[]) => {
        for (const v of variants) {
          const idx = rawHeaders.indexOf(v);
          if (idx !== -1) return idx;
        }
        return -1;
      };
      const iRank = colIndex(["rank", "#"]);
      const iName = colIndex(["name", "athlete name", "athlete"]);
      const iFirstName = colIndex(["first name", "first_name", "firstname"]);
      const iLastName = colIndex(["last name", "last_name", "lastname"]);
      const iSchool = colIndex(["school", "university"]);
      const iSport = colIndex(["sport"]);
      const iHandle = colIndex(["ig handle", "ig_handle", "handle", "instagram", "instagram profile"]);
      const iFollowers = colIndex(["ig followers", "ig_followers", "followers"]);
      const iNotes = colIndex(["notes", "bio"]);
      const iTag = colIndex(["campaign tag", "campaign_tag", "tag", "campaign participated in", "campaign"]);
      const iPostUrl = colIndex(["post url", "post_url", "url", "ig feed url", "ig_feed_url"]);
      const iReelUrl = colIndex(["ig reel url", "ig_reel_url"]);
      const iFeatured = colIndex(["featured"]);
      const iContentFolder = colIndex(["content folder", "content_folder", "content folder url", "content_folder_url"]);
      const iGender = colIndex(["gender"]);

      // Parse CSV rows (handles quoted fields with commas)
      const parseCsvRow = (line: string): string[] => {
        const fields: string[] = [];
        let current = "";
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (inQuotes) {
            if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; }
            else if (ch === '"') { inQuotes = false; }
            else { current += ch; }
          } else {
            if (ch === '"') { inQuotes = true; }
            else if (ch === ",") { fields.push(current.trim()); current = ""; }
            else { current += ch; }
          }
        }
        fields.push(current.trim());
        return fields;
      }

      // Delete existing athletes if any
      if (athletes.length > 0) {
        const existingIds = athletes.map((a) => a.id);
        await supabase.from("media").delete().in("athlete_id", existingIds);
        await supabase.from("athletes").delete().in("id", existingIds);
      }

      const toInsert: Record<string, unknown>[] = [];
      for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvRow(lines[i]);

        // Build name: prefer single "Name" column, fall back to First+Last
        let name = iName !== -1 ? cols[iName] || "" : "";
        if (!name && iFirstName !== -1) {
          const first = cols[iFirstName]?.trim() || "";
          const last = iLastName !== -1 ? cols[iLastName]?.trim() || "" : "";
          name = (first + " " + last).trim();
        }
        if (!name) continue;

        const rank = iRank !== -1 ? parseInt(cols[iRank]) || i : i;
        const school = iSchool !== -1 ? cols[iSchool] || "" : "";
        const sport = iSport !== -1 ? cols[iSport] || "" : "";
        const igHandle = iHandle !== -1 ? normalizeHandle(cols[iHandle]) : "";
        const igFollowers = iFollowers !== -1 ? parseInt(cols[iFollowers]?.replace(/[^0-9]/g, "")) || 0 : 0;
        const notes = iNotes !== -1 ? cols[iNotes] || "" : "";
        const campaignTag = iTag !== -1 ? cols[iTag] || "" : "";
        const gender = iGender !== -1 ? cols[iGender] || "" : "";
        const contentFolder = iContentFolder !== -1 ? cols[iContentFolder] || "" : "";
        const featured = iFeatured !== -1 ? cols[iFeatured]?.toLowerCase() === "yes" : false;

        // Post URL: prefer feed URL, fall back to reel URL
        let postUrl = iPostUrl !== -1 ? cols[iPostUrl] || "" : "";
        const reelUrl = iReelUrl !== -1 ? cols[iReelUrl] || "" : "";
        if (!postUrl && reelUrl) postUrl = reelUrl;

        const metrics: Record<string, unknown> = {};
        if (campaignTag) metrics.campaign_tag = campaignTag;
        if (contentFolder) metrics.content_folder_url = contentFolder;
        if (postUrl) metrics.ig_feed = { post_url: postUrl };
        if (reelUrl) metrics.ig_reel = { post_url: reelUrl };

        toInsert.push({
          campaign_id: campaignId,
          name,
          school,
          sport,
          gender,
          ig_handle: igHandle,
          ig_followers: igFollowers,
          notes,
          post_type: "IG Feed" as const,
          post_url: postUrl || null,
          sort_order: rank - 1,
          metrics,
          is_featured: featured,
          featured_order: featured ? rank : 0,
        });
      }

      if (toInsert.length > 0) {
        const { data: inserted } = await supabase
          .from("athletes")
          .insert(toInsert)
          .select();
        if (inserted) setAthletes(inserted);
      }
    } catch (e) {
      console.error("CSV import failed:", e);
      alert("CSV import failed. Check the file format and try again.");
    }

    setCsvImporting(false);
  }

  async function updateAthleteField(athleteId: string, field: string, value: any) {
    setAthletes((prev) =>
      prev.map((a) => {
        if (a.id !== athleteId) return a;
        if (field === "campaign_tag") {
          return { ...a, metrics: { ...a.metrics, campaign_tag: value } };
        }
        return { ...a, [field]: value };
      })
    );

    // Debounced save
    if (field === "campaign_tag") {
      const athlete = athletes.find((a) => a.id === athleteId);
      const newMetrics = { ...(athlete?.metrics || {}), campaign_tag: value };
      await supabase.from("athletes").update({ metrics: newMetrics }).eq("id", athleteId);
    } else {
      await supabase.from("athletes").update({ [field]: value }).eq("id", athleteId);
    }
  }

  async function handleHeadshotUpload(athleteId: string, file: File) {
    const converted = await convertHeicIfNeeded(file);
    const path = `${campaignId}/${athleteId}/headshot-${Date.now()}-${converted.name}`;
    const url = await uploadFile(converted, path);
    if (!url) return;
    const athlete = athletes.find((a) => a.id === athleteId);
    const newMetrics = { ...(athlete?.metrics || {}), headshot_url: url };
    await supabase.from("athletes").update({ metrics: newMetrics }).eq("id", athleteId);
    setAthletes((prev) =>
      prev.map((a) => (a.id === athleteId ? { ...a, metrics: newMetrics } : a))
    );
  }

  async function fetchHeadshots() {
    const missing = athletes.filter((a) => a.name && !a.metrics?.headshot_url);
    if (missing.length === 0) return;

    setHeadshotFetching(true);
    setHeadshotProgress({ done: 0, total: missing.length, found: 0 });
    let found = 0;

    for (let i = 0; i < missing.length; i++) {
      const a = missing[i];
      try {
        const params = new URLSearchParams({ name: a.name });
        if (a.school) params.set("school", a.school);
        if (a.sport) params.set("sport", a.sport);
        if (a.gender) params.set("gender", a.gender);

        const res = await fetch(`/api/athlete-headshot?${params}`);
        const { url } = await res.json();

        if (url) {
          found++;
          const newMetrics = { ...(a.metrics || {}), headshot_url: url };
          await supabase.from("athletes").update({ metrics: newMetrics }).eq("id", a.id);
          setAthletes((prev) =>
            prev.map((x) => (x.id === a.id ? { ...x, metrics: newMetrics } : x))
          );
        }
      } catch (e) {
        // Skip failed fetches silently
      }

      setHeadshotProgress({ done: i + 1, total: missing.length, found });

      // Rate-limit delay between requests
      if (i < missing.length - 1) {
        await new Promise((r) => setTimeout(r, 300));
      }
    }

    setHeadshotFetching(false);
  }

  async function addAthlete() {
    setSaving(true);
    const { data } = await supabase
      .from("athletes")
      .insert({
        campaign_id: campaignId,
        name: "",
        school: "",
        sport: "",
        post_type: "IG Feed",
        sort_order: athletes.length,
        metrics: {},
      })
      .select()
      .single();
    if (data) setAthletes((prev) => [...prev, data]);
    setSaving(false);
  }

  async function removeAthlete(athleteId: string) {
    await supabase.from("athletes").delete().eq("id", athleteId);
    setAthletes((prev) => prev.filter((a) => a.id !== athleteId));
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-black uppercase tracking-wider">Top 50 Roster</h3>
        <span className="text-xs text-gray-500">{athletes.length} athletes</span>
      </div>

      {/* Header row */}
      <div className="grid grid-cols-[40px_48px_1.5fr_32px_1fr_0.8fr_1.2fr_1fr_80px_40px] gap-2 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-500 border-b border-gray-800">
        <div>#</div>
        <div>Photo</div>
        <div>Name</div>
        <div>IG</div>
        <div>School</div>
        <div>Sport</div>
        <div>Notes</div>
        <div>Tag</div>
        <div>Post</div>
        <div></div>
      </div>

      {/* CSV Import Drop Zone */}
      <div
        onDragEnter={(e) => { e.preventDefault(); csvDragCounter.current++; setCsvDragging(true); }}
        onDragLeave={(e) => { e.preventDefault(); csvDragCounter.current--; if (csvDragCounter.current === 0) setCsvDragging(false); }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          csvDragCounter.current = 0;
          setCsvDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file && (file.name.endsWith(".csv") || file.type === "text/csv")) handleCsvImport(file);
        }}
        onClick={() => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = ".csv,text/csv";
          input.onchange = (ev) => {
            const f = (ev.target as HTMLInputElement).files?.[0];
            if (f) handleCsvImport(f);
          };
          input.click();
        }}
        className={`border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-all my-2 ${
          csvDragging
            ? "border-[#D73F09] bg-[#D73F09]/5"
            : "border-gray-700 hover:border-gray-500 bg-[#111]"
        }`}
      >
        {csvImporting ? (
          <div className="flex items-center justify-center gap-3 py-1">
            <svg className="animate-spin h-4 w-4 text-[#D73F09]" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
            <span className="text-sm font-bold text-gray-300">Importing CSV...</span>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-3 py-1">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={csvDragging ? "#D73F09" : "#666"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <span className="text-sm font-bold text-gray-500">Drop a CSV or click to import roster</span>
            <span className="text-[10px] text-gray-600 hidden sm:inline">(Rank, Name, School, Sport, IG Handle, IG Followers, Notes, Campaign Tag, Post URL, Featured)</span>
          </div>
        )}
      </div>

      {athletes.map((a, idx) => {
        const headshotUrl = a.metrics?.headshot_url;
        const postUrl = a.metrics?.ig_feed?.post_url || a.metrics?.ig_reel?.post_url || a.post_url;

        return (
          <div
            key={a.id}
            className="grid grid-cols-[40px_48px_1.5fr_32px_1fr_0.8fr_1.2fr_1fr_80px_40px] gap-2 px-3 py-2 items-center bg-[#111] border border-gray-800/50 rounded-lg hover:border-gray-700 transition-colors"
          >
            {/* Rank */}
            <div className="text-sm font-black text-gray-500 text-center">{idx + 1}</div>

            {/* Headshot */}
            <div
              className="w-10 h-10 rounded-lg overflow-hidden bg-[#1a1a1a] border border-gray-700 cursor-pointer hover:border-[#D73F09] transition-colors flex-shrink-0"
              onClick={() => {
                const input = document.createElement("input");
                input.type = "file";
                input.accept = "image/*,.heic,.heif";
                input.onchange = (e) => {
                  const f = (e.target as HTMLInputElement).files?.[0];
                  if (f) handleHeadshotUpload(a.id, f);
                };
                input.click();
              }}
            >
              {headshotUrl ? (
                <img src={headshotUrl} className="w-full h-full object-cover" alt="" />
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#555" strokeWidth="1.5"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                </div>
              )}
            </div>

            {/* Name */}
            <input
              value={a.name}
              onChange={(e) => updateAthleteField(a.id, "name", e.target.value)}
              className="bg-transparent text-sm font-bold text-white outline-none truncate placeholder-gray-600 min-w-0"
              placeholder="Athlete name"
            />

            {/* IG profile link */}
            <div className="flex items-center justify-center">
              {a.ig_handle ? (
                <a
                  href={`https://instagram.com/${a.ig_handle.replace("@", "")}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#D73F09] hover:text-[#ff5722] transition-colors"
                  title={`@${a.ig_handle.replace("@", "")}`}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z" />
                  </svg>
                </a>
              ) : (
                <span className="text-gray-700">—</span>
              )}
            </div>

            {/* School */}
            <input
              value={a.school}
              onChange={(e) => updateAthleteField(a.id, "school", e.target.value)}
              className="bg-transparent text-sm text-gray-300 outline-none truncate placeholder-gray-600"
              placeholder="School"
            />

            {/* Sport */}
            <input
              value={a.sport}
              onChange={(e) => updateAthleteField(a.id, "sport", e.target.value)}
              className="bg-transparent text-sm text-gray-300 outline-none truncate placeholder-gray-600"
              placeholder="Sport"
            />

            {/* Notes */}
            <input
              value={a.notes || ""}
              onChange={(e) => updateAthleteField(a.id, "notes", e.target.value)}
              className="bg-transparent text-sm text-gray-400 outline-none truncate placeholder-gray-600"
              placeholder="Notes..."
            />

            {/* Campaign Tag */}
            <input
              value={a.metrics?.campaign_tag || ""}
              onChange={(e) => updateAthleteField(a.id, "campaign_tag", e.target.value)}
              className="bg-transparent text-sm text-[#D73F09] outline-none truncate placeholder-gray-600"
              placeholder="e.g. CVS Top 50"
            />

            {/* View Post */}
            <div className="text-center">
              {postUrl ? (
                <a href={postUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-[#D73F09] hover:underline font-bold">
                  View →
                </a>
              ) : (
                <span className="text-xs text-gray-700">—</span>
              )}
            </div>

            {/* Remove */}
            <button
              onClick={() => removeAthlete(a.id)}
              className="w-6 h-6 rounded flex items-center justify-center text-gray-600 hover:text-status-bad-ink hover:bg-status-bad/10 transition-colors"
              title="Remove athlete"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        );
      })}

      {/* Add athlete + Fetch headshots */}
      <div className="flex gap-2 mt-2">
        <button
          onClick={addAthlete}
          disabled={saving}
          className="flex-1 py-3 border-2 border-dashed border-gray-700 rounded-lg text-sm font-bold text-gray-500 hover:text-white hover:border-gray-500 transition-colors disabled:opacity-50"
        >
          + Add Athlete
        </button>
        <button
          onClick={fetchHeadshots}
          disabled={headshotFetching || athletes.length === 0}
          className="px-5 py-3 border border-gray-700 rounded-lg text-sm font-bold text-gray-400 hover:text-white hover:border-gray-500 transition-colors disabled:opacity-50 flex items-center gap-2"
        >
          {headshotFetching ? (
            <>
              <svg className="animate-spin h-4 w-4 text-[#D73F09]" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
              <span>Fetching headshots... {headshotProgress?.done}/{headshotProgress?.total}</span>
            </>
          ) : headshotProgress && !headshotFetching ? (
            <span>Found {headshotProgress.found} of {headshotProgress.total} headshots</span>
          ) : (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
              Fetch Headshots
            </>
          )}
        </button>
      </div>
    </div>
  );
}

// One row in the Step 3 (Select Posts) athletes list. Lifted into its own
// component because @dnd-kit's `useSortable` is a hook, and hooks have to
// be called at the top level of a component — they can't live inside a
// .map() callback. Each row registers itself with its parent's
// SortableContext via the athlete's id.
function SortableAthleteRow({
  athlete: a,
  isSelected,
  showFeaturedStar,
  isFeatured,
  onToggleSelected,
  onToggleFeatured,
}: {
  athlete: any;
  isSelected: boolean;
  showFeaturedStar: boolean;
  isFeatured: boolean;
  onToggleSelected: () => void;
  onToggleFeatured: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: a.id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    // While being dragged, lift the row above its neighbors and dim it
    // slightly so the user can see the drop target underneath.
    opacity: isDragging ? 0.6 : 1,
    zIndex: isDragging ? 50 : "auto",
    position: "relative",
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex items-center gap-4 p-3 rounded-lg border ${
        isSelected
          ? "bg-[#D73F09]/5 border-[#D73F09]/30"
          : "bg-[#111] border-gray-800"
      }`}
    >
      {/* Drag handle (six-dot grip) — only this element starts a drag,
          so clicks on the rest of the row still toggle the checkbox. */}
      <div
        {...attributes}
        {...listeners}
        className="text-gray-600 hover:text-gray-300 cursor-grab active:cursor-grabbing flex-shrink-0 px-1 -mx-1"
        title="Drag to reorder"
        aria-label={`Drag to reorder ${a.name}`}
        onClick={(e) => e.stopPropagation()}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="8" cy="5" r="2" />
          <circle cx="16" cy="5" r="2" />
          <circle cx="8" cy="12" r="2" />
          <circle cx="16" cy="12" r="2" />
          <circle cx="8" cy="19" r="2" />
          <circle cx="16" cy="19" r="2" />
        </svg>
      </div>

      {/* Featured star (Top 50 only) */}
      {showFeaturedStar && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleFeatured();
          }}
          className="flex-shrink-0"
          title={isFeatured ? "Remove from featured" : "Add to featured"}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill={isFeatured ? "#D73F09" : "none"}
            stroke={isFeatured ? "#D73F09" : "#555"}
            strokeWidth="2"
          >
            <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
          </svg>
        </button>
      )}

      <div
        onClick={onToggleSelected}
        className="flex items-center gap-4 flex-1 cursor-pointer"
      >
        <div
          className={`w-5 h-5 rounded border-2 flex items-center justify-center ${
            isSelected ? "bg-[#D73F09] border-[#D73F09]" : "border-gray-600"
          }`}
        >
          {isSelected && (
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#fff"
              strokeWidth="3"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          )}
        </div>
        <SchoolBadge school={a.school} size={32} />
        <div className="flex-1">
          <div className="text-sm font-black uppercase">{a.name}</div>
          <div className="text-xs text-gray-500">
            {a.school} · {a.sport}
          </div>
        </div>
        {a.ig_followers ? (
          <span className="text-xs text-gray-500 font-bold">
            {a.ig_followers.toLocaleString()}
          </span>
        ) : null}
        <span className="text-xs text-gray-600 font-bold uppercase">
          {a.post_type}
        </span>
      </div>
    </div>
  );
}

// A collab container (a detected team Drive folder) plus the athletes it
// covers. Used to link a detected collab group to its source Drive folder —
// both UF Softball groups (feed + reel) resolve to the one UF container.
type CollabContainerInfo = {
  containerId: string;
  driveFolderId: string | null;
  teamName: string;
  athleteIds: string[];
};

// Where a Drive-picker collab import should land: the synthetic collab group
// id (drive_file_id = "collab:<groupId>") plus the feed/reel slot.
type PickerSlotDest = {
  groupId: string;
  driveFolderId: string | null;
  slot: "feed" | "reel";
};

// One readiness issue: something that must be true before this recap can go to a
// client, and the step where it gets fixed. Everything the editor shows about
// readiness — the header pill, the tab badges, the progress rail, the Publish
// label and its tooltip — is derived from a single list of these, so the counts
// can never disagree with each other. See the `issues` memo.
export type ReadinessIssue = {
  step: number;
  title: string;
  detail: string;
  // Element to scroll to when someone acts on this issue. Absent for issues
  // whose step has no single offending element to point at.
  anchorId?: string;
};

// Videos that would render black in the recap and need a poster/frame. A video
// blocks the preview gate ONLY when its card has no image — a photo cover means
// the video isn't the cover, and ensureVideoPosters() gives it the cover photo
// as a poster instead of force-marching the user into the frame scrubber.
function computeBlockingCards(
  mediaMap: Record<string, Media[]>,
  selectedIds: string[],
  roster: Athlete[],
  collabCards: { group: CollabGroup; teamName: string; items: Media[] }[],
): BlockingCard[] {
  const out: BlockingCard[] = [];
  const blankThumb = (t?: string | null) => !t || !String(t).trim();
  const isBlockingVideo = (m: Media) => m.type === "video" && blankThumb(m.thumbnail_url) && !!m.file_url;
  const hasImage = (items: Media[]) => items.some((m) => m.type === "image");
  const extOf = (u?: string | null) => {
    const mm = (u || "").split("?")[0].match(/\.([a-z0-9]+)$/i);
    return mm ? mm[1].toLowerCase() : undefined;
  };
  for (const aId of selectedIds) {
    const items = mediaMap[aId] || [];
    if (hasImage(items)) continue; // photo cover exists → the video is not the cover
    const ath = roster.find((a) => a.id === aId);
    for (const m of items) {
      if (!isBlockingVideo(m)) continue;
      out.push({ key: `m-${m.id}`, mediaId: m.id, bucketKey: aId, kind: "solo", fileUrl: m.file_url!, label: ath?.name || "Athlete", cardType: "Cover photo", ext: extOf(m.file_url) });
    }
  }
  const sel = new Set(selectedIds);
  for (const cd of collabCards) {
    if (!cd.group.athleteIds.some((gid) => sel.has(gid))) continue;
    if (hasImage(cd.items)) continue;
    const label = cd.teamName || cd.group.athleteNames.slice(0, 2).join(" + ");
    for (const m of cd.items) {
      if (!isBlockingVideo(m)) continue;
      out.push({ key: `m-${m.id}`, mediaId: m.id, bucketKey: cd.group.id, kind: "collab", fileUrl: m.file_url!, label, cardType: "Collab post", ext: extOf(m.file_url) });
    }
  }
  return out;
}

// ------------------------------------------------------------
// Where this campaign's content actually lives.
//
// content_host is NOT NULL with a check constraint, so it is always 'drive' or
// 'frameio'. The label names the system rather than saying "Content", because
// which system a campaign lives in is the thing being communicated — a generic
// label just makes someone click to find out.
//
// Missing is the common case, not the exception: most Drive campaigns have no
// folder id yet. Those render as a muted, non-clickable state rather than being
// hidden, so the gap is visible instead of silently absent.
// ------------------------------------------------------------
function driveFolderUrl(folderId: string) {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

function ContentHostLink({ campaign }: { campaign: Campaign }) {
  const isFrame = campaign.content_host === "frameio";
  const driveUrl = campaign.drive_folder_id ? driveFolderUrl(campaign.drive_folder_id) : null;

  // frameio_url is already a complete URL — never build one.
  const primaryUrl = isFrame ? campaign.frameio_url || null : driveUrl;
  const primaryName = isFrame ? "Frame.io" : "Drive";
  const missingLabel = isFrame ? "No Frame.io project linked" : "No Drive folder linked";

  // A Frame campaign legitimately also has a Drive folder — raw footage in
  // Frame, contracts and deliverables in Drive. Showing the secondary costs one
  // muted link; omitting it means opening Frame, not finding the contract, and
  // going hunting anyway.
  const secondaryUrl = isFrame ? driveUrl : null;

  return (
    <div className="flex items-center gap-2">
      {primaryUrl ? (
        <a
          href={primaryUrl}
          target="_blank"
          rel="noreferrer"
          className="text-[#D73F09] text-sm font-bold hover:underline whitespace-nowrap"
        >
          Open in {primaryName} →
        </a>
      ) : (
        <span
          title="Set on the campaign record — provisioning is a separate job"
          className="text-sm font-bold text-gray-600 whitespace-nowrap cursor-default"
        >
          {missingLabel}
        </span>
      )}
      {secondaryUrl && (
        <a
          href={secondaryUrl}
          target="_blank"
          rel="noreferrer"
          title="This campaign also has a Drive folder"
          className="text-xs font-bold text-gray-500 hover:text-gray-300 whitespace-nowrap"
        >
          + Drive
        </a>
      )}
    </div>
  );
}

export default function CampaignEditor() {
  const params = useParams();
  const id = params.id as string;
  const supabase = createBrowserSupabase();

  // Sensors for the Step 3 athletes drag-and-drop. PointerSensor handles
  // mouse + touch; the 5px activation distance means a quick click on the
  // drag handle won't accidentally trigger a drag. KeyboardSensor lets users
  // reorder via keyboard (Tab to handle, Space to lift, arrow keys to move).
  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [athletes, setAthletes] = useState<Athlete[]>([]);
  const [media, setMedia] = useState<Record<string, Media[]>>({});
  const [collabContainers, setCollabContainers] = useState<CollabContainerInfo[]>([]);
  const [importedDriveIds, setImportedDriveIds] = useState<string[]>([]);
  // Content Upload section controls (Phase 3). Ranked-by drives Top Performers;
  // gallery view toggles Content Gallery grid/list. List view is wired in a later sub-step.
  const [topPerfRank, setTopPerfRank] = useState<"engagement" | "impressions">("engagement");
  const [galleryView, setGalleryView] = useState<"grid" | "list">("grid");
  const [collabSlotDest, setCollabSlotDest] = useState<PickerSlotDest | null>(null);
  const [driveImportOpen, setDriveImportOpen] = useState(false);
  const [tier3PickerAthlete, setTier3PickerAthlete] = useState<Athlete | null>(null);
  const [driveFolderAthlete, setDriveFolderAthlete] = useState<Athlete | null>(null);
  // When the Drive picker is opened via a Top Performer "Pick cover" button, the
  // first imported image is promoted to that athlete's cover on import (see
  // AthleteDriveFolderPicker onImported below). Normal opens leave this false.
  const [driveCoverIntent, setDriveCoverIntent] = useState(false);
  // Athlete pre-selected for the bulk DrivePicker (Pick cover / Select content),
  // with cover intent. The picker falls back to the paste-a-link picker when the
  // athlete has no matched folder (onNoFolderMatch → handleNoFolderMatch).
  const [drivePreselect, setDrivePreselect] = useState<{ athleteId: string; cover: boolean } | null>(null);
  const [eventPickerOpen, setEventPickerOpen] = useState(false);
  const [eventMedia, setEventMedia] = useState<Media[]>([]);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [showPreview, setShowPreview] = useState(false);
  const [showThumbGate, setShowThumbGate] = useState(false);
  const [pendingVideo, setPendingVideo] = useState<{ athleteId: string; file: File; isCollab?: boolean } | null>(null);
  // A video-only cover awaiting a scrubbed frame (Phase 4). Reuses ThumbnailModal
  // by URL; the chosen frame updates thumbnail_url, feeding cover + preview gate.
  const [frameTarget, setFrameTarget] = useState<{ bucketKey: string; kind: "solo" | "collab"; media: Media } | null>(null);

  // `selected` gates the in-editor preview, the cover-photo strip and the
  // thumbnail gate. It is editor-only state: it is never persisted, and the
  // public recap renders every athlete row for the campaign, so the only
  // correct default is every athlete. loadData and importFromTracker already
  // select everything they load; this keeps the paths that mutate `athletes`
  // in place in step with them (Top 50 CSV import, + Add athlete, row delete),
  // which is otherwise how a freshly imported athlete goes missing from the
  // preview until the next reload. New ids default to selected, removed ids are
  // pruned, and an athlete deselected on Select Posts is never resurrected:
  // only ids not seen before are added, tracked here rather than diffed against
  // `selected` itself.
  const seenAthleteIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    const ids = athletes.map((a) => a.id);
    const present = new Set(ids);
    const fresh = ids.filter((aid) => !seenAthleteIds.current.has(aid));
    seenAthleteIds.current = present;
    setSelected((prev) => {
      const kept = prev.filter((pid) => present.has(pid));
      const keptSet = new Set(kept);
      const added = fresh.filter((aid) => !keptSet.has(aid));
      if (!added.length && kept.length === prev.length) return prev;
      return [...kept, ...added];
    });
  }, [athletes]);

  const collabGroups = useMemo<CollabGroup[]>(
    () => detectCollabGroups(athletes, (a) => a.id).collabGroups,
    [athletes],
  );

  // Match each detected collab group to the collab_container (team Drive
  // folder) covering the same athlete set, so each card knows its Drive source.
  const containerBySet = useMemo(() => {
    const m = new Map<string, CollabContainerInfo>();
    for (const c of collabContainers) m.set(collabSetKey(c.athleteIds), c);
    return m;
  }, [collabContainers]);

  // Container-derived collab groups for pre-URL teams: a card for each
  // (container, slot) that has imported media but no shared post URL yet. Once a
  // URL appears, deriveContainerCollab stops emitting the card (the load-time
  // remap folds its media onto the URL card instead). See collab-reconcile.ts.
  const containerOnlyGroups = useMemo<CollabGroup[]>(
    () =>
      deriveContainerCollab(
        collabGroups,
        collabContainers.map((c) => ({ containerId: c.containerId, athleteIds: c.athleteIds })),
        (key) => (media[key] || []).length,
        (aid) => athletes.find((a) => a.id === aid)?.name,
      ).containerGroups,
    [collabGroups, collabContainers, media, athletes],
  );

  // One card per collab group (URL-derived + container-derived), paired with its
  // container (null = unlinked). `items` is the media under the card's key — the
  // load-time remap already folded any container-keyed media onto a URL card.
  const collabCardData = useMemo(
    () => {
      // One card per athlete-set (platforms as tags), not one per platform group.
      const { merged, membersByCanonical } = consolidateCollabGroups([...collabGroups, ...containerOnlyGroups]);
      return merged.map((group) => {
        const container = containerBySet.get(collabSetKey(group.athleteIds)) ?? null;
        const a0 = athletes.find((a) => a.id === group.athleteIds[0]);
        const derived = a0 ? `${a0.school || ""} ${a0.sport || ""}`.trim() : "";
        const teamName = container?.teamName || derived || group.athleteNames.slice(0, 2).join(" + ");
        // Union media across every platform group folded into this card.
        const memberIds = membersByCanonical[group.id] || [group.id];
        const items = memberIds.flatMap((mid) => media[mid] || []);
        return { group, container, teamName, items };
      });
    },
    [collabGroups, containerOnlyGroups, containerBySet, athletes, media],
  );

  // Videos on SELECTED / visible cards that still lack a thumbnail. The Preview
  // gate blocks on exactly these — unselected athletes and event media are ignored.
  // Solo = selected athletes' media[athleteId]; collab = media[groupId] for any
  // collab card whose members include a selected athlete (i.e. the card renders).
  const blockingVideoCards = useMemo<BlockingCard[]>(
    () => computeBlockingCards(media, selected, athletes, collabCardData),
    [selected, media, athletes, collabCardData],
  );

  // containerId -> { feed?, reel? } group ids, so a (team folder, slot) import
  // from the Drive picker resolves to the right synthetic collab group id.
  const collabGroupByContainerSlot = useMemo(() => {
    const m: Record<string, { feed?: string; reel?: string }> = {};
    for (const c of collabContainers) {
      m[c.containerId] = {};
      for (const slot of ["feed", "reel"] as const) {
        const platform = slot === "feed" ? "ig_feed" : "ig_reel";
        const urlGroup = collabGroups.find(
          (g) => collabSetKey(g.athleteIds) === collabSetKey(c.athleteIds) && g.platform === platform,
        );
        // URL id when a shared post URL exists (unchanged for existing teams),
        // else the container id so pre-URL imports still land somewhere.
        m[c.containerId][slot] = urlGroup ? urlGroup.id : containerGroupId(c.containerId, slot);
      }
    }
    return m;
  }, [collabContainers, collabGroups]);

  // Cover Photos filter — mirrors the recap: an athlete who appears in a collab
  // group renders only inside the team collab card UNLESS they also made a solo
  // post (a post_url that isn't one of the collab URLs), in which case they keep
  // their own cover slot. e.g. UF's Taylor/Ava/Caroline are collab-only (hidden);
  // USF's players each have a solo feed post alongside the shared reel (kept).
  const collabAthleteIds = useMemo(() => {
    const s = new Set<string>();
    for (const g of collabGroups) for (const aid of g.athleteIds) s.add(aid);
    return s;
  }, [collabGroups]);
  const collabUrlKeys = useMemo(() => {
    const s = new Set<string>();
    for (const g of collabGroups) for (const k of g.rawUrlKeys) s.add(k);
    return s;
  }, [collabGroups]);
  const hasSoloPost = useCallback(
    (a: Athlete) => {
      const m = a.metrics || {};
      const solo = (platform: string, url?: string | null) =>
        !!url && !collabUrlKeys.has(`${platform}|${url.trim()}`);
      return (
        solo("ig_feed", m.ig_feed?.post_url) ||
        solo("ig_reel", m.ig_reel?.post_url) ||
        solo("tiktok", m.tiktok?.post_url)
      );
    },
    [collabUrlKeys],
  );

  // Pooled/solo per-platform tags for a collab card. A merged card can be pooled
  // on more than one platform (a team that shared both a feed and a reel), so
  // every shared-post platform in the card's sources is a "pooled" tag; a
  // platform where a team athlete posted individually (a post_url not shared as
  // a collab) is a "solo" tag. Order feed → reel → tiktok.
  const collabPlatformTags = (group: CollabGroup): { label: string; kind: "pooled" | "solo" }[] => {
    const short: Record<string, string> = { ig_feed: "Feed", ig_reel: "Reel", tiktok: "TikTok" };
    const order = ["ig_feed", "ig_reel", "tiktok"];
    const pooled = new Set<string>(group.sources.map((s) => s.platform));
    if (pooled.size === 0) pooled.add(group.platform); // container-derived (no sources yet)
    const tags: { label: string; kind: "pooled" | "solo" }[] = [];
    for (const p of order) {
      if (pooled.has(p)) tags.push({ label: `${short[p]} · pooled`, kind: "pooled" });
    }
    const soloSet = new Set<string>();
    const check = (plat: string, url?: string | null) => {
      if (url && !collabUrlKeys.has(`${plat}|${url.trim()}`)) soloSet.add(plat);
    };
    for (const aid of group.athleteIds) {
      const m = athletes.find((a) => a.id === aid)?.metrics;
      if (!m) continue;
      check("ig_feed", m.ig_feed?.post_url); check("ig_feed", m.ig_feed_2?.post_url);
      check("ig_reel", m.ig_reel?.post_url); check("ig_reel", m.ig_reel_2?.post_url);
      check("tiktok", m.tiktok?.post_url); check("tiktok", m.tiktok_2?.post_url);
    }
    for (const p of order) {
      if (!pooled.has(p) && soloSet.has(p)) tags.push({ label: `${short[p]} · solo`, kind: "solo" });
    }
    return tags;
  };

  const [publishing, setPublishing] = useState(false);
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Campaign Info state
  const [description, setDescription] = useState("");
  const [quarter, setQuarter] = useState("");
  const [campaignType, setCampaignType] = useState("");
  const [platform, setPlatform] = useState("");
  const [contentType, setContentType] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [visibleSections, setVisibleSections] = useState<VisibleSections>({
    brief: true, key_takeaways: true, kpi_targets: true, metrics: true, platform_breakdown: true,
    top_performers: true, content_gallery: true, roster: true,
  });
  const [hiddenHeroes, setHiddenHeroes] = useState<HeroMetricOverrideKey[]>([]);
  const [hiddenPlatformCards, setHiddenPlatformCards] = useState<string[]>([]);
  const [savingInfo, setSavingInfo] = useState(false);

  // Explicit Save / Republish UI state (component-only, no DB columns).
  const [justSaved, setJustSaved] = useState(false);           // transient "Saved" on the Save button
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [republishing, setRepublishing] = useState(false);
  const [republishFlash, setRepublishFlash] = useState(false); // transient "Live page updated"

  // Brand logo state
  const [brandLogoUrl, setBrandLogoUrl] = useState("");
  const [brandKitLogos, setBrandKitLogos] = useState<{ url: string; label: string }[]>([]);
  const [brandLogoAutoSet, setBrandLogoAutoSet] = useState(false);

  // Key takeaways + KPI targets
  const [keyTakeaways, setKeyTakeaways] = useState("");
  const [kpiTargets, setKpiTargets] = useState<KpiTargets>({});

  // Live stats for Campaign Metrics preview
  const previewStats = useMemo(() => computeStats(athletes), [athletes]);
  const [budget, setBudget] = useState<number | "">("");
  const [totalImpressions, setTotalImpressions] = useState<number | "">("");

  // ── Readiness ─────────────────────────────────────────────────────────
  // Moved up from the render body so the preview screen can read them too.
  const selectedAthletes = useMemo(
    () => athletes.filter((a) => selected.includes(a.id)),
    [athletes, selected],
  );
  // Cover Photos shows individual athletes only — collab-only participants live
  // in their team collab card (see hasSoloPost above).
  const coverPhotoAthletes = useMemo(
    () => selectedAthletes.filter((a) => !collabAthleteIds.has(a.id) || hasSoloPost(a)),
    [selectedAthletes, collabAthleteIds, hasSoloPost],
  );

  // Top Performers for the Content Upload strip — ranked by engagement rate or
  // impressions (toggle), top 8, matching the recap's own ranking. An athlete
  // whose top post is a collab is folded into that collab entry. Declared here,
  // above the readiness check, because that check reads it — and memoised so
  // the issues useMemo has a stable dependency.
  const topPerformers = useMemo(
    () =>
      (topPerfRank === "engagement" ? getTopPerformers : getTopPerformersByImpressions)(
        selectedAthletes,
        collabGroups,
        8,
      ),
    [topPerfRank, selectedAthletes, collabGroups],
  );

  // THE single completeness check. Nothing else in this file may count what is
  // outstanding — read this list instead. computeBlockingCards is reused via
  // blockingVideoCards rather than reimplemented here.
  const issues = useMemo<ReadinessIssue[]>(() => {
    const out: ReadinessIssue[] = [];
    if (athletes.length === 0) {
      out.push({
        step: 1,
        title: "No athletes yet",
        detail: "Import a tracker or a CSV, or add rows by hand.",
        anchorId: "step-athletes",
      });
    }
    // Same link in the tracker = one collab post, so every copy should carry
    // the same views/impressions. A mismatch means a tracker row is wrong.
    for (const mm of collabViewMismatches(athletes, collabGroups)) {
      const what = mm.platform === "ig_feed" ? "impressions" : "views";
      out.push({
        step: 1,
        title: `${mm.athleteNames.join(" + ")} — collab ${what} don't match`,
        detail: `Same post, different numbers (${mm.values.map((v) => v.toLocaleString()).join(" vs ")}). Check the post and fix the tracker; the highest is counted once until then.`,
        anchorId: "step-athletes",
      });
    }
    if (!description.trim()) {
      out.push({
        step: 2,
        title: "No campaign description",
        detail: "The recap opens with it. Clients read this before anything else.",
        anchorId: "step-description",
      });
    }
    // Only Top Performers get a hero card on the public recap, so only they
    // need a cover. Everyone else renders fine without one.
    for (const e of topPerformers) {
      if ((media[e.id]?.length ?? 0) > 0) continue;
      const label = e.kind === "collab"
        ? (e.athleteNames?.slice(0, 2).join(" + ") || "Collab")
        : (e.name?.trim() || "Unnamed athlete");
      out.push({
        step: 4,
        title: `${label} — no cover photo selected`,
        detail: "Top performers show a hero card on the recap. Pick a cover.",
        anchorId: e.kind === "collab"
          ? `upload-collab-${e.id}`
          : `upload-athlete-${e.id}`,
      });
    }
    for (const c of blockingVideoCards) {
      out.push({
        step: 4,
        title: `${c.label} — video has no cover frame`,
        detail: `This ${c.cardType.toLowerCase()} would render black. Pick a frame or upload an image.`,
        anchorId: c.kind === "collab" ? `upload-collab-${c.bucketKey}` : `upload-athlete-${c.bucketKey}`,
      });
    }
    return out;
  }, [athletes, collabGroups, description, topPerformers, media, blockingVideoCards]);

  // Has anything been entered on this step yet? Distinguishes "nothing here
  // yet" (grey, Not started) from "started and still wrong" (dark orange).
  const stepStarted = useCallback(
    (n: number) => {
      if (n === 1) return athletes.length > 0;
      if (n === 2) {
        return !!(
          description.trim() ||
          keyTakeaways.trim() ||
          tags.length ||
          budget !== "" ||
          totalImpressions !== ""
        );
      }
      if (n === 3) return selected.length > 0;
      return Object.values(media).some((m) => (m?.length ?? 0) > 0);
    },
    [athletes, description, keyTakeaways, tags, budget, totalImpressions, selected, media],
  );

  // Keyed on "has anything been entered", NOT on "has no issues". A step with
  // zero issues mapping to it is not finished — an empty recap emits no cover
  // issues precisely because it has no athletes, and Content must still read
  // Not started rather than a green tick. Grey also wins over orange on the
  // step you happen to be standing on, so a brand-new recap reads as untouched
  // everywhere.
  const stepState = useCallback(
    (n: number): "untouched" | "current" | "incomplete" | "complete" => {
      if (!stepStarted(n)) return "untouched";
      if (step === n) return "current";
      return issues.some((i) => i.step === n) ? "incomplete" : "complete";
    },
    [stepStarted, step, issues],
  );

  // Tooltip text for anything blocked by outstanding issues. Capped so a recap
  // with forty missing covers does not render a forty-line tooltip.
  const issuesTooltip = useMemo(() => {
    if (issues.length === 0) return undefined;
    const shown = issues.slice(0, 6).map((i) => `• ${i.title}`);
    const rest = issues.length - shown.length;
    if (rest > 0) shown.push(`• and ${rest} more`);
    return ["Before this can go live:", ...shown].join("\n");
  }, [issues]);

  const thingsLeftLabel =
    issues.length === 1 ? "1 thing left before publish" : `${issues.length} things left before publish`;

  // Switch to the step that owns an issue, then scroll to the thing itself.
  // Two frames: the first lets React render the new step, the second lets the
  // browser lay it out, so getElementById finds a node with a real position.
  const goToIssue = useCallback((issue: ReadinessIssue) => {
    setStep(issue.step);
    const anchorId = issue.anchorId;
    if (!anchorId) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.getElementById(anchorId)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }),
    );
  }, []);

  // Editable campaign name / client name
  const [editingName, setEditingName] = useState(false);
  const [editingClient, setEditingClient] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [clientDraft, setClientDraft] = useState("");

  // "Sync Asana" — pulls campaign managers off the Asana board. The route syncs
  // the WHOLE board; the result line below is narrowed to this campaign, because
  // that is the only outcome the person standing on this page asked about.
  const [syncingAsana, setSyncingAsana] = useState(false);
  const [asanaResult, setAsanaResult] = useState<string | null>(null);

  // "Provision folders" — creates the Drive structure for campaigns that don't
  // have one yet. Sweeps every eligible campaign, same as Sync Asana; the
  // result line is narrowed to this one.
  const [provisioning, setProvisioning] = useState(false);
  const [provisionResult, setProvisionResult] = useState<string | null>(null);

  // Metrics spreadsheet save state
  const [savingMetrics, setSavingMetrics] = useState(false);

  // Tracker linking state
  const [trackers, setTrackers] = useState<Campaign[]>([]);
  const [linkedTrackerId, setLinkedTrackerId] = useState<string | null>(null);
  const [importingTracker, setImportingTracker] = useState(false);
  const [refreshingTracker, setRefreshingTracker] = useState(false);
  const [refreshTrackerError, setRefreshTrackerError] = useState<string | null>(null);

  // Bulk upload state
  const [bulkUploading, setBulkUploading] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; matched: number; unmatched: string[] }>({ done: 0, total: 0, matched: 0, unmatched: [] });
  const [bulkDragging, setBulkDragging] = useState(false);
  const bulkDragCounter = useRef(0);

  useEffect(() => { loadData(); }, [id]);

  // Event content for the preview: athlete-less, non-collab, link-less media.
  // Returns [] for non-event campaigns so non-event previews are unchanged.
  async function collectEventMedia(isEvent: boolean, allMedia: Media[]): Promise<Media[]> {
    if (!isEvent) return [];
    const athleteLess = allMedia.filter(
      (m) => !m.athlete_id && !m.drive_file_id?.startsWith("collab:") && !m.is_video_thumbnail
    );
    const ids = athleteLess.map((m) => m.id);
    if (!ids.length) return [];
    const { data: maLinks } = await supabase
      .from("media_athletes").select("media_id").in("media_id", ids);
    const linkedIds = new Set((maLinks || []).map((l: any) => l.media_id));
    return athleteLess.filter((m) => !linkedIds.has(m.id));
  }

  async function loadData() {
    const [{ data: camp }, { data: aths }, { data: med }, { data: trks }] = await Promise.all([
      supabase.from("campaign_recaps").select("*").eq("id", id).single(),
      supabase.from("athletes").select("*").eq("campaign_id", id).order("sort_order"),
      supabase.from("media").select("*").eq("campaign_id", id).order("sort_order"),
      supabase.from("campaign_recaps").select("*").eq("type", "tracker").order("created_at", { ascending: false }),
    ]);

    setTrackers(trks || []);

    setCampaign(camp);
    setAthletes(aths || []);
    setSelected((aths || []).map((a: Athlete) => a.id));

    // Populate campaign info from settings
    if (camp?.settings) {
      setDescription(camp.settings.description || "");
      setQuarter(camp.settings.quarter || "");
      setCampaignType(camp.settings.campaign_type || "");
      setPlatform(camp.settings.platform || "");
      setContentType(camp.settings.content_type || "");
      setTags(camp.settings.tags || []);
      setHiddenHeroes(camp.settings.hidden_heroes || []);
      setHiddenPlatformCards(camp.settings.hidden_platform_cards || []);
      setVisibleSections(camp.settings.visible_sections || {
        brief: true, key_takeaways: true, kpi_targets: true, metrics: true, platform_breakdown: true,
        top_performers: true, content_gallery: true, roster: true,
      });
      setBrandLogoUrl(camp.settings.brand_logo_url || "");
      setKeyTakeaways(camp.settings.key_takeaways || "");
      setKpiTargets(camp.settings.kpi_targets || {});
      setBudget(camp.settings.budget ?? "");
      setTotalImpressions(camp.settings.total_impressions ?? "");
    }

    // Team collab containers (detected team Drive folders). Loaded BEFORE grouping
    // media so pre-URL container media can be folded onto its URL card if one exists.
    const { data: containers, error: containersError } = await supabase
      .from("collab_containers")
      .select("id, team_name, school, sport, drive_folder_id, collab_container_athletes(included, athletes(id, name, sort_order))")
      .eq("campaign_id", id);
    if (containersError) console.error("[loadData] collab_containers:", containersError);
    const containerInfo: CollabContainerInfo[] = (containers || []).map((c: any) => ({
      containerId: c.id,
      driveFolderId: c.drive_folder_id ?? null,
      teamName: c.team_name,
      athleteIds: (c.collab_container_athletes || [])
        .filter((m: any) => m.included !== false && m.athletes)
        .map((m: any) => m.athletes.id),
    }));
    setCollabContainers(containerInfo);

    // Reconciliation remap: fold "collab:c-<containerId>-<slot>" media onto the
    // URL-derived group id once that team's shared post URL is in the tracker.
    const urlGroups = detectCollabGroups(aths || [], (a) => a.id).collabGroups;
    const { remap: collabKeyRemap } = deriveContainerCollab(
      urlGroups,
      containerInfo.map((c) => ({ containerId: c.containerId, athleteIds: c.athleteIds })),
      () => 1,
      () => undefined,
    );

    const grouped: Record<string, Media[]> = {};
    (med || []).forEach((m: Media) => {
      // Collab media: athlete_id = NULL, drive_file_id = "collab:<key>". The key is
      // a URL-derived group id ("ig_reel-abc") or a container id ("c-<uuid>-reel");
      // container keys fold onto the URL group id when one exists.
      if (m.drive_file_id?.startsWith("collab:")) {
        const rawKey = m.drive_file_id.slice("collab:".length);
        const groupId = collabKeyRemap[rawKey] ?? rawKey;
        if (!grouped[groupId]) grouped[groupId] = [];
        grouped[groupId].push(m);
        return;
      }
      if (!m.athlete_id) return;
      if (!grouped[m.athlete_id]) grouped[m.athlete_id] = [];
      grouped[m.athlete_id].push(m);
    });
    setMedia(grouped);
    setLoading(false);
    setEventMedia(await collectEventMedia(camp?.settings?.campaign_type === "event", med || []));

    // Drive file ids already imported for this campaign — greys them out in the
    // DrivePicker. Athlete/event drive imports store the real id in drive_file_id;
    // collab imports store it in source_id (drive_file_id holds the collab: marker).
    const driveIds = new Set<string>();
    (med || []).forEach((m: any) => {
      if (m.drive_file_id && !String(m.drive_file_id).startsWith("collab:")) driveIds.add(m.drive_file_id);
      if (m.source_id) driveIds.add(m.source_id);
    });
    setImportedDriveIds([...driveIds]);

    // Fetch brand kit logos if brand_id exists
    if (camp?.brand_id) {
      fetchBrandKitLogos(camp.brand_id, camp.settings?.brand_logo_url || "");
    }
  }

  async function fetchBrandKitLogos(brandId: string, currentLogoUrl: string) {
    const logos: { url: string; label: string }[] = [];

    // 1. Get brand table logos
    const { data: brand } = await supabase
      .from("brands")
      .select("logo_url, logo_light_url, logo_dark_url, logo_mark_url")
      .eq("id", brandId)
      .single();

    if (brand) {
      if (brand.logo_url) logos.push({ url: brand.logo_url, label: "Primary" });
      if (brand.logo_light_url) logos.push({ url: brand.logo_light_url, label: "Light" });
      if (brand.logo_dark_url) logos.push({ url: brand.logo_dark_url, label: "Dark" });
      if (brand.logo_mark_url) logos.push({ url: brand.logo_mark_url, label: "Mark" });
    }

    // 2. List storage files in brand-kits/{brand_id}/
    const { data: files } = await supabase.storage
      .from("campaign-media")
      .list(`brand-kits/${brandId}`, { limit: 20 });

    if (files) {
      for (const f of files) {
        if (f.name && /\.(png|jpg|jpeg|svg|webp)$/i.test(f.name)) {
          const { data: urlData } = supabase.storage
            .from("campaign-media")
            .getPublicUrl(`brand-kits/${brandId}/${f.name}`);
          if (urlData?.publicUrl) {
            const alreadyInList = logos.some((l) => l.url === urlData.publicUrl);
            if (!alreadyInList) {
              logos.push({ url: urlData.publicUrl, label: f.name.replace(/\.[^.]+$/, "") });
            }
          }
        }
      }
    }

    setBrandKitLogos(logos);

    // Auto-populate if no logo is set
    if (!currentLogoUrl && logos.length > 0) {
      setBrandLogoUrl(logos[0].url);
      setBrandLogoAutoSet(true);
    }
  }

  async function importFromTracker(trackerId: string) {
    setImportingTracker(true);
    setLinkedTrackerId(trackerId);

    // Fetch athletes from the tracker
    const { data: trackerAthletes } = await supabase
      .from("athletes")
      .select("*")
      .eq("campaign_id", trackerId)
      .order("sort_order");

    // Fetch existing athletes for this campaign (to merge, not wipe)
    const { data: existingAthletes } = await supabase
      .from("athletes")
      .select("*")
      .eq("campaign_id", id)
      .order("sort_order");

    if (trackerAthletes && trackerAthletes.length > 0) {
      // Build a name->athlete map of existing athletes to preserve media links
      const existingByName = new Map<string, Athlete>();
      for (const a of (existingAthletes || [])) {
        existingByName.set(a.name.toLowerCase().trim(), a);
      }

      const toUpdate: { id: string; data: Record<string, unknown> }[] = [];
      const toInsert: Record<string, unknown>[] = [];
      const matchedExistingIds = new Set<string>();

      for (let i = 0; i < trackerAthletes.length; i++) {
        const ta = trackerAthletes[i];
        const key = ta.name.toLowerCase().trim();
        const existing = existingByName.get(key);

        if (existing) {
          // Merge: update identity + metrics, preserve the athlete ID (and its media)
          matchedExistingIds.add(existing.id);
          toUpdate.push({
            id: existing.id,
            data: {
              ig_handle: ta.ig_handle || existing.ig_handle || "",
              ig_followers: ta.ig_followers || existing.ig_followers || 0,
              school: ta.school || existing.school || "",
              sport: ta.sport || existing.sport || "",
              gender: ta.gender || existing.gender || "",
              notes: ta.notes || existing.notes || "",
              post_type: ta.post_type || existing.post_type || "IG Feed",
              post_url: ta.post_url || existing.post_url,
              metrics: ta.metrics || existing.metrics || {},
              sort_order: i,
            },
          });
        } else {
          // New athlete from tracker — insert fresh
          toInsert.push({
            campaign_id: id,
            name: ta.name,
            ig_handle: ta.ig_handle || "",
            ig_followers: ta.ig_followers || 0,
            school: ta.school || "",
            sport: ta.sport || "",
            gender: ta.gender || "",
            notes: ta.notes || "",
            post_type: ta.post_type || "IG Feed",
            post_url: ta.post_url,
            metrics: ta.metrics || {},
            sort_order: i,
          });
        }
      }

      // Only delete athletes that are NOT in the tracker (removed athletes)
      const toDeleteIds = (existingAthletes || [])
        .filter((a) => !matchedExistingIds.has(a.id))
        .map((a) => a.id);

      if (toDeleteIds.length > 0) {
        await supabase.from("media").delete().in("athlete_id", toDeleteIds);
        await supabase.from("athletes").delete().in("id", toDeleteIds);
      }

      // Update existing athletes
      for (const u of toUpdate) {
        await supabase.from("athletes").update(u.data).eq("id", u.id);
      }

      // Insert new athletes
      if (toInsert.length > 0) {
        await supabase.from("athletes").insert(toInsert);
      }

      // Reload all data
      const { data: aths } = await supabase
        .from("athletes")
        .select("*")
        .eq("campaign_id", id)
        .order("sort_order");
      setAthletes(aths || []);
      setSelected((aths || []).map((a: Athlete) => a.id));

      // Reload media (preserved for existing athletes)
      const { data: allMedia } = await supabase
        .from("media")
        .select("*")
        .eq("campaign_id", id)
        .order("sort_order");
      const grouped: Record<string, Media[]> = {};
      for (const m of (allMedia || [])) {
        if (m.drive_file_id?.startsWith("collab:")) {
          const groupId = m.drive_file_id.slice("collab:".length);
          if (!grouped[groupId]) grouped[groupId] = [];
          grouped[groupId].push(m);
          continue;
        }
        if (!m.athlete_id) continue;
        if (!grouped[m.athlete_id]) grouped[m.athlete_id] = [];
        grouped[m.athlete_id].push(m);
      }
      setMedia(grouped);
      setEventMedia(await collectEventMedia(campaign?.settings?.campaign_type === "event", allMedia || []));
    }

    setImportingTracker(false);
  }

  // Keep a ref to the latest campaign so deferred/debounced writes always build
  // from CURRENT settings, never a stale closure snapshot. This is what stops the
  // autosave from clobbering hidden-column / hidden-hero toggles that other code
  // paths write directly (see the two hidden_columns writes below).
  const campaignRef = useRef<typeof campaign>(campaign);
  useEffect(() => { campaignRef.current = campaign; }, [campaign]);

  // Single builder for the settings jsonb we persist. Every settings write
  // spreads `base` (the current DB settings) then overlays editor state, so no
  // write drops a key another path just set. Replaces the literal that used to be
  // duplicated in five places.
  function buildSettingsPayload(base: any) {
    return {
      ...base,
      description, quarter, campaign_type: campaignType,
      platform, content_type: contentType, tags,
      visible_sections: visibleSections,
      hidden_heroes: hiddenHeroes,
      hidden_platform_cards: hiddenPlatformCards,
      brand_logo_url: brandLogoUrl,
      key_takeaways: keyTakeaways,
      kpi_targets: kpiTargets,
      budget: budget === "" ? undefined : budget,
      total_impressions: totalImpressions === "" ? undefined : totalImpressions,
    };
  }

  // The latest payload builder. buildSettingsPayload closes over editor state,
  // so any deferred callback that captures it — the baseline seed below, the
  // debounced save — would otherwise build from the render that scheduled it,
  // before loadData's setters had landed.
  const buildPayloadRef = useRef(buildSettingsPayload);
  useEffect(() => { buildPayloadRef.current = buildSettingsPayload; });

  async function saveCampaignName(field: "name" | "client_name", value: string) {
    if (!campaign || !value.trim()) return;
    const { data } = await supabase
      .from("campaign_recaps")
      .update({ [field]: value.trim() })
      .eq("id", campaign.id)
      .select()
      .single();
    if (data) setCampaign(data);
  }

  // Run the Asana → Hub manager sync, then re-read THIS campaign to report what
  // it actually got. The response's own counts describe the whole board, so the
  // refetched row — not the response — is what the result line is keyed on: it
  // is the only thing that answers "did this campaign get a manager?".
  async function syncAsanaManagers() {
    if (!campaign || syncingAsana) return;
    setSyncingAsana(true);
    setAsanaResult(null);
    try {
      const res = await fetch("/api/sync/asana-managers", { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || `Sync responded ${res.status}`);
      }

      const { data } = await supabase
        .from("campaign_recaps")
        .select("*")
        .eq("id", campaign.id)
        .single();
      if (data) setCampaign(data);

      const manager = (data?.manager_name || data?.manager_email || "").trim();
      setAsanaResult(
        manager ? `Synced · Manager: ${manager}` : "Synced · No Asana task linked to this campaign yet",
      );
    } catch (e) {
      // The real reason belongs in the console; the person just needs to know to
      // try again, not to read an Asana API status code.
      console.error("[dashboard] Asana manager sync failed:", e);
      setAsanaResult("Sync failed — try again");
    } finally {
      setSyncingAsana(false);
    }
  }

  // Run the Drive folder sweep, then re-read THIS campaign to report what it
  // got. As with Sync Asana, the refetched row is what the result line is keyed
  // on — the response describes the whole sweep, not this campaign.
  async function provisionDriveFolders() {
    if (!campaign || provisioning) return;
    setProvisioning(true);
    setProvisionResult(null);
    try {
      const res = await fetch("/api/sync/drive-folders", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `Provision responded ${res.status}`);

      const { data } = await supabase
        .from("campaign_recaps")
        .select("*")
        .eq("id", campaign.id)
        .single();
      if (data) setCampaign(data);

      if (data?.drive_folder_id) {
        setProvisionResult("Folders ready");
      } else {
        // Say WHY nothing happened for this campaign — a bare "done" next to an
        // unchanged campaign reads as a silent failure.
        const mine = (body?.details?.skipped ?? []).find(
          (s: { campaignId: string }) => s.campaignId === campaign.id,
        );
        const because: Record<string, string> = {
          no_brand_id: "this campaign has no brand linked yet",
          no_brand_root: "this brand has no Drive folder set",
          ambiguous_year_folder: "two year folders match — needs a human",
          empty_campaign_name: "the campaign name is empty",
          error: "it errored — see the console",
        };
        setProvisionResult(
          mine
            ? `Not provisioned · ${because[mine.reason] ?? mine.reason}`
            : "Swept · nothing to do for this campaign",
        );
      }
    } catch (e) {
      console.error("[dashboard] Drive folder provisioning failed:", e);
      setProvisionResult("Provisioning failed — try again");
    } finally {
      setProvisioning(false);
    }
  }

  async function saveCampaignInfo() {
    if (!campaign) return;
    setSavingInfo(true);
    const newSettings = buildSettingsPayload(campaignRef.current?.settings ?? campaign.settings);
    const { data } = await supabase
      .from("campaign_recaps")
      .update({ settings: newSettings, updated_at: new Date().toISOString() })
      .eq("id", campaign.id)
      .select()
      .single();
    if (data) {
      setCampaign(data);
      savedSnapshot.current = JSON.stringify(buildSettingsPayload(data.settings));
      await fetch(`/api/revalidate?path=/recap/${data.slug}`);
    }
    setSavingInfo(false);
  }

  // Auto-save campaign info with debounce
  const autoSaveTimer = useRef<NodeJS.Timeout | null>(null);
  const initialLoadDone = useRef(false);
  // JSON snapshot of the last-saved settings payload. isDirty compares the current
  // payload against this; seeded at the end of the initial load, refreshed on every
  // successful save. Null until seeded (so nothing reads as dirty before load ends).
  const savedSnapshot = useRef<string | null>(null);
  // Latest saveCampaignInfo + current dirty flag, read by the unmount flush (whose
  // [] effect would otherwise capture stale first-render values).
  const saveInfoRef = useRef<typeof saveCampaignInfo>(saveCampaignInfo);
  const isDirtyRef = useRef(false);

  useEffect(() => {
    // Skip auto-save during initial data load
    if (!campaign || !initialLoadDone.current) return;

    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = setTimeout(async () => {
      // Build from the freshest settings (via ref), not the captured snapshot, so
      // hidden-column / hidden-hero toggles written elsewhere are never clobbered.
      const newSettings = buildPayloadRef.current(campaignRef.current?.settings ?? {});

      // Dirty means the user changed something. This effect is keyed on the
      // IDENTITY of its dependencies — several are arrays and objects — so it
      // re-runs whenever one is re-created, which happens during load with no
      // edit behind it. Without this comparison, merely opening a campaign
      // persisted the payload and moved updated_at.
      //
      // Skipping here also means a campaign whose stored settings predate a
      // field is left alone rather than silently normalised on view. Bringing
      // those rows forward is a migration, run deliberately once.
      if (JSON.stringify(newSettings) === savedSnapshot.current) return;

      const { data } = await supabase
        .from("campaign_recaps")
        .update({ settings: newSettings, updated_at: new Date().toISOString() })
        .eq("id", campaign.id)
        .select()
        .single();
      if (data) {
        setCampaign(data);
        savedSnapshot.current = JSON.stringify(buildPayloadRef.current(data.settings));
        // Autosaved edits reach the DB but the public recap serves a cached copy;
        // revalidate so the live page reflects them (matches saveCampaignInfo).
        if (data?.slug) await fetch(`/api/revalidate?path=/recap/${data.slug}`);
      }
    }, 1500);

    return () => { if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current); };
  }, [description, quarter, campaignType, platform, contentType, tags, visibleSections, hiddenHeroes, hiddenPlatformCards, brandLogoUrl, keyTakeaways, kpiTargets, budget, totalImpressions]);

  // Keep the refs the unmount flush reads in sync with the latest render.
  useEffect(() => { saveInfoRef.current = saveCampaignInfo; });

  // Flush-on-unmount: when the editor tears down (SPA route change, etc.) with a
  // pending debounced save, don't discard it — clear the timer and fire the save.
  // Reads dirty + the save fn from refs so this [] effect isn't a stale closure.
  // The beforeunload handler below still covers hard unloads (reload / tab close).
  useEffect(() => {
    return () => {
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
      if (isDirtyRef.current) void saveInfoRef.current();
    };
  }, []);

  // Mark initial load as done after campaign data is populated
  useEffect(() => {
    if (campaign && !initialLoadDone.current) {
      // Small delay to let all state setters finish from loadData
      const t = setTimeout(() => {
        // Seed the saved-settings snapshot now that editor state is populated, so
        // a freshly loaded recap reads as clean (not dirty).
        // Via the ref: this callback was created on the render where `campaign`
        // first arrived, when the editor-state setters from loadData may not
        // have run. Capturing that render's builder would seed a baseline for
        // an empty editor and make a freshly loaded recap read as dirty.
        savedSnapshot.current = JSON.stringify(
          buildPayloadRef.current(campaignRef.current?.settings ?? campaign.settings)
        );
        initialLoadDone.current = true;
      }, 500);
      return () => clearTimeout(t);
    }
  }, [campaign]);

  // ── Explicit Save / Republish + unsaved-changes tracking ────────────
  const fmtTime = () => new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  // Dirty = the payload we WOULD persist differs from the last-saved snapshot.
  // Reads clean until the snapshot is seeded at the end of the initial load.
  const isDirty =
    savedSnapshot.current !== null &&
    JSON.stringify(buildSettingsPayload(campaign?.settings ?? {})) !== savedSnapshot.current;
  useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

  // Explicit Save: flush the pending autosave, persist, surface a transient "Saved".
  async function handleSave() {
    if (!campaign) return;
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    await saveCampaignInfo();
    setLastSavedAt(fmtTime());
    setJustSaved(true);
    setTimeout(() => setJustSaved(false), 2000);
  }

  // Republish: save, then refresh the cached public page. Does NOT touch the
  // `published` boolean or `status` — the recap is already live.
  async function handleRepublish() {
    if (!campaign) return;
    setRepublishing(true);
    await saveCampaignInfo(); // already revalidates
    if (campaign.slug) await fetch(`/api/revalidate?path=/recap/${campaign.slug}`);
    setLastSavedAt(fmtTime());
    setRepublishing(false);
    setRepublishFlash(true);
    setTimeout(() => setRepublishFlash(false), 2500);
  }

  // Warn before a real page unload (reload / tab close / external nav) while edits
  // are unsaved. SPA step changes flush via handleSave() instead of this.
  useEffect(() => {
    if (!isDirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [isDirty]);

  async function saveMetrics(rows: { _key: string; _isNew: boolean; id?: string; name: string; ig_handle: string; ig_followers: number | ""; school: string; sport: string; gender: string; content_rating: string; reach_level: string; notes: string; post_type: string; metrics: import("@/lib/types").AthleteMetrics }[], deletedIds: string[]) {
    setSavingMetrics(true);

    // Delete removed athletes
    if (deletedIds.length > 0) {
      await supabase.from("athletes").delete().in("id", deletedIds);
    }

    // Upsert existing + insert new
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const data = {
        name: row.name,
        school: row.school,
        sport: row.sport,
        ig_handle: row.ig_handle,
        ig_followers: row.ig_followers === "" ? 0 : row.ig_followers,
        gender: row.gender,
        content_rating: row.content_rating || null,
        reach_level: row.reach_level || null,
        notes: row.notes,
        post_type: row.post_type || "IG Feed",
        post_url: row.metrics?.ig_feed?.post_url || row.metrics?.ig_reel?.post_url || null,
        metrics: row.metrics,
        sort_order: i,
      };

      if (row._isNew) {
        await supabase.from("athletes").insert({ ...data, campaign_id: id });
      } else if (row.id) {
        await supabase.from("athletes").update(data).eq("id", row.id);
      }
    }

    // Auto-generate description if empty
    if (campaign && !description && rows.length > 0) {
      const parsed: ParsedAthlete[] = rows.map((r) => ({
        first: r.name.split(" ")[0] || "",
        last: r.name.split(" ").slice(1).join(" ") || "",
        name: r.name,
        ig_handle: r.ig_handle,
        ig_followers: r.ig_followers === "" ? 0 : r.ig_followers,
        content_rating: r.content_rating || "",
        reach_level: r.reach_level || "",
        school: r.school,
        sport: r.sport,
        gender: r.gender,
        notes: r.notes,
        metrics: r.metrics || {},
      }));
      const auto = generateDescription(campaign.name, campaign.client_name, parsed);
      setDescription(auto.description);
      setPlatform(auto.platform);
      setTags(auto.tags);

      const newSettings = {
        ...campaign.settings,
        description: auto.description,
        platform: auto.platform,
        tags: auto.tags,
        quarter: quarter || "",
        campaign_type: campaignType || "Product Seeding",
        visible_sections: visibleSections, hidden_heroes: hiddenHeroes, hidden_platform_cards: hiddenPlatformCards,
        brand_logo_url: brandLogoUrl,
        key_takeaways: keyTakeaways,
        kpi_targets: kpiTargets,
        budget: budget === "" ? undefined : budget,
        total_impressions: totalImpressions === "" ? undefined : totalImpressions,
      };
      const { data: updatedCamp } = await supabase
        .from("campaign_recaps")
        .update({ settings: newSettings })
        .eq("id", campaign.id)
        .select()
        .single();
      if (updatedCamp) setCampaign(updatedCamp);
      if (!campaignType) setCampaignType("Product Seeding");
    }

    setSavingMetrics(false);
    await loadData();
  }

  async function convertHeicIfNeeded(file: File): Promise<File> {
    const name = file.name.toLowerCase();
    if (name.endsWith(".heic") || name.endsWith(".heif") || file.type === "image/heic" || file.type === "image/heif") {
      try {
        const heic2any = (await import("heic2any")).default;
        const blob = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.9 }) as Blob;
        const newName = file.name.replace(/\.heic$/i, ".jpg").replace(/\.heif$/i, ".jpg");
        return new File([blob], newName, { type: "image/jpeg" });
      } catch (e) {
        console.error("HEIC conversion failed:", e);
        return file;
      }
    }
    return file;
  }

  async function uploadFile(file: File, path: string): Promise<string | null> {
    const { data, error } = await supabase.storage
      .from("campaign-media")
      .upload(path, file, { upsert: true });
    if (error) return null;
    const { data: { publicUrl } } = supabase.storage.from("campaign-media").getPublicUrl(data.path);
    return publicUrl;
  }

  async function handleFiles(athleteId: string, fileList: FileList | null) {
    if (!fileList) return;
    for (const file of Array.from(fileList)) {
      const name = file.name.toLowerCase();
      const isHeic = name.endsWith(".heic") || name.endsWith(".heif");
      if (file.type.startsWith("image/") || isHeic) {
        await uploadImage(athleteId, file);
      } else if (file.type.startsWith("video/")) {
        setPendingVideo({ athleteId, file });
      }
    }
  }

  async function uploadImage(athleteId: string, file: File) {
    const converted = await convertHeicIfNeeded(file);
    const path = `${id}/${athleteId}/${Date.now()}-${converted.name}`;
    const url = await uploadFile(converted, path);
    if (!url) return;
    const existing = media[athleteId] || [];
    const { data } = await supabase
      .from("media")
      .insert({ athlete_id: athleteId, campaign_id: id, type: "image", file_url: url, sort_order: existing.length })
      .select().single();
    if (data) setMedia((prev) => ({ ...prev, [athleteId]: [...(prev[athleteId] || []), data] }));
  }

  // Local upload straight to a collab group (athlete_id NULL, drive_file_id
  // "collab:<groupId>"). Videos route through the thumbnail gate like solo videos.
  async function uploadCollabImage(groupId: string, file: File) {
    const converted = await convertHeicIfNeeded(file);
    const path = `${id}/collab-${groupId}/${Date.now()}-${converted.name}`;
    const url = await uploadFile(converted, path);
    if (!url) return;
    const existing = media[groupId] || [];
    const { data, error } = await supabase
      .from("media")
      .insert({ athlete_id: null, campaign_id: id, type: "image", file_url: url, sort_order: existing.length, drive_file_id: `collab:${groupId}` })
      .select().single();
    if (error) { console.error("[uploadCollabImage]", error); return; }
    if (data) setMedia((prev) => ({ ...prev, [groupId]: [...(prev[groupId] || []), data] }));
  }

  async function handleCollabFiles(groupId: string, fileList: FileList | null) {
    if (!fileList) return;
    for (const file of Array.from(fileList)) {
      const name = file.name.toLowerCase();
      const isHeic = name.endsWith(".heic") || name.endsWith(".heif");
      if (file.type.startsWith("image/") || isHeic) {
        await uploadCollabImage(groupId, file);
      } else if (file.type.startsWith("video/")) {
        setPendingVideo({ athleteId: groupId, file, isCollab: true });
      }
    }
  }

  async function uploadVideoWithThumbnail(thumbnailFile: File) {
    if (!pendingVideo) return;
    const { athleteId, file: videoFile, isCollab } = pendingVideo;
    const pathPrefix = isCollab ? `collab-${athleteId}` : athleteId;
    const videoPath = `${id}/${pathPrefix}/${Date.now()}-${videoFile.name}`;
    const videoUrl = await uploadFile(videoFile, videoPath);
    if (!videoUrl) { setPendingVideo(null); return; }
    const convertedThumb = await convertHeicIfNeeded(thumbnailFile);
    const thumbPath = `${id}/${pathPrefix}/${Date.now()}-thumb-${convertedThumb.name}`;
    const thumbUrl = await uploadFile(convertedThumb, thumbPath);
    if (!thumbUrl) { setPendingVideo(null); return; }
    const existing = media[athleteId] || [];
    const insertRow = isCollab
      ? { athlete_id: null, campaign_id: id, type: "video" as const, file_url: videoUrl, thumbnail_url: thumbUrl, sort_order: 0, drive_file_id: `collab:${athleteId}` }
      : { athlete_id: athleteId, campaign_id: id, type: "video" as const, file_url: videoUrl, thumbnail_url: thumbUrl, sort_order: 0 };
    const { data } = await supabase
      .from("media")
      .insert(insertRow)
      .select().single();
    if (data) {
      const newMedia = [data, ...existing];
      setMedia((prev) => ({ ...prev, [athleteId]: newMedia }));
      newMedia.forEach(async (m, i) => {
        await supabase.from("media").update({ sort_order: i }).eq("id", m.id);
      });
    }
    setPendingVideo(null);
  }

  // Thumbnail gate: upload the chosen frame/image and UPDATE the existing media
  // row's thumbnail_url (an update on an existing row, not insert-time). Returns
  // the saved public URL, or null on failure.
  async function resolveThumbnail(card: BlockingCard, file: File): Promise<string | null> {
    const converted = await convertHeicIfNeeded(file);
    const prefix = card.kind === "collab" ? `collab-${card.bucketKey}` : card.bucketKey;
    const path = `${id}/${prefix}/${Date.now()}-thumb-${converted.name}`;
    const url = await uploadFile(converted, path);
    if (!url) return null;
    const { error } = await supabase.from("media").update({ thumbnail_url: url }).eq("id", card.mediaId);
    if (error) return null;
    setMedia((prev) => ({
      ...prev,
      [card.bucketKey]: (prev[card.bucketKey] || []).map((m) => (m.id === card.mediaId ? { ...m, thumbnail_url: url } : m)),
    }));
    return url;
  }

  // Set a video-only athlete/collab cover from a scrubbed frame — same write as
  // the preview gate (UPDATE thumbnail_url), so the cover shows AND the gate clears.
  async function setVideoCoverFrame(target: { bucketKey: string; kind: "solo" | "collab"; media: Media }, file: File) {
    await resolveThumbnail(
      {
        key: `frame-${target.media.id}`,
        mediaId: target.media.id,
        bucketKey: target.bucketKey,
        kind: target.kind,
        fileUrl: target.media.file_url || "",
        label: "",
        cardType: "Cover photo",
      },
      file,
    );
  }

  // Preview gate: block on any selected video card missing a thumbnail.
  // A photo is always the preferred cover; a video should never be the FORCED
  // cover, but must never render black either. So for any selected card that has
  // a photo, un-postered videos quietly inherit the cover photo as their poster
  // (persisted) — no scrubber. Genuinely photo-less cards are left for the gate.
  // Returns the updated media map so callers can gate on the post-poster state.
  async function ensureVideoPosters(): Promise<Record<string, Media[]>> {
    const next: Record<string, Media[]> = { ...media };
    const writes: Promise<unknown>[] = [];
    const patch = (key: string, items: Media[]) => {
      const poster = items.find((m) => m.type === "image")?.file_url;
      if (!poster) return; // no photo → genuine video-only → leave for the gate
      let changed = false;
      const patched = items.map((m) => {
        if (m.type === "video" && (!m.thumbnail_url || !String(m.thumbnail_url).trim())) {
          changed = true;
          writes.push(supabase.from("media").update({ thumbnail_url: poster }).eq("id", m.id));
          return { ...m, thumbnail_url: poster };
        }
        return m;
      });
      if (changed) next[key] = patched;
    };
    for (const aId of selected) patch(aId, media[aId] || []);
    const sel = new Set(selected);
    for (const cd of collabCardData) {
      if (!cd.group.athleteIds.some((gid) => sel.has(gid))) continue;
      patch(cd.group.id, cd.items);
    }
    if (writes.length) {
      await Promise.all(writes);
      setMedia(next);
    }
    return next;
  }

  async function handlePreviewClick() {
    const next = await ensureVideoPosters();
    const blocking = computeBlockingCards(next, selected, athletes, collabCardData);
    if (blocking.length > 0) setShowThumbGate(true);
    else setShowPreview(true);
  }

  async function handleFolderConnected(folderId: string) {
    if (!campaign) return;
    const { data, error } = await supabase
      .from("campaign_recaps")
      .update({ drive_folder_id: folderId })
      .eq("id", campaign.id)
      .select()
      .single();
    if (error) throw error;
    if (data) setCampaign(data);
    else setCampaign((prev) => (prev ? ({ ...prev, drive_folder_id: folderId } as Campaign) : prev));
  }

  async function handleDriveImport(
    selections: Record<string, any[]>,
    onProgress: (p: {
      current: number;
      total: number;
      currentFile: string;
      succeeded: number;
      failed: number;
      errors: Array<{ file: string; error: string }>;
    }) => void,
    signal?: AbortSignal
  ) {
    const total = Object.values(selections).reduce((sum, files) => sum + files.length, 0);
    let current = 0;
    let succeeded = 0;
    let failed = 0;
    const errors: Array<{ file: string; error: string }> = [];
    // Cover mode (Pick cover): promote the first imported image for this athlete.
    const coverAthleteId = drivePreselect?.cover ? drivePreselect.athleteId : null;
    let coverImageId: string | null = null;

    outer: for (const [athleteId, files] of Object.entries(selections)) {
      for (const file of files) {
        if (signal?.aborted) break outer;

        const currentFile = String(file?.name || "Unknown file");
        onProgress({ current, total, currentFile, succeeded, failed, errors: [...errors] });

        try {
          const res = await fetch("/api/drive/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              fileId: file.id,
              fileName: file.name,
              athleteId,
              recapId: id,
            }),
          });

          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}));
            const msg =
              errBody?.error ||
              errBody?.message ||
              `HTTP ${res.status}`;
            failed++;
            errors.push({ file: currentFile, error: String(msg) });
          } else {
            const { media: newMedia } = await res.json();
            succeeded++;
            setMedia((prev) => ({
              ...prev,
              [athleteId]: [...(prev[athleteId] || []), newMedia],
            }));
            if (coverAthleteId && athleteId === coverAthleteId && newMedia?.type === "image" && !coverImageId) {
              coverImageId = newMedia.id;
            }
          }
        } catch (e: any) {
          failed++;
          errors.push({ file: currentFile, error: String(e?.message || e) });
        } finally {
          current++;
          onProgress({ current, total, currentFile, succeeded, failed, errors: [...errors] });
        }
      }
    }

    // Promote the first imported image to this athlete's cover (uses the freshly
    // appended media via the functional update).
    if (coverAthleteId && coverImageId) {
      const aId = coverAthleteId;
      const mid = coverImageId;
      setMedia((prev) => {
        const r = reorderForCover(prev[aId] || [], mid);
        if (!r) return prev;
        void persistCoverOrder(r.newItems, r.video, r.target.file_url);
        return { ...prev, [aId]: r.newItems };
      });
    }

    return { current, total, currentFile: "", succeeded, failed, errors };
  }

  // Route an athlete's Drive entry (Pick cover / Select content) to the bulk
  // roster picker, pre-selected to them. `cover` promotes the first imported
  // image to their cover. No-match athletes fall back via handleNoFolderMatch.
  function pickFromBulkDrive(athleteId: string, cover: boolean) {
    setDrivePreselect({ athleteId, cover });
    setCollabSlotDest(null);
    setDriveImportOpen(true);
  }

  // The bulk picker found no matched folder for the pre-selected athlete — fall
  // back to the paste-a-link picker so their folder can be pointed at manually.
  function handleNoFolderMatch(athleteId: string) {
    const cover = drivePreselect?.cover ?? false;
    setDriveImportOpen(false);
    setDrivePreselect(null);
    const a = athletes.find((x) => x.id === athleteId);
    if (!a) return;
    if (cover) setDriveCoverIntent(true);
    setDriveFolderAthlete(a);
  }

  // Open the Drive picker scoped to a collab group's team folder. The slot is
  // derived from the group's platform; imports land on collab:<groupId>.
  function openCollabDrive(group: CollabGroup, driveFolderId: string | null) {
    const slot: "feed" | "reel" = group.platform === "ig_feed" ? "feed" : "reel";
    setCollabSlotDest({ groupId: group.id, driveFolderId, slot });
    setDriveImportOpen(true);
  }

  // Import team-pool files to a collab group. The picker hands us the team's
  // container id + slot; we resolve that to the synthetic collab group id so
  // media lands on drive_file_id = "collab:<groupId>" (how the recap reads it).
  async function handleImportToCollab(
    files: { id: string; name: string }[],
    containerId: string,
    slot: "feed" | "reel",
  ) {
    const bySlot = collabGroupByContainerSlot[containerId];
    const groupId = bySlot?.[slot] ?? bySlot?.feed ?? bySlot?.reel;
    if (!groupId) {
      return { succeeded: 0, failed: files.length, errors: files.map((f) => ({ file: f.name, error: "No collab group for this team/slot" })) };
    }
    let succeeded = 0, failed = 0;
    const errors: Array<{ file: string; error: string }> = [];
    for (const file of files) {
      try {
        const res = await fetch("/api/drive/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileId: file.id, fileName: file.name, collabGroupId: groupId, slot, recapId: id }),
        });
        if (!res.ok) {
          const eb = await res.json().catch(() => ({}));
          failed++;
          errors.push({ file: file.name, error: eb?.error || `HTTP ${res.status}` });
        } else {
          const { media: nm } = await res.json();
          succeeded++;
          setMedia((prev) => ({ ...prev, [groupId]: [...(prev[groupId] || []), nm] }));
        }
      } catch (e: any) {
        failed++;
        errors.push({ file: file.name, error: String(e?.message || e) });
      }
    }
    return { succeeded, failed, errors };
  }

  // Delete one asset. A merged collab card unions media across the team's
  // per-platform member ids (canonical + any folded feed/reel bucket), so an
  // asset shown on the card may live under a DIFFERENT key than the one the
  // card was rendered with — filtering only prev[bucketKey] would leave it on
  // screen after the DB row is gone. Remove the id from every bucket that holds
  // it. (Solo athlete buckets are unaffected: an id lives in exactly one.)
  async function removeMedia(bucketKey: string, mediaId: string) {
    await supabase.from("media").delete().eq("id", mediaId);
    setMedia((prev) => {
      const next: Record<string, Media[]> = {};
      for (const key of Object.keys(prev)) {
        const list = prev[key];
        next[key] = list.some((m) => m.id === mediaId) ? list.filter((m) => m.id !== mediaId) : list;
      }
      return next;
    });
  }

  // Step 3 athletes drag-and-drop. Fires when a row is dropped in a new
  // position. Steps:
  //   1. Reorder the local `athletes` array in memory (so the UI updates
  //      instantly — no waiting on the database).
  //   2. For every row whose index actually changed, write its new index
  //      to the `sort_order` column in Supabase. We only update the rows
  //      between the old and new index; everything outside that range
  //      kept its position so we don't need to touch them.
  // The recap page reads athletes ordered by `sort_order`, so this
  // single column drives the Content Gallery + Roster ordering.
  async function handleAthletesDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = athletes.findIndex((x) => x.id === active.id);
    const newIndex = athletes.findIndex((x) => x.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;

    const reordered = arrayMove(athletes, oldIndex, newIndex);
    setAthletes(reordered);

    // Only the rows between the old and new index actually moved, so just
    // update their sort_order. Supabase query builders are thenable, so
    // Promise.all happily awaits them all in parallel.
    const start = Math.min(oldIndex, newIndex);
    const end = Math.max(oldIndex, newIndex);
    const updates = [];
    for (let i = start; i <= end; i++) {
      const row = reordered[i];
      updates.push(
        supabase.from("athletes").update({ sort_order: i }).eq("id", row.id),
      );
    }
    await Promise.all(updates);
  }

  // Pure reorder for making `mediaId` the cover: cover image first, then video,
  // then remaining images. Returns null if the target isn't an image. Takes an
  // explicit `items` array so callers can reorder a freshly-merged list (e.g.
  // right after a Drive import) without reading stale `media` state.
  function reorderForCover(items: Media[], mediaId: string) {
    const target = items.find((m) => m.id === mediaId);
    if (!target || target.type === "video") return null; // only images can be covers
    const video = items.find((m) => m.type === "video");
    const otherImages = items.filter((m) => m.id !== mediaId && m.type !== "video");
    return { newItems: [target, ...(video ? [video] : []), ...otherImages], video, target };
  }

  // Persist a cover reorder: rewrite sort_order for the whole bucket and, if
  // there's a video, copy the cover image's url into its thumbnail_url.
  async function persistCoverOrder(newItems: Media[], video: Media | undefined, targetUrl: string | null) {
    for (let i = 0; i < newItems.length; i++) {
      await supabase.from("media").update({ sort_order: i }).eq("id", newItems[i].id);
    }
    if (video) {
      await supabase.from("media").update({ thumbnail_url: targetUrl }).eq("id", video.id);
      video.thumbnail_url = targetUrl;
    }
  }

  async function setCoverPhoto(athleteId: string, mediaId: string) {
    const r = reorderForCover(media[athleteId] || [], mediaId);
    if (!r) return;
    await persistCoverOrder(r.newItems, r.video, r.target.file_url);
    setMedia((prev) => ({ ...prev, [athleteId]: r.newItems }));
  }

  function matchFileToAthlete(fileName: string, athleteList: Athlete[], relativePath?: string): Athlete | null {
    // Strip extension and clean up
    const clean = fileName.replace(/\.[^.]+$/, "").toLowerCase().replace(/[_-]+/g, " ").trim();

    // If file is inside an athlete-named subfolder, try matching the folder name first
    if (relativePath) {
      const pathParts = relativePath.split("/");
      if (pathParts.length >= 2) {
        const folderName = pathParts[pathParts.length - 2].toLowerCase().replace(/[_-]+/g, " ").trim();
        for (const a of athleteList) {
          const nameLower = a.name.trim().toLowerCase();
          if (folderName === nameLower) return a;
          // Check if folder contains first and last name
          const parts = nameLower.split(" ").filter((p) => p.length > 2);
          if (parts.length >= 2 && parts.every((p) => folderName.includes(p))) return a;
          // Check last name match on folder
          const nameParts = nameLower.split(" ").filter(Boolean);
          const lastName = nameParts[nameParts.length - 1] || "";
          if (lastName.length >= 4 && folderName.includes(lastName) && nameParts.some((p) => folderName.includes(p))) return a;
        }
      }
    }

    // Try exact match first
    for (const a of athleteList) {
      if (a.name.trim().toLowerCase() === clean) return a;
    }

    // Try last name match
    for (const a of athleteList) {
      const parts = a.name.trim().toLowerCase().split(" ").filter(Boolean);
      const lastName = parts[parts.length - 1];
      if (!lastName) continue;
      if (clean === lastName) return a;
      // filename might be "lastname_firstname" or "firstname_lastname"
      if (clean.includes(lastName) && parts.some((p) => clean.includes(p))) return a;
    }

    // Try first + last anywhere in filename
    for (const a of athleteList) {
      const parts = a.name.trim().toLowerCase().split(" ").filter((p) => p.length > 2);
      if (parts.length >= 2 && parts.every((p) => clean.includes(p))) return a;
    }

    // Try just last name if it's unique enough (4+ chars)
    for (const a of athleteList) {
      const parts = a.name.trim().toLowerCase().split(" ").filter(Boolean);
      const lastName = parts[parts.length - 1];
      if (lastName && lastName.length >= 4 && clean.includes(lastName)) return a;
    }

    return null;
  }

  async function handleBulkUpload(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((f) => {
      const name = f.name.toLowerCase();
      return f.type.startsWith("image/") || f.type.startsWith("video/") || name.endsWith(".heic") || name.endsWith(".heif") || name.endsWith(".mov") || name.endsWith(".mp4");
    });
    if (files.length === 0) return;

    setBulkUploading(true);
    setBulkProgress({ done: 0, total: files.length, matched: 0, unmatched: [] });

    const unmatched: string[] = [];
    let matched = 0;
    const seenAthletes = new Set<string>();

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const athlete = matchFileToAthlete(file.name, selectedAthletes, (file as any).webkitRelativePath);

      if (athlete) {
        if (!seenAthletes.has(athlete.id)) {
          seenAthletes.add(athlete.id);
        }

        // Skip if this filename already exists for this athlete (prevent duplicates)
        const existing = media[athlete.id] || [];
        const cleanName = file.name.toLowerCase();
        const alreadyUploaded = existing.some((m) => {
          const existingName = m.file_url.split("/").pop()?.replace(/^\d+-/, "").toLowerCase();
          return existingName === cleanName;
        });
        if (alreadyUploaded) {
          matched++;
          setBulkProgress({ done: i + 1, total: files.length, matched, unmatched: [...unmatched] });
          continue;
        }

        const isVideo = file.type.startsWith("video/") || file.name.toLowerCase().endsWith(".mov") || file.name.toLowerCase().endsWith(".mp4");

        if (isVideo) {
          const path = `${id}/${athlete.id}/${Date.now()}-${file.name}`;
          const url = await uploadFile(file, path);
          if (url) {
            const { data } = await supabase
              .from("media")
              .insert({ athlete_id: athlete.id, campaign_id: id, type: "video", file_url: url, sort_order: existing.length })
              .select().single();
            if (data) {
              setMedia((prev) => {
                const current = prev[athlete.id] || [];
                return { ...prev, [athlete.id]: [...current, data] };
              });
            }
          }
        } else {
          const converted = await convertHeicIfNeeded(file);
          const path = `${id}/${athlete.id}/${Date.now()}-${converted.name}`;
          const url = await uploadFile(converted, path);
          if (url) {
            const { data } = await supabase
              .from("media")
              .insert({ athlete_id: athlete.id, campaign_id: id, type: "image", file_url: url, sort_order: existing.length })
              .select().single();
            if (data) {
              // Auto-set as video thumbnail if this is the first image and a video exists
              const hasImageAlready = existing.some((m) => m.type === "image");
              const video = existing.find((m) => m.type === "video" && !m.thumbnail_url);
              if (!hasImageAlready && video) {
                await supabase.from("media").update({ thumbnail_url: url }).eq("id", video.id);
                video.thumbnail_url = url;
              }
              setMedia((prev) => {
                const current = prev[athlete.id] || [];
                return { ...prev, [athlete.id]: [...current, data] };
              });
            }
          }
        }
        matched++;
      } else {
        unmatched.push(file.name);
      }

      setBulkProgress({ done: i + 1, total: files.length, matched, unmatched: [...unmatched] });
    }

    setBulkUploading(false);
  }

  async function togglePublish() {
    if (!campaign) return;
    setPublishing(true);
    const newSettings = buildSettingsPayload(campaignRef.current?.settings ?? campaign.settings);

    const newPublished = !campaign.published;
    // Guarantee no black video tiles go public: photo-covered videos inherit a
    // poster before the recap is published (publish bypasses the preview gate).
    if (newPublished) await ensureVideoPosters();
    const updatePayload: { published: boolean; status?: string; settings: typeof newSettings; thumbnail_url?: string } = {
      published: newPublished,
      settings: newSettings,
    };

    // Keep status in sync with the publish toggle — the public site filters on
    // status, not the published boolean. Special case: never clobber an archived
    // recap on unpublish; unarchiving is done from the Recaps dashboard.
    const currentStatus = (campaign as Campaign & { status?: string }).status;
    if (newPublished) {
      updatePayload.status = 'published';
    } else if (currentStatus !== 'archived') {
      updatePayload.status = 'draft';
    }

    // When publishing a recap with no card photo yet, fall back to its first
    // image so nothing ever goes live blank. Never touches the photo on unpublish
    // or when one is already chosen.
    const card = campaign as Campaign & { thumbnail_url?: string | null; hero_image_url?: string | null };
    if (newPublished && !card.thumbnail_url && !card.hero_image_url) {
      const { data: firstImage } = await supabase
        .from("media")
        .select("file_url")
        .eq("campaign_id", campaign.id)
        .eq("type", "image")
        .order("sort_order", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (firstImage?.file_url) updatePayload.thumbnail_url = firstImage.file_url;
    }

    const { data, error } = await supabase
      .from("campaign_recaps")
      .update(updatePayload)
      .eq("id", campaign.id)
      .select().single();
    if (error) {
      console.error("Publish failed:", error);
      alert("Publish failed: " + error.message);
      setPublishing(false);
      return;
    }
    if (data) {
      setCampaign(data);
      savedSnapshot.current = JSON.stringify(buildSettingsPayload(data.settings));
      await fetch(`/api/revalidate?path=/recap/${data.slug}`);
    }
    setPublishing(false);
  }

  if (loading) return <div className="min-h-screen flex items-center justify-center text-gray-500">Loading campaign...</div>;
  if (!campaign) return <div className="min-h-screen flex items-center justify-center text-gray-500">Campaign not found</div>;

  if (showPreview) {
    // Consolidate collab groups the same way the public recap page does, so the
    // in-editor preview shows one card per team (platforms as tags) with content.
    const { merged: previewCollabGroups, membersByCanonical: previewMembers } =
      consolidateCollabGroups([...collabGroups, ...containerOnlyGroups]);
    const previewMedia = rekeyCollabMedia(media, previewMembers);
    // Merge unsaved editor state into campaign so the preview reflects current values
    const previewCampaign = {
      ...campaign,
      settings: buildSettingsPayload(campaign.settings),
    };
    return (
      <MasonryPreview
        campaign={previewCampaign}
        athletes={athletes.filter((a) => selected.includes(a.id))}
        allAthletes={athletes}
        media={previewMedia}
        collabGroups={previewCollabGroups}
        eventMedia={eventMedia}
        onBack={() => setShowPreview(false)}
        onPublish={togglePublish}
        publishing={publishing}
        blockingCount={issues.length}
        blockingTooltip={issuesTooltip}
      />
    );
  }

  // selectedAthletes / coverPhotoAthletes are memos now — see the Readiness
  // block above, which needs them before the preview screen returns early.
  // topPerformers moved up there too — the readiness check reads it.

  const topPerformerCards = topPerformers.map((e, i) => {
    const items = media[e.id] || [];
    const firstImage = items.find((m) => m.type === "image" || m.type !== "video");
    const cover = firstImage || items[0];
    const coverSrc = cover ? (cover.type !== "video" ? cover.file_url : cover.thumbnail_url) : null;
    const name = e.kind === "collab"
      ? (collabCardData.find((cd) => cd.group.id === e.id)?.teamName || e.athleteNames.slice(0, 2).join(" + "))
      : e.name;
    const sub = e.kind === "collab"
      ? `${e.athleteIds.length} athletes · ${e.bestPlatform}`
      : `${e.school || ""} · ${e.bestPlatform}`;
    const metric = topPerfRank === "engagement" ? formatEngagementRate(e.bestEngRate) : fmt(e.totalImpressions);
    return { id: e.id, rank: i + 1, name, sub, coverSrc, hasContent: items.length > 0, isCollab: e.kind === "collab", metric };
  });

  const steps = [
    { n: 1, title: "Athletes", desc: "Roster and their numbers" },
    { n: 2, title: "Campaign Info", desc: "What the campaign did" },
    { n: 3, title: "Select Posts", desc: "Choose athletes to feature" },
    { n: 4, title: "Content", desc: "Photos & video" },
  ];

  return (
    <div className="min-h-screen">
      {pendingVideo && (
        <ThumbnailModal
          athleteName={
            pendingVideo.isCollab
              ? (collabGroups.find((g) => g.id === pendingVideo.athleteId)?.athleteNames.slice(0, 2).join(" + ") || "Collab Post")
              : (athletes.find((a) => a.id === pendingVideo.athleteId)?.name || "")
          }
          onUpload={async (file) => await uploadVideoWithThumbnail(file)}
          onCancel={() => setPendingVideo(null)}
          videoFile={pendingVideo.file}
        />
      )}

      {frameTarget && (
        <ThumbnailModal
          athleteName={
            frameTarget.kind === "collab"
              ? (collabCardData.find((cd) => cd.group.id === frameTarget.bucketKey)?.teamName || "Collab Post")
              : (athletes.find((a) => a.id === frameTarget.bucketKey)?.name || "")
          }
          onUpload={async (file) => { await setVideoCoverFrame(frameTarget, file); setFrameTarget(null); }}
          onCancel={() => setFrameTarget(null)}
          videoUrl={frameTarget.media.file_url || undefined}
        />
      )}

      {showThumbGate && (
        <ThumbnailGate
          cards={blockingVideoCards}
          onResolve={resolveThumbnail}
          onOpenPreview={() => { setShowThumbGate(false); setShowPreview(true); }}
          onCancel={() => setShowThumbGate(false)}
        />
      )}

      <CampaignEditorBanner recapId={id} />

      {/* Header */}
      <div className="border-b border-gray-800 px-8 py-5 flex items-center justify-between">
        <div className="flex items-center gap-6">
          <Link href="/dashboard" className="text-gray-500 hover:text-white">← Back</Link>
          <div>
            {editingClient ? (
              <input
                autoFocus
                value={clientDraft}
                onChange={(e) => setClientDraft(e.target.value)}
                onBlur={() => { saveCampaignName("client_name", clientDraft); setEditingClient(false); }}
                onKeyDown={(e) => { if (e.key === "Enter") { saveCampaignName("client_name", clientDraft); setEditingClient(false); } if (e.key === "Escape") setEditingClient(false); }}
                className="text-xs font-bold uppercase tracking-[2px] text-[#D73F09] mb-1 bg-transparent border-b border-[#D73F09] outline-none w-48"
              />
            ) : (
              <div
                className="text-xs font-bold uppercase tracking-[2px] text-[#D73F09] mb-1 cursor-pointer hover:opacity-70"
                onClick={() => { setClientDraft(campaign.client_name); setEditingClient(true); }}
                title="Click to edit"
              >
                {campaign.client_name}
              </div>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              {editingName ? (
                <input
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={() => { saveCampaignName("name", nameDraft); setEditingName(false); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { saveCampaignName("name", nameDraft); setEditingName(false); } if (e.key === "Escape") setEditingName(false); }}
                  className="text-xl font-black bg-transparent border-b border-white outline-none w-72 text-white"
                />
              ) : (
                <h1
                  className="text-xl font-black cursor-pointer hover:opacity-70"
                  onClick={() => { setNameDraft(campaign.name); setEditingName(true); }}
                  title="Click to edit"
                >
                  {campaign.name}
                </h1>
              )}
              {/* Whether this is live is a fact about the recap, not something
                  to infer from which buttons happen to be showing. */}
              <span
                className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded border ${
                  campaign.published
                    ? "border-status-ok/40 bg-status-ok/10 text-status-ok-ink"
                    : "border-gray-700 bg-gray-900 text-gray-400"
                }`}
              >
                {campaign.published ? "Published" : "Draft"}
              </span>
            </div>
            {/* Who runs this campaign, per the Asana board. Absent until the
                manager sync has matched this campaign to a task. */}
            {(campaign.manager_name || campaign.manager_email) && (
              <div className="text-[11px] text-gray-500 mt-1">
                Manager:{" "}
                <span className="text-gray-300">{campaign.manager_name || campaign.manager_email}</span>
              </div>
            )}
            {/* Recap-content readiness: does this campaign have anything to
                build a recap FROM (Drive files / media rows)? Distinct from the
                "Readiness" pill in the actions row, which counts publish
                blockers on the recap page itself. Same check the daily
                /api/cron/recap-readiness sweep runs, and it records the same
                recap_readiness row. */}
            <div className="mt-2">
              <ReadinessCheckButton recapId={campaign.id} />
            </div>
          </div>
        </div>
        {/* flex-wrap: this row was already overflowing its container on a phone
            before the content-host link joined it (219px at 390px wide, measured).
            Wrapping lets it fold onto a second line instead of clipping actions
            off the right edge. */}
        <div className="flex flex-wrap items-center justify-end gap-4">
          {/* Readiness pill. Reads the same `issues` list as the tab badges, the
              rail and the Publish button — one counter, so they cannot disagree. */}
          <span
            title={issuesTooltip}
            className={`text-[11px] font-bold uppercase tracking-wider px-3 py-1.5 rounded-full border whitespace-nowrap ${
              issues.length === 0
                ? "border-status-ok/40 bg-status-ok/10 text-status-ok-ink"
                : "border-[#D73F09]/50 bg-[#D73F09]/10 text-[#D73F09]"
            }`}
          >
            {issues.length === 0 ? "Ready to publish" : thingsLeftLabel}
          </span>
          {campaign.published && (
            <a href={`/recap/${campaign.slug}`} target="_blank" className="text-[#D73F09] text-sm font-bold hover:underline">View Live →</a>
          )}
          <ContentHostLink campaign={campaign} />
          {/* Event Recap toggle — binds the same campaignType as the Step 2 block,
              so header and Step 2 stay in sync; autosave persists it. */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCampaignType(campaignType === "event" ? "" : "event")}
              title="Toggle this campaign as an event recap"
              className={`px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider border transition-colors ${
                campaignType === "event"
                  ? "bg-[#D73F09] border-[#D73F09] text-white"
                  : "border-gray-700 text-gray-400 hover:border-gray-500"
              }`}
            >
              Event Recap
            </button>
            {campaignType === "event" && (
              <button
                type="button"
                onClick={() => setEventPickerOpen(true)}
                className="px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider border border-gray-700 text-gray-300 hover:border-[#D73F09] hover:text-[#D73F09] transition-colors"
              >
                Import from Drive
              </button>
            )}
          </div>
          {/* Manager sync. The route reconciles the whole board, so this is a
              refresh for everyone — the result line is just narrowed to here. */}
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              onClick={syncAsanaManagers}
              disabled={syncingAsana}
              title="Pull campaign managers from the Asana board"
              className="px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider border border-gray-700 text-gray-400 hover:border-gray-500 hover:text-gray-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {syncingAsana ? "Syncing…" : "Sync Asana"}
            </button>
            {asanaResult && (
              <span className="text-[10px] text-gray-500 text-right leading-tight max-w-[220px]">
                {asanaResult}
              </span>
            )}
          </div>
          {/* Drive folder provisioning. Sweeps every eligible campaign; the
              result line is narrowed to this one. */}
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              onClick={provisionDriveFolders}
              disabled={provisioning}
              title="Create the Drive folder structure for new campaigns"
              className="px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider border border-gray-700 text-gray-400 hover:border-gray-500 hover:text-gray-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {provisioning ? "Provisioning…" : "Provision Folders"}
            </button>
            {provisionResult && (
              <span className="text-[10px] text-gray-500 text-right leading-tight max-w-[220px]">
                {provisionResult}
              </span>
            )}
          </div>
          <button onClick={handlePreviewClick}
            className="px-5 py-2 text-sm font-bold rounded-lg bg-[#D73F09] text-white hover:bg-[#c43808]">
            Preview Recap →
          </button>
        </div>
      </div>

      {/* Progress rail — position in the flow, not work outstanding. A fill keyed
          to outstanding things runs BACKWARDS when you import a roster: thirty
          athletes arrive, thirty covers are suddenly missing, and the bar
          retreats just as the user did the right thing. Position only ever moves
          forward. The count lives in the header pill, which is phrased as one. */}
      <div
        className="h-1 bg-gray-900"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round((step / steps.length) * 100)}
        aria-label="Progress through the recap steps"
      >
        <div
          className={`h-full transition-all duration-300 ${issues.length === 0 ? "bg-green-500" : "bg-[#D73F09]"}`}
          style={{ width: `${Math.round((step / steps.length) * 100)}%` }}
        />
      </div>

      {/* Steps */}
      <div className="border-b border-gray-800 px-4 sm:px-8 flex">
        {steps.map((s) => {
          const state = stepState(s.n);
          const stepIssues = issues.filter((i) => i.step === s.n);
          const badge =
            state === "complete"
              ? "bg-green-600 text-white"
              : state === "current"
                ? "bg-[#D73F09] text-white"
                : state === "incomplete"
                  ? "bg-[#7c2405] text-orange-200"
                  : "bg-gray-800 text-gray-500";
          const status =
            state === "untouched" ? "Not started" : stepIssues.length > 0 ? `${stepIssues.length} left` : "Done";
          const statusTone =
            state === "untouched" ? "text-gray-600" : stepIssues.length > 0 ? "text-[#D73F09]" : "text-status-ok";
          return (
            <div
              key={s.n}
              onClick={() => setStep(s.n)}
              title={stepIssues.length > 0 ? stepIssues.map((i) => `• ${i.title}`).join("\n") : undefined}
              className={`flex-1 min-w-0 py-4 px-2 sm:px-5 cursor-pointer border-b-2 ${
                step === s.n ? "border-[#D73F09] opacity-100" : "border-transparent opacity-60 hover:opacity-90"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-5 h-5 rounded-full text-[10px] font-black flex items-center justify-center flex-shrink-0 ${badge}`}
                >
                  {s.n}
                </span>
                <div className="text-sm font-bold truncate">{s.title}</div>
              </div>
              <div className="text-xs text-gray-600 mt-1 truncate">{s.desc}</div>
              <div className={`text-[10px] font-bold uppercase tracking-wider mt-1 truncate ${statusTone}`}>{status}</div>
            </div>
          );
        })}
      </div>

      {/* Content */}
      <div className="p-8 pb-24">

        {/* Blockers. Rendered once above the step content, so it is present on
            every step rather than only on the one that owns the issue, and only
            on the Preview path (ThumbnailGate) as it was before. Orange
            throughout on purpose — there is no quieter variant for "these live
            on another step". This box is the last thing between a draft and a
            client. */}
        {issues.length > 0 && (
          <div className="mb-6 rounded-xl border border-[#D73F09]/60 border-l-4 border-l-[#D73F09] bg-[#D73F09]/10 p-4 sm:p-5">
            <div className="flex flex-col sm:flex-row sm:items-start gap-4">
              <div className="flex-1 min-w-0">
                <h4 className="text-[11px] font-black uppercase tracking-[2px] text-[#D73F09] mb-3">
                  Before this can go live
                </h4>
                <ul className="space-y-2">
                  {issues.slice(0, 6).map((i, idx) => (
                    <li key={`${i.step}-${i.title}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => goToIssue(i)}
                        className="w-full text-left group"
                      >
                        <div className="text-sm font-bold text-white group-hover:text-[#D73F09] transition-colors truncate">
                          {i.title}
                        </div>
                        <div className="text-xs text-gray-400 truncate">
                          <span className="text-[#D73F09] font-bold">
                            Step {i.step} · {steps.find((s) => s.n === i.step)?.title}
                          </span>
                          {" — "}
                          {i.detail}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
                {issues.length > 6 && (
                  <p className="text-xs text-gray-400 mt-2">and {issues.length - 6} more</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => goToIssue(issues.find((i) => i.step === step) || issues[0])}
                className="shrink-0 px-4 py-2 rounded-lg bg-[#D73F09] text-white text-sm font-bold hover:bg-[#c43808] transition-colors whitespace-nowrap self-start"
              >
                {issues.some((i) => i.step === step) ? "Fix these →" : "Go there →"}
              </button>
            </div>
          </div>
        )}

        {/* ── STEP 1: Athletes & Metrics ─────────────────────── */}
        {step === 1 && (
          <div id="step-athletes" className="scroll-mt-24">
            {/* Tracker link dropdown */}
            {trackers.length > 0 && (
              <div className="mb-6 p-4 bg-[#111] border border-gray-800 rounded-xl">
                <div className="flex items-center gap-4">
                  <div className="flex-1">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-500 mb-2">
                      Import from Performance Tracker
                    </label>
                    <select
                      value={linkedTrackerId || ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val) importFromTracker(val);
                        else setLinkedTrackerId(null);
                      }}
                      disabled={importingTracker}
                      className="w-full px-4 py-2.5 bg-black border border-gray-700 rounded-lg text-white text-sm focus:border-[#D73F09] outline-none appearance-none disabled:opacity-50"
                    >
                      <option value="">Select a tracker to import...</option>
                      {trackers.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} — {t.client_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {importingTracker && (
                    <div className="flex items-center gap-2 text-sm text-gray-400 pt-5">
                      <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                      Importing...
                    </div>
                  )}
                  {linkedTrackerId && !importingTracker && (
                    <a
                      href={`/dashboard/trackers/${linkedTrackerId}`}
                      target="_blank"
                      className="pt-5 text-xs text-[#D73F09] hover:underline whitespace-nowrap"
                    >
                      Open Tracker →
                    </a>
                  )}
                </div>
                <p className="text-[10px] text-gray-600 mt-2">
                  Imports all athlete data &amp; metrics from the selected tracker into this recap.
                </p>
              </div>
            )}

            {/* Refresh from the campaign's own linked Google Sheet tracker */}
            {campaign?.tracker_sheet_id && (
              <div className="mb-6 p-4 bg-[#111] border border-gray-800 rounded-xl">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-gray-500 mb-1">
                      Refresh from Tracker Sheet
                    </div>
                    <p className="text-[10px] text-gray-600">
                      Re-imports athletes and recomputes all hero metrics from this campaign&apos;s linked Google Sheet.
                      New athletes are added, removed athletes are deleted, existing ones are updated.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {campaign?.tracker_url && (
                      <a
                        href={campaign.tracker_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-[#D73F09] hover:underline whitespace-nowrap"
                      >
                        Open Sheet →
                      </a>
                    )}
                    <button
                      onClick={async () => {
                        if (refreshingTracker) return;
                        setRefreshingTracker(true);
                        setRefreshTrackerError(null);
                        try {
                          // apply:true because a plain POST is now a dry run —
                          // the route previews and writes nothing without it.
                          //
                          // confirmDeletions is deliberately NOT sent. This
                          // button updates and inserts; it never removes an
                          // athlete. Anyone the sheet has dropped comes back in
                          // `notInSheet` to be dealt with deliberately, rather
                          // than being deleted by a button whose label is
                          // "Refresh".
                          const res = await fetch(`/api/recap/${id}/refresh-from-tracker`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ apply: true }),
                          });
                          const body = await res.json();
                          if (!res.ok) {
                            setRefreshTrackerError(body.error ?? "Refresh failed.");
                          } else {
                            const { data: aths } = await supabase
                              .from("athletes")
                              .select("*")
                              .eq("campaign_id", id)
                              .order("sort_order");
                            setAthletes(aths || []);
                            setSelected((aths || []).map((a: Athlete) => a.id));
                            if (body.hiddenHeroes) setHiddenHeroes(body.hiddenHeroes);
                            // Not an error, so it does not go in the error slot —
                            // but a roster the sheet no longer lists is the one
                            // thing about this refresh worth saying out loud.
                            const dropped = Array.isArray(body.notInSheet) ? body.notInSheet.length : 0;
                            if (dropped > 0) {
                              setRefreshTrackerError(
                                `Refreshed. ${dropped} athlete${dropped === 1 ? " is" : "s are"} no longer in the sheet and ${dropped === 1 ? "was" : "were"} left untouched — remove ${dropped === 1 ? "them" : "any"} in the roster below if that is intended.`,
                              );
                            }
                          }
                        } catch (e) {
                          setRefreshTrackerError("Network error — please try again.");
                        } finally {
                          setRefreshingTracker(false);
                        }
                      }}
                      disabled={refreshingTracker}
                      className="flex items-center gap-2 px-4 py-2 bg-[#D73F09] hover:bg-[#b83508] disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
                    >
                      {refreshingTracker ? (
                        <>
                          <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                          </svg>
                          Refreshing...
                        </>
                      ) : (
                        "Refresh from Sheet"
                      )}
                    </button>
                  </div>
                </div>
                {refreshTrackerError && (
                  <p className="mt-2 text-xs text-red-400">{refreshTrackerError}</p>
                )}
              </div>
            )}

            {campaignType === "top_50" ? (
              <Top50RosterEditor
                athletes={athletes}
                setAthletes={setAthletes}
                campaignId={id}
                supabase={supabase}
                uploadFile={uploadFile}
                convertHeicIfNeeded={convertHeicIfNeeded}
              />
            ) : (
              <MetricsSpreadsheet
                athletes={athletes}
                campaignId={id}
                onSave={saveMetrics}
                saving={savingMetrics}
                hiddenColumns={campaign?.settings?.hidden_columns || []}
                onHiddenColumnsChange={async (cols) => {
                  if (!campaign) return;
                  const newSettings = { ...campaign.settings, hidden_columns: cols };
                  await supabase.from("campaign_recaps").update({ settings: newSettings }).eq("id", campaign.id);
                  setCampaign({ ...campaign, settings: newSettings });
                }}
              />
            )}
          </div>
        )}

        {/* ── STEP 2: Campaign Info ─────────────────────────── */}
        {step === 2 && (
          <div className="max-w-3xl space-y-6">
            {/* ── Campaign Actuals ─────────────────────── */}
            <div className="border-l-2 border-[#D73F09]/40 pl-5">
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">Campaign Actuals</label>
              <p className="text-[10px] text-gray-600 mb-3">Actual campaign spend and performance</p>
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1">Budget</label>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500 text-sm font-bold">$</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={budget === "" ? "" : Number(budget).toLocaleString()}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^0-9]/g, "");
                        setBudget(raw === "" ? "" : parseInt(raw));
                      }}
                      className="w-full bg-[#111] border border-gray-800 rounded-lg pl-8 pr-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                      placeholder="25,000"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1">Total Impressions</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={totalImpressions === "" ? "" : Number(totalImpressions).toLocaleString()}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^0-9]/g, "");
                      setTotalImpressions(raw === "" ? "" : parseInt(raw));
                    }}
                    className="w-full bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                    placeholder="500,000"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1">Actual CPM</label>
                  <div className="bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm">
                    {typeof budget === "number" && budget > 0 && typeof totalImpressions === "number" && totalImpressions > 0 ? (
                      <span className="text-white font-bold">${((budget / totalImpressions) * 1000).toFixed(2)}</span>
                    ) : (
                      <span className="text-gray-600">—</span>
                    )}
                    <span className="text-gray-600 text-xs ml-2">per 1K impressions</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Divider */}
            <div className="h-px bg-gray-800" />

            <div id="step-description" className="scroll-mt-24">
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Campaign Description</label>
              <RichTextEditor
                value={description}
                onChange={setDescription}
                placeholder="Twenty-five college athletes across six sports showcase the adidas Evo SL..."
              />
            </div>

            {/* Key Takeaways */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Key Takeaways</label>
              <RichTextEditor
                value={keyTakeaways}
                onChange={setKeyTakeaways}
                placeholder="Callouts, recommendations, and highlights for executives..."
              />
              <p className="text-[10px] text-gray-600 mt-1">Displayed prominently in the recap for executive review</p>
            </div>

            {/* Campaign KPI Targets */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">Campaign KPI Targets</label>
              <p className="text-[10px] text-gray-600 mb-3">Goals from the brief/SOW — the recap will compare actual vs. target</p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { key: "athlete_quantity" as const, label: "Athletes Target", placeholder: "e.g. 50" },
                  { key: "content_units" as const, label: "Content Units Target", placeholder: "e.g. 150" },
                  { key: "posts" as const, label: "Posts Target", placeholder: "e.g. 100" },
                  { key: "impressions" as const, label: "Impressions Target", placeholder: "e.g. 500000" },
                  { key: "engagements" as const, label: "Engagements Target", placeholder: "e.g. 25000" },
                  { key: "engagement_rate" as const, label: "Eng. Rate Target %", placeholder: "e.g. 5" },
                  { key: "cpm" as const, label: "CPM Target ($)", placeholder: "e.g. 12" },
                ].map(({ key, label, placeholder }) => (
                  <div key={key}>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1">{label}</label>
                    <input
                      type="number"
                      value={kpiTargets[key] ?? ""}
                      onChange={(e) => setKpiTargets((prev) => ({
                        ...prev,
                        [key]: e.target.value === "" ? undefined : parseFloat(e.target.value),
                      }))}
                      className="w-full bg-[#111] border border-gray-800 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                      placeholder={placeholder}
                    />
                  </div>
                ))}
              </div>
              <div className="mt-3">
                <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1">Other KPIs</label>
                <textarea
                  value={kpiTargets.other_kpis ?? ""}
                  onChange={(e) => setKpiTargets((prev) => ({ ...prev, other_kpis: e.target.value || undefined }))}
                  rows={2}
                  className="w-full bg-[#111] border border-gray-800 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                  placeholder="Any additional KPIs or notes (e.g. athlete reviews, click targets)..."
                />
              </div>
            </div>

            {/* Brand Logo Upload */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Brand Logo</label>
              <div className="flex items-center gap-4">
                {brandLogoUrl ? (
                  <div className="relative">
                    <img src={brandLogoUrl} className="h-16 object-contain bg-white/5 rounded-lg p-2" alt="Brand logo" />
                    <button
                      onClick={() => { setBrandLogoUrl(""); setBrandLogoAutoSet(false); }}
                      className="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-white/20 text-white text-xs flex items-center justify-center hover:bg-red-600">
                      &times;
                    </button>
                  </div>
                ) : null}
                <button
                  onClick={() => {
                    const input = document.createElement("input");
                    input.type = "file";
                    input.accept = "image/*";
                    input.onchange = async (e) => {
                      const file = (e.target as HTMLInputElement).files?.[0];
                      if (!file) return;
                      const path = `${id}/brand-logo-${Date.now()}-${file.name}`;
                      const url = await uploadFile(file, path);
                      if (url) { setBrandLogoUrl(url); setBrandLogoAutoSet(false); }
                    };
                    input.click();
                  }}
                  className="px-5 py-2.5 border border-gray-700 rounded-lg text-sm font-bold text-gray-400 hover:text-white hover:border-gray-500">
                  Upload Custom
                </button>
              </div>
              {/* Brand Kit Logo Picker */}
              {brandKitLogos.length > 0 ? (
                <div className="mt-3">
                  <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider mb-2">Brand Kit</p>
                  <div className="flex flex-wrap gap-2">
                    {brandKitLogos.map((logo, i) => (
                      <button
                        key={i}
                        onClick={() => { setBrandLogoUrl(logo.url); setBrandLogoAutoSet(true); }}
                        className="flex flex-col items-center gap-1 group"
                        title={logo.label}
                      >
                        <div
                          className="rounded-lg p-2 flex items-center justify-center"
                          style={{
                            width: 72, height: 48,
                            background: "#111",
                            border: brandLogoUrl === logo.url ? "2px solid #D73F09" : "1px solid rgba(255,255,255,0.08)",
                          }}
                        >
                          <img src={logo.url} alt={logo.label} style={{ maxHeight: 32, maxWidth: 56, objectFit: "contain" }} />
                        </div>
                        <span className="text-[9px] text-gray-500 group-hover:text-gray-300 truncate" style={{ maxWidth: 72 }}>{logo.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : campaign?.brand_id ? (
                <p className="text-[10px] text-gray-600 mt-2">No logos in brand kit — upload manually</p>
              ) : null}
              <p className="text-[10px] text-gray-600 mt-1">Displayed in the recap header and footer</p>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Campaign Name</label>
              <input value={campaign?.name || ""} onChange={async (e) => {
                  const val = e.target.value;
                  setCampaign((prev) => prev ? { ...prev, name: val } : prev);
                  await supabase.from("campaign_recaps").update({ name: val }).eq("id", id);
                }}
                className="w-full bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                placeholder="e.g. March Madness" />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Quarter</label>
                <input value={quarter} onChange={(e) => setQuarter(e.target.value)}
                  className="w-full bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                  placeholder="Q1 2026" />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Campaign Type</label>
                <div className="flex gap-2 mb-2">
                  {[
                    { value: "Product Seeding", label: "Standard Recap" },
                    { value: "top_50", label: "Top 50 Rankings" },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setCampaignType(opt.value)}
                      className={`px-4 py-2 rounded-lg text-xs font-bold border transition-colors ${
                        campaignType === opt.value
                          ? "bg-[#D73F09]/15 border-[#D73F09] text-[#D73F09]"
                          : "border-gray-700 text-gray-400 hover:border-gray-500"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <input value={campaignType} onChange={(e) => setCampaignType(e.target.value)}
                  className="w-full bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                  placeholder="Or type a custom type..." />
              </div>
            </div>

            {/* Event toggle */}
            <div className="border border-gray-800 rounded-lg px-4 py-3">
              <label className="flex items-center gap-3 cursor-pointer">
                <div
                  className={`w-5 h-5 rounded border-2 flex items-center justify-center ${campaignType === "event" ? "bg-[#D73F09] border-[#D73F09]" : "border-gray-600"}`}
                  onClick={() => setCampaignType(campaignType === "event" ? "" : "event")}
                >
                  {campaignType === "event" && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3"><polyline points="20 6 9 17 4 12" /></svg>
                  )}
                </div>
                <div>
                  <span className="text-sm font-semibold text-gray-300">This is an event (no athlete list).</span>
                  <p className="text-[10px] text-gray-600">Content is imported at the campaign level instead of per-athlete.</p>
                </div>
              </label>

              {campaignType === "event" && (
                <div className="mt-3 pt-3 border-t border-gray-800">
                  <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Import event content from Drive</label>
                  <button
                    type="button"
                    onClick={() => setEventPickerOpen(true)}
                    className="px-4 py-2 rounded-lg text-xs font-black uppercase bg-[#D73F09] text-white hover:bg-[#ff5722] transition-colors"
                  >
                    Import from Drive folder
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Platform(s)</label>
                <input value={platform} onChange={(e) => setPlatform(e.target.value)}
                  className="w-full bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                  placeholder="Instagram" />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Content Type</label>
                <input value={contentType} onChange={(e) => setContentType(e.target.value)}
                  className="w-full bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                  placeholder="IG Feed, Reels" />
              </div>
            </div>

            {/* Tags */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Tags</label>
              <div className="flex flex-wrap gap-2 mb-2">
                {tags.map((t) => (
                  <span key={t} className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#D73F09]/15 text-[#D73F09] text-xs font-bold">
                    {t}
                    <button onClick={() => setTags(tags.filter((x) => x !== t))} className="hover:text-white">×</button>
                  </span>
                ))}
              </div>
              <div className="flex gap-2">
                <input value={tagInput} onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && tagInput.trim()) {
                      e.preventDefault();
                      setTags([...tags, tagInput.trim()]);
                      setTagInput("");
                    }
                  }}
                  className="flex-1 bg-[#111] border border-gray-800 rounded-lg px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-[#D73F09] focus:outline-none"
                  placeholder="Type a tag and press Enter" />
              </div>
            </div>

            {/* Section Toggles */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-3">Visible Sections</label>
              <div className="space-y-2">
                {SECTION_LABELS.map(({ key, label }) => (
                  <label key={key} className="flex items-center gap-3 cursor-pointer">
                    <div className={`w-5 h-5 rounded border-2 flex items-center justify-center ${visibleSections[key] !== false ? "bg-[#D73F09] border-[#D73F09]" : "border-gray-600"}`}
                      onClick={() => setVisibleSections((prev) => ({ ...prev, [key]: prev[key] === false ? true : false }))}>
                      {visibleSections[key] !== false && (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3"><polyline points="20 6 9 17 4 12" /></svg>
                      )}
                    </div>
                    <span className="text-sm font-semibold text-gray-300">{label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Campaign Metrics Preview */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-3">Campaign Metrics Preview</label>
              <p className="text-xs text-gray-500 mb-4">Click a box to hide it from the recap, or use the checkboxes. Changes save automatically.</p>
              <div className="flex flex-col lg:flex-row gap-6">
                {/* Left: mini preview */}
                <div className="flex-1 bg-black/40 border border-white/[0.15] rounded-xl p-4">
                  <div className="flex flex-wrap justify-center gap-2">
                    {HERO_METRICS.map((m) => {
                      const isHidden = hiddenHeroes.includes(m.key);
                      let value: string | number = "—";
                      if (m.key === "athlete_count") value = previewStats.athleteCount;
                      else if (m.key === "school_count") value = previewStats.schoolCount;
                      else if (m.key === "sport_count") value = previewStats.sportCount;
                      else if (m.key === "total_posts") value = previewStats.totalPosts;
                      else if (m.key === "combined_followers") value = fmt(previewStats.combinedFollowers);
                      else if (m.key === "total_impressions") value = fmt(previewStats.totalImpressions);
                      else if (m.key === "total_engagements") value = fmt(previewStats.totalEngagements);
                      else if (m.key === "ig_avg_engagement_rate") value = pct(previewStats.igAvgEngRate);
                      else if (m.key === "tiktok_avg_engagement_rate") value = pct(previewStats.tiktokAvgEngRate);
                      else if (m.key === "total_clicks") value = fmt(previewStats.clicks.link_clicks);
                      else if (m.key === "total_orders") value = fmt(previewStats.clicks.orders || previewStats.sales.conversions);
                      else if (m.key === "total_sales") value = dollar(previewStats.clicks.salesAmount || previewStats.sales.revenue);
                      return (
                        <button
                          key={m.key}
                          type="button"
                          onClick={() => setHiddenHeroes((prev) => prev.includes(m.key) ? prev.filter(k => k !== m.key) : [...prev, m.key])}
                          className={`transition-all text-center flex-1 min-w-[110px] max-w-[160px] rounded-lg p-3 border ${isHidden ? "bg-white/[0.02] border-white/[0.08] opacity-40" : "bg-white/[0.07] border-white/[0.15] hover:border-[#D73F09]/60"}`}
                          title={isHidden ? "Hidden on recap — click to show" : "Visible on recap — click to hide"}
                        >
                          <div className={`text-lg font-black mb-1 ${isHidden ? "text-gray-500 line-through" : "text-white"}`}>{value}</div>
                          <div className={`text-[9px] font-bold uppercase tracking-widest ${isHidden ? "text-gray-600 line-through" : "text-white/70"}`}>{m.label}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Right: checkbox list */}
                <div className="lg:w-64 space-y-2">
                  {HERO_METRICS.map(({ key, label }) => {
                    const isVisible = !hiddenHeroes.includes(key);
                    return (
                      <label key={key} className="flex items-center gap-3 cursor-pointer">
                        <div
                          className={`w-5 h-5 rounded border-2 flex items-center justify-center ${isVisible ? "bg-[#D73F09] border-[#D73F09]" : "border-gray-600"}`}
                          onClick={() => setHiddenHeroes((prev) => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key])}
                        >
                          {isVisible && (
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3"><polyline points="20 6 9 17 4 12" /></svg>
                          )}
                        </div>
                        <span className="text-sm font-semibold text-gray-300">{label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Platform Breakdown Preview */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-3">Platform Breakdown Preview</label>
              <p className="text-xs text-gray-500 mb-4">Click a card header to hide the whole card, or click any row to hide just that row from the recap. Changes save automatically.</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  {
                    key: "ig_feed",
                    label: "IG Feed",
                    hasData: previewStats.igFeedPosts > 0,
                    rows: [
                      { col: "ig_feed_post_url", label: "Total Posts", value: String(previewStats.igFeedPosts) },
                      { col: "ig_feed_impressions", label: "Impressions", value: fmt(previewStats.igFeed.impressions) },
                      { col: "ig_feed_likes", label: "Likes", value: fmt(previewStats.igFeed.likes) },
                      { col: "ig_feed_total", label: "Total Engagements", value: fmt(previewStats.igFeed.engagements) },
                    ],
                  },
                  {
                    key: "ig_reels",
                    label: "IG Reels",
                    hasData: previewStats.igReelPosts > 0,
                    rows: [
                      { col: "ig_reel_post_url", label: "Total Posts", value: String(previewStats.igReelPosts) },
                      { col: "ig_reel_views", label: "Views", value: fmt(previewStats.igReel.views) },
                      { col: "ig_reel_likes", label: "Likes", value: fmt(previewStats.igReel.likes) },
                      { col: "ig_reel_total", label: "Total Engagements", value: fmt(previewStats.igReel.engagements) },
                    ],
                  },
                  {
                    key: "ig_stories",
                    label: "IG Stories",
                    hasData: previewStats.igStory.count > 0 || previewStats.igStory.impressions > 0,
                    rows: [
                      { col: "ig_story_count", label: "Story Count", value: fmt(previewStats.igStory.count) },
                      { col: "ig_story_impressions", label: "Total Impressions", value: fmt(previewStats.igStory.impressions) },
                    ],
                  },
                  {
                    key: "tiktok",
                    label: "TikTok",
                    hasData: previewStats.tiktokPosts > 0,
                    rows: [
                      { col: "tiktok_post_url", label: "Total Posts", value: String(previewStats.tiktokPosts) },
                      { col: "tiktok_views", label: "Views", value: fmt(previewStats.tiktok.views) },
                      { col: "tiktok_likes", label: "Likes", value: fmt(previewStats.tiktok.likes) },
                      { col: "tiktok_total", label: "Total Engagements", value: fmt(previewStats.tiktok.engagements) },
                    ],
                  },
                ].map((card) => {
                  const cardHidden = hiddenPlatformCards.includes(card.key);
                  const hiddenCols = campaign?.settings?.hidden_columns || [];
                  const saveHiddenCols = async (newCols: string[]) => {
                    if (!campaign) return;
                    const newSettings = { ...campaign.settings, hidden_columns: newCols };
                    await supabase.from("campaign_recaps").update({ settings: newSettings }).eq("id", campaign.id);
                    setCampaign({ ...campaign, settings: newSettings });
                  };
                  return (
                    <div key={card.key} className={`rounded-xl border p-4 transition-all ${cardHidden ? "bg-black/20 border-white/[0.05] opacity-40" : "bg-black/40 border-white/[0.15]"}`}>
                      <div className="flex items-center justify-between mb-3">
                        <div className={`text-sm font-black uppercase tracking-wider ${cardHidden ? "text-gray-500 line-through" : "text-[#D73F09]"}`}>{card.label}</div>
                        <button
                          type="button"
                          onClick={() => setHiddenPlatformCards((prev) => prev.includes(card.key) ? prev.filter(k => k !== card.key) : [...prev, card.key])}
                          className={`text-[10px] px-2 py-0.5 rounded border ${cardHidden ? "border-status-bad/50 text-status-bad-ink bg-status-bad/20" : "border-gray-600 text-gray-400 hover:text-white"}`}
                        >
                          {cardHidden ? "Hidden" : "Visible"}
                        </button>
                      </div>
                      {!card.hasData ? (
                        <div className="text-xs text-gray-600 italic py-2">No data yet</div>
                      ) : (
                        <div className="space-y-0">
                          {card.rows.map((row) => {
                            const rowHidden = hiddenCols.includes(row.col);
                            return (
                              <button
                                key={row.col}
                                type="button"
                                onClick={() => {
                                  const next = rowHidden ? hiddenCols.filter((c: string) => c !== row.col) : [...hiddenCols, row.col];
                                  saveHiddenCols(next);
                                }}
                                disabled={cardHidden}
                                className={`w-full flex items-center justify-between py-2 border-b border-white/[0.08] last:border-0 transition-colors ${cardHidden ? "cursor-not-allowed" : "hover:bg-white/[0.03] cursor-pointer"}`}
                                title={cardHidden ? "Card is hidden" : rowHidden ? "Hidden on recap — click to show" : "Visible on recap — click to hide"}
                              >
                                <span className={`text-xs font-semibold ${rowHidden || cardHidden ? "text-gray-600 line-through" : "text-white/70"}`}>{row.label}</span>
                                <span className={`text-sm font-bold ${rowHidden || cardHidden ? "text-gray-600 line-through" : "text-white/90"}`}>{row.value}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="text-xs text-gray-500 italic">Changes are saved automatically</div>
          </div>
        )}

        {/* ── STEP 3: Select Posts ─────────────────────────── */}
        {step === 3 && (
          <div className="space-y-4">
            {/* Featured Athletes Section (Top 50 campaigns only) */}
            {campaignType === "top_50" && (
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="#D73F09"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>
                  <span className="text-sm font-black uppercase text-[#D73F09]">Featured Athletes</span>
                  <span className="text-xs text-gray-500">(click to toggle, drag to reorder)</span>
                </div>

                {/* Currently featured */}
                <div className="space-y-1 mb-3">
                  {athletes
                    .filter((a: any) => a.is_featured)
                    .sort((a: any, b: any) => (a.featured_order || 0) - (b.featured_order || 0))
                    .map((a: any, idx: number) => (
                      <div key={a.id} className="rounded-lg bg-[#D73F09]/10 border border-[#D73F09]/30 overflow-hidden">
                        <div className="flex items-center gap-3 p-3">
                          <span className="text-lg font-black text-[#D73F09] w-8 text-center">#{idx + 1}</span>
                          <SchoolBadge school={a.school} size={32} />
                          <div className="flex-1">
                            <div className="text-sm font-black uppercase">{a.name}</div>
                            <div className="text-xs text-gray-500">{a.school} · {a.sport}</div>
                          </div>
                          {/* Move up/down */}
                          <button
                            className="text-xs text-gray-400 hover:text-white px-2 py-1 rounded bg-white/5 hover:bg-white/10"
                            onClick={async () => {
                              if (idx === 0) return;
                              const featured = athletes.filter((x: any) => x.is_featured).sort((x: any, y: any) => (x.featured_order || 0) - (y.featured_order || 0));
                              const prev = featured[idx - 1];
                              await supabase.from("athletes").update({ featured_order: idx }).eq("id", a.id);
                              await supabase.from("athletes").update({ featured_order: idx + 1 }).eq("id", prev.id);
                              setAthletes((p: any[]) => p.map((x) => x.id === a.id ? { ...x, featured_order: idx } : x.id === prev.id ? { ...x, featured_order: idx + 1 } : x));
                            }}>
                            ▲
                          </button>
                          <button
                            className="text-xs text-gray-400 hover:text-white px-2 py-1 rounded bg-white/5 hover:bg-white/10"
                            onClick={async () => {
                              const featured = athletes.filter((x: any) => x.is_featured).sort((x: any, y: any) => (x.featured_order || 0) - (y.featured_order || 0));
                              if (idx >= featured.length - 1) return;
                              const next = featured[idx + 1];
                              await supabase.from("athletes").update({ featured_order: idx + 2 }).eq("id", a.id);
                              await supabase.from("athletes").update({ featured_order: idx + 1 }).eq("id", next.id);
                              setAthletes((p: any[]) => p.map((x) => x.id === a.id ? { ...x, featured_order: idx + 2 } : x.id === next.id ? { ...x, featured_order: idx + 1 } : x));
                            }}>
                            ▼
                          </button>
                          {/* Remove from featured */}
                          <button
                            className="text-xs text-status-bad-ink hover:text-status-bad-ink px-2 py-1 rounded bg-white/5 hover:bg-status-bad/10"
                            onClick={async () => {
                              await supabase.from("athletes").update({ is_featured: false, featured_order: 0 }).eq("id", a.id);
                              setAthletes((p: any[]) => p.map((x) => x.id === a.id ? { ...x, is_featured: false, featured_order: 0 } : x));
                            }}>
                            ✕ Remove
                          </button>
                        </div>

                        {/* Content upload zone for featured athletes */}
                        <div className="px-3 pb-3 pt-1 border-t border-[#D73F09]/15">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[#D73F09]/60">Featured Content</span>
                            <span className="text-[10px] text-gray-600">{(media[a.id] || []).length} files</span>
                          </div>
                          <div className="flex gap-2 items-center">
                            {(media[a.id] || []).map((m: Media) => {
                              const src = m.thumbnail_url || (m.type === "image" ? m.file_url : null);
                              return (
                                <div key={m.id} className="relative group/ft w-14 h-14 rounded-lg overflow-hidden border border-white/10 flex-shrink-0">
                                  {src ? (
                                    <img src={supabaseImageUrl(src, 100) ?? src} className="w-full h-full object-cover" alt="" />
                                  ) : (
                                    <div className="w-full h-full bg-[#1a1a1a] flex items-center justify-center">
                                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#888" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                                    </div>
                                  )}
                                  <button
                                    onClick={() => removeMedia(a.id, m.id)}
                                    className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-black/80 text-white text-[8px] flex items-center justify-center hover:bg-red-600 opacity-0 group-hover/ft:opacity-100 transition-opacity z-10"
                                  >×</button>
                                </div>
                              );
                            })}
                            <div
                              onClick={() => {
                                const input = document.createElement("input");
                                input.type = "file";
                                input.accept = "image/*,video/*,.heic,.heif";
                                input.multiple = true;
                                input.onchange = (ev) => handleFiles(a.id, (ev.target as HTMLInputElement).files);
                                input.click();
                              }}
                              onDrop={(e) => { e.preventDefault(); handleFiles(a.id, e.dataTransfer?.files); }}
                              onDragOver={(e) => e.preventDefault()}
                              className="w-14 h-14 rounded-lg border-2 border-dashed border-gray-700 hover:border-[#D73F09] flex items-center justify-center cursor-pointer transition-colors flex-shrink-0"
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#555" strokeWidth="1.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  {athletes.filter((a: any) => a.is_featured).length === 0 && (
                    <div className="text-xs text-gray-500 italic p-3">No featured athletes selected. Click the star on any athlete below to feature them.</div>
                  )}
                </div>
                <div className="h-px bg-gray-800 my-4" />
              </div>
            )}

            {/* All athletes list — drag the six-dot grip on the left of any
                row to reorder. The new order is saved as `sort_order` and
                drives the Content Gallery + Roster on the public recap. */}
            <DndContext
              sensors={dndSensors}
              collisionDetection={closestCenter}
              onDragEnd={handleAthletesDragEnd}
            >
              <SortableContext
                items={athletes.map((a) => a.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="space-y-1">
                  {athletes.map((a: any) => {
                    const on = selected.includes(a.id);
                    const isFeatured = campaignType === "top_50" && a.is_featured;
                    return (
                      <SortableAthleteRow
                        key={a.id}
                        athlete={a}
                        isSelected={on}
                        showFeaturedStar={campaignType === "top_50"}
                        isFeatured={isFeatured}
                        onToggleSelected={() =>
                          setSelected((prev) =>
                            on
                              ? prev.filter((x) => x !== a.id)
                              : [...prev, a.id],
                          )
                        }
                        onToggleFeatured={async () => {
                          const newFeatured = !a.is_featured;
                          const featuredCount = athletes.filter(
                            (x: any) => x.is_featured,
                          ).length;
                          const newOrder = newFeatured
                            ? featuredCount + 1
                            : 0;
                          await supabase
                            .from("athletes")
                            .update({
                              is_featured: newFeatured,
                              featured_order: newOrder,
                            })
                            .eq("id", a.id);
                          setAthletes((p: any[]) =>
                            p.map((x) =>
                              x.id === a.id
                                ? {
                                    ...x,
                                    is_featured: newFeatured,
                                    featured_order: newOrder,
                                  }
                                : x,
                            ),
                          );
                        }}
                      />
                    );
                  })}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        )}

        {/* ── STEP 4: Upload Content ──────────────────────── */}
        {step === 4 && (
          <div className="space-y-8">

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDriveImportOpen(true)}
                className="px-5 py-2.5 border border-gray-700 rounded-lg text-sm font-bold text-gray-300 hover:text-white hover:border-gray-500"
              >
                Import from Drive
              </button>
            </div>

            {/* Bulk Upload Drop Zone */}
            <div
              onDragEnter={(e) => { e.preventDefault(); bulkDragCounter.current++; setBulkDragging(true); }}
              onDragLeave={(e) => { e.preventDefault(); bulkDragCounter.current--; if (bulkDragCounter.current === 0) setBulkDragging(false); }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                bulkDragCounter.current = 0;
                setBulkDragging(false);
                handleBulkUpload(e.dataTransfer.files);
              }}
              onClick={() => {
                const input = document.createElement("input");
                input.type = "file";
                input.accept = "image/*,video/*,.heic,.heif";
                input.multiple = true;
                input.setAttribute("webkitdirectory", "");
                input.onchange = (ev) => handleBulkUpload((ev.target as HTMLInputElement).files);
                input.click();
              }}
              className={`border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all ${
                bulkDragging
                  ? "border-[#D73F09] bg-[#D73F09]/5"
                  : "border-gray-700 hover:border-gray-500"
              }`}
            >
              {bulkUploading ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-center gap-3">
                    <svg className="animate-spin h-5 w-5 text-[#D73F09]" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                    <span className="text-sm font-bold">Uploading {bulkProgress.done} / {bulkProgress.total}...</span>
                  </div>
                  <div className="w-64 mx-auto bg-gray-800 rounded-full h-2">
                    <div className="bg-[#D73F09] h-2 rounded-full transition-all" style={{ width: `${(bulkProgress.done / bulkProgress.total) * 100}%` }} />
                  </div>
                  <div className="text-xs text-gray-500">
                    <span className="text-status-ok font-bold">{bulkProgress.matched} matched</span>
                    {bulkProgress.unmatched.length > 0 && (
                      <span className="text-status-bad font-bold ml-3">{bulkProgress.unmatched.length} unmatched</span>
                    )}
                  </div>
                </div>
              ) : bulkProgress.total > 0 && !bulkUploading ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-center gap-2">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#10B981" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                    <span className="text-sm font-bold text-status-ok">
                      {bulkProgress.matched} of {bulkProgress.total} photos matched to athletes
                    </span>
                  </div>
                  {bulkProgress.unmatched.length > 0 && (
                    <div className="text-xs text-status-bad/70">
                      Unmatched: {bulkProgress.unmatched.slice(0, 5).join(", ")}{bulkProgress.unmatched.length > 5 ? ` +${bulkProgress.unmatched.length - 5} more` : ""}
                    </div>
                  )}
                  <div className="text-[10px] text-gray-600 mt-1">Drop more files to replace</div>
                </div>
              ) : (
                <>
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke={bulkDragging ? "#D73F09" : "#555"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="mx-auto mb-3">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="17 8 12 3 7 8" />
                    <line x1="12" y1="3" x2="12" y2="15" />
                  </svg>
                  <div className="text-sm font-bold text-gray-300 mb-1">Bulk Upload Content</div>
                  <div className="text-xs text-gray-500 mb-3">
                    Drop a folder of images &amp; videos or click to browse. Files are auto-matched to athletes by name.
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 text-[10px] text-gray-600">
                    <span className="px-2 py-1 rounded bg-gray-800/50">✓ &quot;firstname lastname.jpg&quot;</span>
                    <span className="px-2 py-1 rounded bg-gray-800/50">✓ &quot;lastname_firstname.png&quot;</span>
                    <span className="px-2 py-1 rounded bg-gray-800/50">✓ &quot;lastname.jpg&quot;</span>
                  </div>
                </>
              )}
            </div>

            {/* ── SECTION 1: TOP PERFORMERS (scaffold — ranking built in sub-step 2) ── */}
            <div>
              <div className="flex items-center gap-3 mb-1">
                <span className="w-6 h-6 rounded-full bg-[#D73F09] text-white text-[11px] font-black flex items-center justify-center flex-shrink-0">1</span>
                <h3 className="text-lg font-black uppercase tracking-wide">Top Performers</h3>
                <span className="text-[11px] text-gray-500 font-mono">Top 8</span>
                <button
                  type="button"
                  onClick={() => setTopPerfRank((r) => (r === "engagement" ? "impressions" : "engagement"))}
                  className="ml-auto text-[10px] font-bold uppercase tracking-wider text-gray-400 hover:text-white border border-gray-700 rounded-lg px-3 py-1.5 transition-colors"
                >
                  Ranked by: {topPerfRank === "engagement" ? "Engagement rate" : "Impressions"}
                </button>
              </div>
              <p className="text-xs text-gray-500 mb-4 ml-9">
                Your highest-performing posts — pick their cover first, they carry the recap.
              </p>
              {topPerformers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-gray-800 bg-[#0a0a0a] p-6 text-center">
                  <div className="text-xs text-gray-600">
                    No ranked posts yet — add engagement metrics on Step 1 and your top posts appear here.
                  </div>
                </div>
              ) : (
                <div className="flex gap-3 overflow-x-auto pb-2">
                  {topPerformerCards.map((c) => (
                    <div key={c.id} className="w-[150px] flex-shrink-0">
                      <div className="relative aspect-[3/4] rounded-xl overflow-hidden border border-white/10 bg-[#0f0f10]">
                        {c.coverSrc ? (
                          <img
                            src={supabaseImageUrl(c.coverSrc, 300) ?? c.coverSrc}
                            className="w-full h-full object-cover [image-rendering:-webkit-optimize-contrast]"
                            alt={c.name}
                            loading="lazy"
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img.src.includes("/render/image/public/")) {
                                img.src = img.src.replace("/render/image/public/", "/object/public/").split("?")[0];
                              }
                            }}
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[10px] font-bold uppercase tracking-wider text-gray-600 px-2 text-center">
                            No cover yet
                          </div>
                        )}
                        <span className="absolute top-2 left-2 text-[9px] font-black text-white bg-black/70 border border-white/20 rounded px-1.5 py-0.5">#{c.rank}</span>
                        <span className="absolute top-2 right-2 text-[10px] font-black text-white bg-[#D73F09]/90 rounded px-1.5 py-0.5">{c.metric}</span>
                        <div className="absolute inset-x-0 bottom-0 p-2 pt-6 bg-gradient-to-t from-ground/85 to-transparent">
                          <div className="text-xs font-black uppercase tracking-wide text-white truncate">{c.name}</div>
                          <div className="text-[8px] font-bold uppercase tracking-wider text-gray-300 truncate">
                            {c.sub}{c.isCollab ? " · Collab" : ""}
                          </div>
                        </div>
                      </div>
                      <div className="mt-2">
                        {c.coverSrc ? (
                          <div className="text-[10px] font-bold uppercase tracking-wider text-status-ok-ink bg-status-ok/10 border border-status-ok/25 rounded-lg py-1.5 text-center">
                            ✓ Cover set
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              // No content yet → open this athlete's Drive picker
                              // directly, in cover mode (first imported image becomes
                              // the cover). Only scroll when a cover already
                              // exists — the button only shows when it doesn't, so
                              // in practice a solo "Pick cover" always opens Drive.
                              const scrollToCard = () => {
                                const el = document.getElementById(c.isCollab ? `upload-collab-${c.id}` : `upload-athlete-${c.id}`);
                                el?.scrollIntoView({ behavior: "smooth", block: "center" });
                              };
                              if (c.coverSrc) {
                                scrollToCard();
                                return;
                              }
                              if (c.isCollab) {
                                const cd = collabCardData.find((d) => d.group.id === c.id);
                                if (cd?.container) openCollabDrive(cd.group, cd.container.driveFolderId);
                                else scrollToCard(); // no linked Drive folder — nowhere to import from
                                return;
                              }
                              const athlete = athletes.find((a) => a.id === c.id);
                              if (!athlete) { scrollToCard(); return; }
                              pickFromBulkDrive(athlete.id, true);
                            }}
                            className="w-full text-[10px] font-bold uppercase tracking-wider text-white bg-[#D73F09] hover:bg-[#ff5722] rounded-lg py-1.5 transition-colors"
                          >
                            Pick cover
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Collab Posts, empty. Rendered rather than hidden so step 4 never
                reads 1 then 3 — the gap in the numbering is what made the step
                look broken. Grey badge, not orange: nothing here is outstanding.
                The populated block below is untouched. */}
            {collabCardData.length === 0 && (
              <div>
                <div className="flex items-center gap-3 mb-1">
                  <span className="w-6 h-6 rounded-full bg-gray-700 text-gray-300 text-[11px] font-black flex items-center justify-center flex-shrink-0">2</span>
                  <h3 className="text-lg font-black uppercase tracking-wide text-gray-500">Collab Posts</h3>
                  <span className="text-[11px] text-gray-500 font-mono">None on this campaign</span>
                </div>
                <p className="text-xs text-gray-600 ml-9">
                  Posts shared by several athletes at once are auto-detected from the tracker. This campaign has none.
                </p>
              </div>
            )}

            {/* ── SECTION 2: COLLAB POSTS — one card per TEAM (athlete set). The
                per-platform collab groups are consolidated (consolidateCollabGroups)
                into a single card whose `items` union every platform's media and
                whose platforms show as pooled/solo tags; adds/removes act on the
                merged (canonical) group. Each card sources assets from the team's
                Drive folder via the matching collab_containers row. A team whose
                athlete set has no container renders a disabled "Drive folder not
                linked" state with no upload action. ── */}
            {collabCardData.length > 0 && (
              <div>
                <div className="flex items-center gap-3 mb-1">
                  <span className="w-6 h-6 rounded-full bg-[#D73F09] text-white text-[11px] font-black flex items-center justify-center flex-shrink-0">2</span>
                  <h3 className="text-lg font-black uppercase tracking-wide">Collab Posts</h3>
                  <span className="text-[11px] text-gray-500 font-mono">
                    {collabCardData.length} team{collabCardData.length === 1 ? "" : "s"}
                  </span>
                  <span className="ml-auto text-[11px] text-gray-500 font-bold">
                    {collabCardData.filter((c) => c.items.length > 0).length} / {collabCardData.length} with content
                  </span>
                </div>
                <p className="text-xs text-gray-500 mb-4 ml-9">
                  Posts shared by several athletes at once — auto-detected from the tracker, handled as one.
                </p>
                {(() => {
                  // Non-blocking: a team card only shows team content now (no
                  // more borrowing a teammate's solo shots), so an empty card
                  // simply stays off the recap until a team shot is imported.
                  const missing = collabCardData.filter((c) => !c.items.some((m) => m.type === "image"));
                  if (missing.length === 0) return null;
                  return (
                    <div className="ml-9 mb-4 rounded-lg border border-status-warn/40 bg-status-warn/10 px-3 py-2 text-xs text-status-warn">
                      <span className="font-bold">Needs a team shot:</span>{" "}
                      {missing.map((c) => c.teamName).join(", ")}. Import a team photo onto each card for its cover. A card with no content stays off the recap.
                    </div>
                  );
                })()}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {collabCardData.map(({ group, container, teamName, items }) => {
                    const crestSchool = athletes.find((a) => a.id === group.athleteIds[0])?.school || teamName;
                    return (
                      <div key={group.id} id={`upload-collab-${group.id}`}>
                        <TeamCollabCard
                          teamName={teamName}
                          platformLabel={group.platformLabel}
                          crestLabel={crestInitials(crestSchool)}
                          platformTags={collabPlatformTags(group)}
                          participantNames={group.athleteNames}
                          items={items}
                          driveLinked={!!container}
                          onAddFromDrive={container ? () => openCollabDrive(group, container.driveFolderId) : undefined}
                          onUpload={() => {
                            const input = document.createElement("input");
                            input.type = "file";
                            input.accept = "image/*,video/*,.heic,.heif";
                            input.multiple = true;
                            input.onchange = (ev) => handleCollabFiles(group.id, (ev.target as HTMLInputElement).files);
                            input.click();
                          }}
                          onRemoveMedia={(mediaId) => removeMedia(group.id, mediaId)}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ── SECTION 3: CONTENT GALLERY (existing per-athlete cover grid) ── */}
            <div>
              <div className="flex items-center gap-3 mb-1">
                <span className="w-6 h-6 rounded-full bg-[#D73F09] text-white text-[11px] font-black flex items-center justify-center flex-shrink-0">3</span>
                <h3 className="text-lg font-black uppercase tracking-wide">Content Gallery</h3>
                <span className="text-[11px] text-gray-500 font-mono">
                  {coverPhotoAthletes.length} athlete{coverPhotoAthletes.length === 1 ? "" : "s"}
                </span>
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-[11px] text-gray-500 font-bold">
                    {coverPhotoAthletes.filter((a) => (media[a.id]?.length ?? 0) > 0).length} / {coverPhotoAthletes.length} with content
                  </span>
                  <button
                    type="button"
                    onClick={() => setDriveImportOpen(true)}
                    className="text-[10px] font-bold uppercase tracking-wider text-[#D73F09] hover:text-[#ff5722] border border-[#D73F09]/40 rounded-lg px-3 py-1.5 transition-colors"
                  >
                    Bulk select content
                  </button>
                  {/* Grid/List toggle */}
                  <div className="flex rounded-lg border border-gray-700 overflow-hidden">
                    {(["grid", "list"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setGalleryView(v)}
                        className={`px-2.5 py-1 text-[10px] font-bold uppercase transition-colors ${galleryView === v ? "bg-white/10 text-white" : "text-gray-500 hover:text-gray-300"}`}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <p className="text-xs text-gray-500 mb-4 ml-9">
                Everyone else's content, by athlete. Import, arrange, and set covers here.
              </p>
              {galleryView === "grid" ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 gap-2">
                {coverPhotoAthletes.map((a) => {
                  const items = media[a.id] || [];
                  // Always use the first image as cover (not video)
                  const firstImage = items.find((m) => m.type === "image" || m.type !== "video");
                  const cover = firstImage || items[0];
                  const coverSrc = cover?.type !== "video" ? cover?.file_url : cover?.thumbnail_url;
                  // Video-only athlete with no cover frame yet — offer the scrubber.
                  const videoNeedingFrame = !coverSrc ? items.find((m) => m.type === "video" && m.file_url) : undefined;

                  return (
                    <div key={a.id} id={`upload-athlete-${a.id}`} className="group relative scroll-mt-24">
                      <div
                        onClick={() => {
                          if (coverSrc) fileRefs.current[a.id]?.click();
                          else if (videoNeedingFrame) pickFromBulkDrive(a.id, true);
                          else pickFromBulkDrive(a.id, false);
                        }}
                        onDrop={(e) => { e.preventDefault(); handleFiles(a.id, e.dataTransfer?.files); }}
                        onDragOver={(e) => e.preventDefault()}
                        title={coverSrc ? "Add more content" : videoNeedingFrame ? "Grab a cover photo from Drive (or use a video frame)" : "Select content from this athlete's Drive folder"}
                        className={`aspect-[3/4] rounded-lg overflow-hidden cursor-pointer border-2 transition-all ${
                          coverSrc
                            ? "border-transparent hover:border-[#D73F09]"
                            : "border-dashed border-gray-700 hover:border-gray-500 bg-[#0a0a0a]"
                        }`}
                      >
                        {coverSrc ? (
                          <img
                            src={supabaseImageUrl(coverSrc, 600) ?? coverSrc}
                            className="w-full h-full object-cover [image-rendering:-webkit-optimize-contrast]"
                            alt={a.name}
                            loading="lazy"
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img.src.includes("/render/image/public/")) {
                                img.src = img.src.replace("/render/image/public/", "/object/public/").split("?")[0];
                              }
                            }}
                          />
                        ) : videoNeedingFrame ? (
                          <div className="relative w-full h-full bg-black">
                            <video
                              src={videoNeedingFrame.file_url ?? undefined}
                              muted
                              playsInline
                              preload="metadata"
                              className="w-full h-full object-cover"
                            />
                            <div className="absolute inset-0 bg-black/45 flex flex-col items-center justify-center gap-1">
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
                              <span className="text-[8px] font-bold uppercase tracking-wider text-white text-center leading-tight">Pick cover</span>
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); setFrameTarget({ bucketKey: a.id, kind: "solo", media: videoNeedingFrame }); }}
                                className="mt-0.5 text-[7px] font-bold uppercase tracking-wider text-white/70 underline hover:text-white"
                              >
                                use a frame
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 px-1">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#666" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                            </svg>
                            <span className="text-[8px] font-bold uppercase tracking-wider text-gray-500 text-center leading-tight">Select content</span>
                          </div>
                        )}
                        <input ref={(el: HTMLInputElement | null) => { fileRefs.current[a.id] = el; }}
                          type="file" accept="image/*,video/*,.heic,.heif" multiple
                          onChange={(e) => handleFiles(a.id, e.target.files)} className="hidden" />
                      </div>

                      {/* Remove button on hover */}
                      {coverSrc && (
                        <button
                          onClick={(e) => { e.stopPropagation(); if (cover) removeMedia(a.id, cover.id); }}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/70 text-white text-[10px] flex items-center justify-center hover:bg-red-600 opacity-0 group-hover:opacity-100 transition-opacity z-10"
                        >×</button>
                      )}

                      {/* Thumbnail carousel */}
                      <div className="flex gap-0.5 mt-1 overflow-x-auto scrollbar-none">
                        {items.map((m, idx) => {
                          const thumbSrc = m.thumbnail_url || (m.type !== "video" ? m.file_url : null);
                          const isCover = idx === 0;
                          return (
                            <div key={m.id} className="relative flex-shrink-0 group/thumb">
                              <div
                                onClick={(e) => { e.stopPropagation(); if (!isCover) setCoverPhoto(a.id, m.id); }}
                                title={isCover ? "Cover photo" : "Click to set as cover"}
                                className={`w-9 h-9 rounded overflow-hidden border-2 cursor-pointer transition-all ${
                                  isCover
                                    ? "border-[#D73F09] ring-1 ring-[#D73F09]/40"
                                    : m.type === "video"
                                    ? "border-purple-500/50 hover:border-purple-400"
                                    : "border-gray-700 hover:border-[#D73F09]/60"
                                }`}
                              >
                                {thumbSrc ? (
                                  <img
                                    src={supabaseImageUrl(thumbSrc, 100) ?? thumbSrc}
                                    className="w-full h-full object-cover [image-rendering:-webkit-optimize-contrast]"
                                    alt=""
                                    loading="lazy"
                                    onError={(e) => {
                                      const img = e.currentTarget;
                                      if (img.src.includes("/render/image/public/")) {
                                        img.src = img.src.replace("/render/image/public/", "/object/public/").split("?")[0];
                                      }
                                    }}
                                  />
                                ) : (
                                  <div className="w-full h-full bg-[#1a1a1a] flex items-center justify-center">
                                    <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="#888" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                                  </div>
                                )}
                              </div>
                              {/* Cover star badge */}
                              {isCover && (
                                <div className="absolute -top-1 -left-1 w-3.5 h-3.5 rounded-full bg-[#D73F09] flex items-center justify-center z-10">
                                  <svg width="7" height="7" viewBox="0 0 24 24" fill="white" stroke="none"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
                                </div>
                              )}
                              {/* Video play button overlay */}
                              {m.type === "video" && (
                                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                  <div className="w-4 h-4 rounded-full bg-black/60 flex items-center justify-center">
                                    <svg width="7" height="7" viewBox="0 0 24 24" fill="white" stroke="none"><polygon points="8 5 19 12 8 19 8 5"/></svg>
                                  </div>
                                </div>
                              )}
                              <button
                                onClick={(e) => { e.stopPropagation(); removeMedia(a.id, m.id); }}
                                className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-black/80 text-white text-[7px] flex items-center justify-center hover:bg-red-600 opacity-0 group-hover/thumb:opacity-100 transition-opacity z-10"
                              >×</button>
                            </div>
                          );
                        })}
                        {/* Add photo button */}
                        <div
                          className="flex-shrink-0 w-7 h-7 rounded border border-dashed border-gray-600 hover:border-[#D73F09] flex items-center justify-center cursor-pointer transition-colors"
                          onClick={(e) => { e.stopPropagation(); fileRefs.current[a.id]?.click(); }}
                        >
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#666" strokeWidth="2" strokeLinecap="round">
                            <line x1="12" y1="5" x2="12" y2="19" />
                            <line x1="5" y1="12" x2="19" y2="12" />
                          </svg>
                        </div>
                        {/* Pick files from this athlete's own Drive folder (isolated, not under
                            the campaign parent — campaign-level DrivePicker can't reach it). */}
                        <div
                          className="flex-shrink-0 w-7 h-7 rounded border border-gray-700 hover:border-[#D73F09] flex items-center justify-center cursor-pointer transition-colors"
                          onClick={(e) => { e.stopPropagation(); pickFromBulkDrive(a.id, false); }}
                          title="Import from a Drive folder"
                        >
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#888" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                          </svg>
                        </div>
                      </div>

                      <div className="mt-1.5 px-0.5">
                        <div className="text-[10px] font-bold uppercase truncate text-gray-300">{a.name}</div>
                        <div className="text-[9px] text-gray-600 truncate">{a.school}</div>
                      </div>
                      {campaign?.admin_campaign_id && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setTier3PickerAthlete(a); }}
                          className="mt-1 w-full px-2 py-1 border border-gray-700 rounded text-[9px] font-bold text-gray-400 hover:text-white hover:border-gray-500 transition-colors flex items-center justify-center gap-1"
                        >
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                            <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                          </svg>
                          Submissions
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              ) : (
              <div className="space-y-1.5">
                {coverPhotoAthletes.map((a) => {
                  const items = media[a.id] || [];
                  const firstImage = items.find((m) => m.type === "image" || m.type !== "video");
                  const cover = firstImage || items[0];
                  const coverSrc = cover ? (cover.type !== "video" ? cover.file_url : cover.thumbnail_url) : null;
                  const videoNeedingFrame = !coverSrc ? items.find((m) => m.type === "video" && m.file_url) : undefined;
                  return (
                    <div key={a.id} id={`upload-athlete-${a.id}`} className="flex items-center gap-3 rounded-lg border border-gray-800 bg-[#0a0a0a] p-2 scroll-mt-24">
                      <div className="w-10 h-12 rounded overflow-hidden border border-white/10 flex-shrink-0 bg-[#111]">
                        {coverSrc ? (
                          <img src={supabaseImageUrl(coverSrc, 100) ?? coverSrc} className="w-full h-full object-cover" alt="" loading="lazy" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[7px] uppercase text-gray-600">None</div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold uppercase truncate text-gray-200">{a.name}</div>
                        <div className="text-[9px] text-gray-500 truncate">{a.school} · {items.length} file{items.length === 1 ? "" : "s"}</div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {items.length === 0 ? (
                          <button type="button" onClick={() => pickFromBulkDrive(a.id, false)} className="text-[9px] font-bold uppercase tracking-wider text-[#D73F09] hover:text-[#ff5722] px-2 py-1">
                            Select content
                          </button>
                        ) : (
                          <>
                            {items.slice(0, 4).map((m) => {
                              const t = m.thumbnail_url || (m.type !== "video" ? m.file_url : null);
                              return (
                                <div key={m.id} className="relative group/lr w-8 h-8 rounded overflow-hidden border border-gray-700 flex-shrink-0">
                                  {t ? (
                                    <img src={supabaseImageUrl(t, 80) ?? t} className="w-full h-full object-cover" alt="" loading="lazy" />
                                  ) : (
                                    <div className="w-full h-full bg-[#1a1a1a]" />
                                  )}
                                  <button type="button" onClick={() => removeMedia(a.id, m.id)} className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-black/80 text-white text-[7px] flex items-center justify-center hover:bg-red-600 opacity-0 group-hover/lr:opacity-100 transition-opacity">×</button>
                                </div>
                              );
                            })}
                            {items.length > 4 && <span className="text-[9px] text-gray-500 font-bold">+{items.length - 4}</span>}
                          </>
                        )}
                        {videoNeedingFrame && (
                          <>
                            <button type="button" onClick={() => pickFromBulkDrive(a.id, true)} className="text-[9px] font-bold uppercase tracking-wider text-[#D73F09] hover:text-[#ff5722] px-1.5 py-1">
                              Pick cover
                            </button>
                            <button type="button" onClick={() => setFrameTarget({ bucketKey: a.id, kind: "solo", media: videoNeedingFrame })} className="text-[9px] font-bold uppercase tracking-wider text-gray-400 hover:text-white px-1.5 py-1">
                              Frame
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const input = document.createElement("input");
                            input.type = "file";
                            input.accept = "image/*,video/*,.heic,.heif";
                            input.multiple = true;
                            input.onchange = (ev) => handleFiles(a.id, (ev.target as HTMLInputElement).files);
                            input.click();
                          }}
                          className="text-[9px] font-bold uppercase tracking-wider text-gray-400 hover:text-white px-1.5 py-1"
                        >
                          Upload
                        </button>
                        <button type="button" onClick={() => pickFromBulkDrive(a.id, false)} className="text-[9px] font-bold uppercase tracking-wider text-gray-400 hover:text-white px-1.5 py-1">
                          Drive
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              )}
            </div>

            <DrivePicker
              isOpen={driveImportOpen}
              onClose={() => { setDriveImportOpen(false); setCollabSlotDest(null); setDrivePreselect(null); }}
              folderId={campaign?.drive_folder_id}
              recapId={id}
              onFolderConnected={handleFolderConnected}
              athletes={selectedAthletes.map((a) => ({ id: a.id, name: a.name, school: a.school, sport: a.sport }))}
              onImport={handleDriveImport}
              onImportToCollab={handleImportToCollab}
              initialDestination={collabSlotDest ? { driveFolderId: collabSlotDest.driveFolderId, slot: collabSlotDest.slot } : null}
              alreadyImportedFileIds={importedDriveIds}
              initialAthleteId={drivePreselect?.athleteId ?? null}
              onNoFolderMatch={handleNoFolderMatch}
            />

            {tier3PickerAthlete && campaign?.admin_campaign_id && (
              <Tier3Picker
                recapId={id}
                brandCampaignId={campaign.admin_campaign_id}
                athleteId={tier3PickerAthlete.id}
                athleteName={tier3PickerAthlete.name}
                onClose={() => setTier3PickerAthlete(null)}
                onImported={(newMedia) => {
                  setMedia((prev) => ({
                    ...prev,
                    [tier3PickerAthlete.id]: [...(prev[tier3PickerAthlete.id] || []), newMedia],
                  }));
                }}
              />
            )}

            {driveFolderAthlete && (
              <AthleteDriveFolderPicker
                isOpen={!!driveFolderAthlete}
                recapId={id}
                athleteId={driveFolderAthlete.id}
                athleteName={driveFolderAthlete.name}
                onClose={() => { setDriveFolderAthlete(null); setDriveCoverIntent(false); }}
                onImported={(newMedia) => {
                  const bucketId = driveFolderAthlete.id;
                  const asCover = driveCoverIntent;
                  setMedia((prev) => {
                    const merged = [...(prev[bucketId] || []), ...newMedia];
                    // Opened via "Pick cover": promote the first imported image to
                    // cover (reorder to front + persist sort_order/thumbnail).
                    if (asCover) {
                      const firstImg = newMedia.find((m) => m.type !== "video");
                      const r = firstImg ? reorderForCover(merged, firstImg.id) : null;
                      if (r) {
                        void persistCoverOrder(r.newItems, r.video, r.target.file_url);
                        return { ...prev, [bucketId]: r.newItems };
                      }
                    }
                    return { ...prev, [bucketId]: merged };
                  });
                }}
              />
            )}
          </div>
        )}
      </div>

      {/* Footer nav */}
      <div className="fixed bottom-0 left-0 right-0 px-4 sm:px-8 py-4 border-t border-gray-800 bg-black/95 backdrop-blur-xl flex justify-between items-center gap-2 sm:gap-3">
        <button
          onClick={async () => { if (isDirty) await handleSave(); setStep(Math.max(1, step - 1)); }}
          disabled={step === 1 || savingInfo}
          title={step === 1 ? "You are on the first step" : undefined}
          className="px-3 sm:px-5 py-2 border border-gray-700 rounded-lg text-sm font-bold disabled:opacity-30 shrink-0 whitespace-nowrap">← Back</button>

        {/* Centre status — hidden on the narrowest screens so three buttons never overflow */}
        <div className="hidden sm:flex flex-1 min-w-0 items-center justify-center gap-2 overflow-hidden text-xs">
          {republishFlash ? (
            <span className="text-status-ok font-bold whitespace-nowrap">Live page updated</span>
          ) : isDirty ? (
            <span className="flex items-center gap-1.5 text-status-warn font-bold whitespace-nowrap">
              <span className="w-1.5 h-1.5 rounded-full bg-status-warn" />Unsaved changes
            </span>
          ) : savingInfo ? (
            <span className="text-gray-400 whitespace-nowrap">Saving…</span>
          ) : lastSavedAt ? (
            <span className="text-gray-500 whitespace-nowrap">Saved {lastSavedAt}</span>
          ) : null}
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            onClick={handleSave}
            disabled={!isDirty || savingInfo}
            title={!isDirty && !savingInfo ? "Nothing to save — all changes are already stored" : undefined}
            className="px-3 sm:px-5 py-2 border border-gray-600 rounded-lg text-sm font-bold disabled:opacity-30 hover:border-gray-400 transition-colors whitespace-nowrap">
            {savingInfo ? "Saving…" : justSaved ? "Saved" : "Save"}
          </button>
          {/* Rendered on drafts too, disabled and explained. Hiding it left the
              footer silently rearranging itself between drafts and published
              recaps with no way to learn why the control was missing. */}
          {/* Republish warns, it never blocks. The recap is already live: holding
              the button hostage to an open issue does not protect the client from
              a broken state they can already see, it only strands unrelated
              fixes. Someone correcting a typo must not have to resolve a missing
              cover first while the typo stays live. Publish (draft → live) is
              still gated, on the preview screen. */}
          {campaign.published && issues.length > 0 && (
            <span
              title={issuesTooltip}
              className="text-[10px] font-bold uppercase tracking-wider text-[#D73F09] whitespace-nowrap"
            >
              ⚠ {issues.length}
              <span className="hidden sm:inline"> left</span>
            </span>
          )}
          <button
            onClick={handleRepublish}
            disabled={!campaign.published || republishing || savingInfo}
            title={
              !campaign.published
                ? "Available once the recap has been published"
                : issues.length > 0
                  ? issuesTooltip
                  : undefined
            }
            className="px-3 sm:px-5 py-2 bg-[#D73F09] rounded-lg text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap">
            {republishing ? "Publishing…" : "Republish"}
          </button>
          {step < 4 ? (
            <button
              onClick={async () => { if (isDirty) await handleSave(); setStep(step + 1); }}
              disabled={(step === 3 && selected.length === 0) || savingInfo}
              title={step === 3 && selected.length === 0 ? "Tick at least one athlete first" : undefined}
              className="px-3 sm:px-5 py-2 bg-[#D73F09] rounded-lg text-sm font-bold disabled:opacity-30 disabled:cursor-not-allowed whitespace-nowrap">Next →</button>
          ) : (
            <button
              onClick={async () => { if (isDirty) await handleSave(); await handlePreviewClick(); }}
              disabled={savingInfo}
              className="px-3 sm:px-6 py-2 bg-[#D73F09] rounded-lg text-sm font-bold disabled:opacity-30 whitespace-nowrap">Preview Recap →</button>
          )}
        </div>
      </div>

      {/* Campaign-level event content import — top-level so it mounts on any step (button is in step 2) */}
      {campaign && (
        <AthleteDriveFolderPicker
          isOpen={eventPickerOpen}
          recapId={campaign.id}
          eventImport
          athleteName="this event"
          onClose={() => setEventPickerOpen(false)}
          onImported={() => {}}
        />
      )}
    </div>
  );
}

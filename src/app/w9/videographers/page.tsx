// src/app/w9/videographers/page.tsx — public videographer W-9 page.
// Uploads go to /api/w9 → the yearly "<year> W-9s" folders and the
// "Videographers <year>" tab of the W-9 Submissions Log.

import type { Metadata } from "next";
import W9Page from "../W9Page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Videographer W-9 · Postgame",
  description: "Upload your signed W-9 so Postgame can pay you.",
  // A tax form is not a page we want indexed or shared into search results.
  robots: { index: false, follow: false },
};

export default function VideographerW9Page() {
  return <W9Page audience="videographer" />;
}

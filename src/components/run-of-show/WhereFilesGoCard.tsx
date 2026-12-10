import Image from "next/image";

// Where each kind of file goes, with the service's logo so crew can spot it
// fast: deliverables to the location's Google Drive folder, raw footage to
// its Frame.io folder. Each row shows only when its link is set.

const DRIVE_LOGO_SRC = "/logos/google-drive.svg";
const FRAMEIO_ICON_SRC = "/logos/frameio-icon.png";

function FileRow({
  logoSrc,
  logoAlt,
  title,
  detail,
  href,
  button,
}: {
  logoSrc: string;
  logoAlt: string;
  title: string;
  detail: string;
  href: string;
  button: string;
}) {
  return (
    <div className="px-5 py-4">
      <div className="flex items-center gap-3.5">
        <span className="flex-none w-12 h-12 rounded-xl border border-gray-200 bg-white flex items-center justify-center">
          <Image src={logoSrc} alt={logoAlt} width={28} height={28} className="w-7 h-7 object-contain" />
        </span>
        <div className="min-w-0">
          <div className="text-base font-black text-gray-900">{title}</div>
          <div className="text-[13px] text-gray-500 mt-0.5">{detail}</div>
        </div>
      </div>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-3 block w-full rounded-lg bg-[#D73F09] text-white text-sm font-bold text-center py-3"
      >
        {button}
      </a>
    </div>
  );
}

function UploadLinksRow({
  videoUrl,
  photosUrl,
}: {
  videoUrl: string | null;
  photosUrl: string | null;
}) {
  const buttons = [
    videoUrl && { href: videoUrl, label: "Upload Video →" },
    photosUrl && { href: photosUrl, label: "Upload Photos →" },
  ].filter(Boolean) as { href: string; label: string }[];
  return (
    <div className="px-5 py-4">
      <div className="flex items-center gap-3.5">
        <span className="flex-none w-12 h-12 rounded-xl border border-gray-200 bg-white flex items-center justify-center">
          <Image src={FRAMEIO_ICON_SRC} alt="Frame.io" width={28} height={28} className="w-7 h-7 object-contain" />
        </span>
        <div className="min-w-0">
          <div className="text-base font-black text-gray-900">Raw Footage → Frame.io</div>
          <div className="text-[13px] text-gray-500 mt-0.5">
            All raw video + photos. No login needed. Due within 48 hrs.
          </div>
        </div>
      </div>
      <div className={`mt-3 grid gap-2 ${buttons.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
        {buttons.map((b) => (
          <a
            key={b.href}
            href={b.href}
            target="_blank"
            rel="noopener noreferrer"
            className="block w-full rounded-lg bg-[#D73F09] text-white text-sm font-bold text-center py-3"
          >
            {b.label}
          </a>
        ))}
      </div>
    </div>
  );
}

export function WhereFilesGoCard({
  driveUrl,
  frameioUrl,
  videoUploadUrl = null,
  photosUploadUrl = null,
  city,
}: {
  driveUrl: string | null;
  frameioUrl: string | null;
  // Frame.io upload links (no login). When either is set they replace the
  // "Open Frame.io Folder" button.
  videoUploadUrl?: string | null;
  photosUploadUrl?: string | null;
  city: string;
}) {
  const hasUploadLinks = Boolean(videoUploadUrl || photosUploadUrl);
  if (!driveUrl && !frameioUrl && !hasUploadLinks) return null;
  return (
    <section
      aria-labelledby="ros-where-files-go-title"
      className="bg-white border-2 border-[#D73F09] rounded-xl overflow-hidden mb-10"
    >
      <div className="px-5 py-3 border-b border-gray-200 bg-[#fbeee8]">
        <h2
          id="ros-where-files-go-title"
          className="font-bold text-sm uppercase tracking-[1.5px] text-[#D73F09]"
        >
          Where Files Go
        </h2>
      </div>
      <div className="divide-y divide-gray-100">
        {driveUrl && (
          <FileRow
            logoSrc={DRIVE_LOGO_SRC}
            logoAlt="Google Drive"
            title="Deliverables → Google Drive"
            detail="Photo selects + media melts. Due 2 hrs after wrap."
            href={driveUrl}
            button={`Open ${city} Drive Folder →`}
          />
        )}
        {hasUploadLinks ? (
          <UploadLinksRow videoUrl={videoUploadUrl} photosUrl={photosUploadUrl} />
        ) : frameioUrl && (
          <FileRow
            logoSrc={FRAMEIO_ICON_SRC}
            logoAlt="Frame.io"
            title="Raw Footage → Frame.io"
            detail="All raw video. Due within 48 hrs."
            href={frameioUrl}
            button={`Open ${city} Frame.io Folder →`}
          />
        )}
      </div>
    </section>
  );
}

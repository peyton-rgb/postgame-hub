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

export function WhereFilesGoCard({
  driveUrl,
  frameioUrl,
  city,
}: {
  driveUrl: string | null;
  frameioUrl: string | null;
  city: string;
}) {
  if (!driveUrl && !frameioUrl) return null;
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
        {frameioUrl && (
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

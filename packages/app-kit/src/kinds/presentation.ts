const PRESENTATIONS = [
  { format: "pdf", mime: "application/pdf", label: "PDF" },
  { format: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", label: "PPTX" },
  { format: "ppt", mime: "application/vnd.ms-powerpoint", label: "PPT" },
  { format: "key", mime: "application/vnd.apple.keynote", label: "Keynote" },
  { format: "gslides", mime: "application/vnd.google-apps.presentation", label: "Google Slides" },
] as const;

export type PresentationFormat = (typeof PRESENTATIONS)[number]["format"];
export type PresentationProvider = "google-slides" | "gamma" | "keynote";

export const PRESENTATION_ACCEPT = PRESENTATIONS.map(({ format, mime }) => "." + format + "," + mime).join(",");
export const SLIDE_FILE_ACCEPT = PRESENTATIONS.filter((p) => p.format !== "gslides")
  .map(({ format, mime }) => "." + format + "," + mime)
  .join(",");

export function presentationFile(file: { readonly name?: string; readonly type?: string }): PresentationFormat | undefined {
  const name = file.name?.trim().toLowerCase();
  const type = file.type?.split(";", 1)[0]?.trim().toLowerCase();
  return (
    PRESENTATIONS.find((p) => name?.endsWith("." + p.format))?.format ??
    PRESENTATIONS.find((p) => type === p.mime)?.format ??
    (type === "application/x-iwork-keynote-sffkey" || type === "application/x-iwork-keynote-sffkey-template" ? "key" : undefined)
  );
}
export const presentationMime = (format: PresentationFormat) =>
  PRESENTATIONS.find((p) => p.format === format)?.mime ?? "application/octet-stream";
export const presentationLabel = (format: PresentationFormat) => PRESENTATIONS.find((p) => p.format === format)?.label ?? "";

const googlePath = /^\/presentation\/(?:u\/\d+\/)?d\/((?:e\/)?[\w-]+)(?:\/|$)/;

export function presentationLink(value: string): PresentationProvider | undefined {
  if (value.length > 2000) return;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return;
  if (u.hostname === "docs.google.com" && googlePath.test(u.pathname)) return "google-slides";
  if ((u.hostname === "gamma.app" || u.hostname === "www.gamma.app") && /^\/(?:docs|embed|public|present)\/[\w%-]+\/?$/.test(u.pathname))
    return "gamma";
  if (/^(?:(?:www|share)\.)?icloud\.com$/.test(u.hostname) && (/^\/keynote\/[\w-]+/.test(u.pathname) || /^#keynote\/[\w-]+/.test(u.hash)))
    return "keynote";
  return;
}

export function googlePresentationId(value: string) {
  if (presentationLink(value) !== "google-slides") return;
  return googlePath.exec(new URL(value).pathname)?.[1];
}

export function googleSlidesShortcut(bytes: Uint8Array): string | undefined {
  if (!bytes.length || bytes.length > 64 * 1024) return;
  try {
    const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || typeof data !== "object") return;
    const id =
      "url" in data && typeof data.url === "string"
        ? googlePresentationId(data.url)
        : "doc_id" in data && typeof data.doc_id === "string" && /^[\w-]{1,300}$/.test(data.doc_id)
          ? data.doc_id
          : undefined;
    if (!id) return;
    return "https://docs.google.com/presentation/d/" + id + (id.startsWith("e/") ? "/pub" : "/edit");
  } catch {
    return;
  }
}

export interface PresentationPage {
  readonly lines: readonly string[];
  readonly notes?: string;
}

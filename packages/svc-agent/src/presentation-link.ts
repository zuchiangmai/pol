import { googlePresentationId, type PresentationPage, presentationLink } from "@pol/app-kit";
import { type fetchPublic, parsePublicHtmlPage, SvcFailure } from "@pol/svc-kit";

export type PresentationReader = typeof fetchPublic;

export class PresentationSourceError extends Error {
  readonly code: "access" | "export" | "unreadable";
  readonly url?: string;
  constructor(code: PresentationSourceError["code"], url?: string) {
    super(
      code === "access"
        ? "This presentation needs access. Ask for a shared copy or an export."
        : code === "export"
          ? "Export this presentation as PPTX or PDF."
          : "Couldn’t read the presentation. Check the file or link.",
    );
    this.code = code;
    if (url) this.url = url;
  }
}

function gammaCards(html: string, url: string): PresentationPage[] {
  const clean = html.replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const cards: PresentationPage[] = [];
  const stack: string[] = [];
  let begin: number | undefined;
  for (const tag of clean.matchAll(/<(\/?)(section|article|div)\b[^>]{0,2048}>/gi)) {
    const name = tag[2]?.toLowerCase();
    if (!name) continue;
    if (tag[1]) {
      if (stack.at(-1) !== name) continue;
      stack.pop();
      if (stack.length || begin === undefined) continue;
      const content = parsePublicHtmlPage(clean.slice(begin, tag.index), url, 20_000).text;
      const lines = content
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (lines.length) cards.push({ lines });
      if (cards.length > 500) throw new PresentationSourceError("export", url);
      begin = undefined;
    } else {
      if (begin === undefined && /\s(?:data-card-(?:id|index)|data-node-type\s*=\s*["']card["'])/i.test(tag[0])) {
        begin = tag.index + tag[0].length;
      }
      if (begin !== undefined) stack.push(name);
    }
  }
  if (!cards.length || begin !== undefined) throw new PresentationSourceError("export", url);
  return cards;
}

export async function presentationSource(
  url: string,
  read?: PresentationReader,
): Promise<{ kind: "file"; bytes: Uint8Array } | { kind: "cards"; pages: readonly PresentationPage[] }> {
  const provider = presentationLink(url);
  if (!provider) throw new PresentationSourceError("unreadable");
  const link = new URL(url);
  const id = googlePresentationId(url);
  if (provider === "keynote" || id?.startsWith("e/")) throw new PresentationSourceError("export", url);
  if (!read) throw new PresentationSourceError("access", url);
  const target = id ? `https://docs.google.com/presentation/d/${id}/export/pptx` : link.origin + link.pathname;
  const acceptUrl = (u: URL) =>
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    (provider === "google-slides"
      ? u.hostname === "docs.google.com" || u.hostname.endsWith(".googleusercontent.com")
      : u.hostname === "gamma.app" || u.hostname === "www.gamma.app");
  const maxBytes = provider === "gamma" ? 4 * 1024 * 1024 : 50 * 1024 * 1024;
  try {
    const file = await read(target, { maxBytes: maxBytes + 1, timeoutMs: 20_000, acceptUrl });
    if (!acceptUrl(new URL(file.url))) throw new PresentationSourceError("access", url);
    if (file.bytes.length > maxBytes) throw new PresentationSourceError("export", url);
    if (/^text\/html|^application\/xhtml\+xml/i.test(file.type)) {
      if (provider === "google-slides" || /\/(?:login|signin)(?:[/?]|$)/i.test(file.url)) throw new PresentationSourceError("access", url);
      return { kind: "cards", pages: gammaCards(new TextDecoder().decode(file.bytes), file.url) };
    }
    return { kind: "file", bytes: file.bytes };
  } catch (err) {
    if (err instanceof SvcFailure && (err.word === "blocked" || /\b(?:401|403)\b/.test(err.message)))
      throw new PresentationSourceError("access", url);
    throw err;
  }
}

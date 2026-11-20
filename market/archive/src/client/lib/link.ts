// How a link is named (V0.2's lib/arc.js): its site, without www., and a line
// for people. With no title of its own but the site, the line is the last
// part of its address (percent-signs undone, hyphens as spaces), so the site
// is not written twice; the site only when the address has nothing more.

export const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u || "";
  }
};

export function linkParts(b: { readonly url?: string; readonly title?: string }): { readonly main: string; readonly host: string } {
  const url = b.url ?? "";
  const host = hostOf(url);
  if (b.title && b.title !== host) return { main: b.title, host };
  let tail = "";
  try {
    tail = decodeURIComponent(new URL(url).pathname).split("/").filter(Boolean).pop() || "";
  } catch {
    tail = "";
  }
  return { main: tail.replace(/[-_]+/g, " ").trim() || host, host };
}

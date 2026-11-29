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

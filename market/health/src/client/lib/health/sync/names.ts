/* pol: the device names LAN sync hellos carry (the health repo's docs/lan-sync.md §5.2), agreed with the desktop app
   (health e535bbb): the web sends `Health web · <browser>`, the desktop `Health for Mac|Windows|Linux`, and desktops
   before that `Health <version> · <os>`. Reading one gives what kind of device it is, for the page to word. */

/** The browser this page runs in, by name: Chrome, Safari, Firefox, Edge or Opera; "" when it can't tell */
export function browserName(ua: string, brands: readonly { brand: string }[] = []): string {
  const b = brands.map((x) => x.brand);
  if (b.includes("Microsoft Edge")) return "Edge";
  if (b.includes("Opera")) return "Opera";
  if (b.includes("Google Chrome")) return "Chrome";
  if (/\bEdg(A|iOS)?\//.test(ua)) return "Edge";
  if (/\bOPR\//.test(ua)) return "Opera";
  if (/\b(Firefox|FxiOS)\//.test(ua)) return "Firefox";
  if (/\b(Chrome|CriOS)\//.test(ua)) return "Chrome";
  if (/\bVersion\/[\d.]+.*\bSafari\//.test(ua)) return "Safari";
  return "";
}

/** The name this page sends in its hellos */
export function webName(ua: string, brands?: readonly { brand: string }[]): string {
  const b = browserName(ua, brands);
  return b ? `Health web · ${b}` : "Health web";
}

export type PeerKind =
  | { kind: "desktop"; os: "Mac" | "Windows" | "Linux" }
  | { kind: "web"; browser: string }
  | { kind: "other"; name: string };

const OS = { mac: "Mac", macos: "Mac", windows: "Windows", linux: "Linux" } as const;

/** What a peer's hello name says it is */
export function peerKind(name: string): PeerKind {
  const desk = /^Health for (Mac|Windows|Linux)$/.exec(name);
  if (desk) return { kind: "desktop", os: desk[1] as "Mac" | "Windows" | "Linux" };
  const old = /^Health \d+(?:\.\d+)* · (\w+)$/.exec(name);
  const os = old ? OS[(old[1] as string).toLowerCase() as keyof typeof OS] : undefined;
  if (os) return { kind: "desktop", os };
  if (name === "Health web") return { kind: "web", browser: "" };
  const web = /^Health web · (.+)$/.exec(name);
  if (web) return { kind: "web", browser: web[1] as string };
  return { kind: "other", name };
}

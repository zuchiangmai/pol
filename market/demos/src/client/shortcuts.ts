export interface DemosShortcutHandlers {
  readonly onTogglePalette: () => void;
  readonly onSelectIndex: (slotOneBased: number) => boolean;
  readonly onToggleShortcuts: () => void;
}

export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const uaData = (navigator as Navigator & { readonly userAgentData?: { readonly platform?: string } }).userAgentData;
  const platform = uaData?.platform ?? navigator.platform ?? "";
  const ua = navigator.userAgent ?? "";
  if (!platform && !ua) return true;
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Mac OS X|Macintosh|iPhone|iPad|iPod/i.test(ua);
}

export function formatModShortcut(apple: boolean, key: string): string {
  return apple ? `⌘${key}` : `Ctrl+${key}`;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function matchesDemosShortcut(
  event: {
    readonly key: string;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
    readonly defaultPrevented?: boolean;
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly target?: EventTarget | null;
  },
  apple: boolean,
): { readonly kind: "palette" } | { readonly kind: "shortcuts" } | { readonly kind: "slot"; readonly index: number } | undefined {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return undefined;
  if (event.altKey) return undefined;

  const lower = event.key.toLowerCase();
  if (!event.shiftKey && lower === "k") {
    if (event.metaKey && !event.ctrlKey) return { kind: "palette" };
    if (event.ctrlKey && !event.metaKey && (!apple || !isEditableElement(event.target ?? null))) {
      return { kind: "palette" };
    }
    return undefined;
  }

  if (event.metaKey === event.ctrlKey) return undefined;

  if (!event.shiftKey && /^[1-9]$/.test(event.key)) {
    return { kind: "slot", index: Number(event.key) };
  }

  if (event.key === "/" || (event.shiftKey && event.key === "?")) {
    return { kind: "shortcuts" };
  }

  return undefined;
}

export function bindDemosShortcuts(root: Element, handlers: DemosShortcutHandlers, apple = isApplePlatform()): () => void {
  if (typeof window === "undefined") return () => {};
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!root.isConnected || root.closest("[hidden], [inert], [aria-hidden=true]")) return;
    if (typeof document !== "undefined" && document.querySelector('dialog[open], .city-cmd-sheet, .city-sheet, [role="alertdialog"]'))
      return;
    const match = matchesDemosShortcut(event, apple);
    if (!match) return;
    if (match.kind === "palette") {
      event.preventDefault();
      handlers.onTogglePalette();
      return;
    }
    if (match.kind === "shortcuts") {
      event.preventDefault();
      handlers.onToggleShortcuts();
      return;
    }
    if (handlers.onSelectIndex(match.index)) {
      event.preventDefault();
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}

type UpdateCheckOutcome = "updated" | "up-to-date" | "offline";

export async function checkForAppUpdates(): Promise<UpdateCheckOutcome> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
  if (!sw || typeof sw.getRegistrations !== "function") return "up-to-date";
  try {
    const registrations = await sw.getRegistrations();
    if (registrations.length === 0) return "up-to-date";
    let waitingFound = false;
    for (const reg of registrations) {
      await reg.update();
      if (reg.waiting) {
        reg.waiting.postMessage({ type: "SKIP_WAITING" });
        waitingFound = true;
      }
    }
    return waitingFound ? "updated" : "up-to-date";
  } catch {
    return typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "up-to-date";
  }
}

export function scrollPaletteItemIntoView(container: HTMLElement | null, index: number): void {
  if (!container || index < 0) return;
  const target = container.querySelector<HTMLElement>(`[data-palette-idx="${index}"]`);
  target?.scrollIntoView?.({ block: "nearest" });
}

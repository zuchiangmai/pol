import { useEffect, useState } from "react";

const BRIDGE_CHANNEL = "zupost-city-bridge";

function hasZuPostExtension(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.documentElement?.dataset?.zupostExtension);
}

export function useZuPostExtension(): boolean {
  const [present, setPresent] = useState<boolean>(() => hasZuPostExtension());

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return undefined;
    const sync = (): void => setPresent(hasZuPostExtension());
    sync();
    window.addEventListener("zupost:ready", sync);
    const root = document.documentElement;
    const observer = typeof MutationObserver !== "undefined" && root ? new MutationObserver(() => sync()) : undefined;
    observer?.observe(root, { attributes: true, attributeFilter: ["data-zupost-extension"] });
    return () => {
      window.removeEventListener("zupost:ready", sync);
      observer?.disconnect();
    };
  }, []);

  return present;
}

export function openInZuPost(opts: { readonly eventId?: string; readonly draftId?: string; readonly articleLang?: string }): void {
  if (typeof window === "undefined" || typeof window.postMessage !== "function") return;
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "from-city",
      type: "ZUPOST_OPEN_STUDIO",
      ...(opts.eventId ? { eventId: opts.eventId } : {}),
      ...(opts.draftId ? { draftId: opts.draftId } : {}),
      ...(opts.articleLang ? { articleLang: opts.articleLang } : {}),
    },
    window.location.origin,
  );
}

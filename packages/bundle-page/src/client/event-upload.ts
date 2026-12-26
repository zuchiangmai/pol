import { applyPageWords, appWords } from "@pol/locale/words";
import { readKeyringHint } from "@pol/ui-identity/start";
import { callService, SvcError, type ValueMap } from "@pol/zu";
import { GuestUploadPage } from "@pol-market/archive/guest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

declare const __UPLOAD_WORDS__: Parameters<typeof applyPageWords>[0];

function isGuest(): boolean {
  try {
    const hint = readKeyringHint(localStorage);
    return hint === "empty" || hint === "signed-out";
  } catch {
    return false;
  }
}

function startCity() {
  const entry = document.querySelector<HTMLTemplateElement>("#city-entry");
  if (!entry) throw new Error("Missing city entry");
  document.head.append(document.importNode(entry.content, true));
}

function startUpload(slug: string, root: HTMLElement) {
  const config = JSON.parse(document.getElementById("pol-config")?.textContent ?? "{}");
  const city = typeof config?.did === "string" ? config.did : import.meta.env.VITE_CITY;
  const service = async (name: string, input: ValueMap) => {
    if (name !== "resolve" && name !== "submit") throw new Error("Invalid upload action");
    try {
      return await callService(location.origin, "eventinbox", name, input, {
        ...(city ? { to: city } : {}),
        fetch: (url, init) =>
          fetch(url, { ...init, credentials: "omit", signal: AbortSignal.timeout(name === "resolve" ? 30000 : 120000) }),
      });
    } catch (error) {
      if (error instanceof SvcError) throw Object.assign(error, { word: error.err });
      throw error;
    }
  };
  const lookup = async () => {
    try {
      const { event, title } = await service("resolve", { slug });
      if (typeof event !== "string" || !event || typeof title !== "string") throw new Error("Invalid upload destination");
      if (title) document.title = title;
      return { event, title };
    } catch (error) {
      if (error instanceof SvcError && error.err === "deny" && error.status === 403) return null;
      throw error;
    }
  };
  applyPageWords(__UPLOAD_WORDS__);
  const t = appWords("archive");
  const close = () => location.replace(`/events/${slug}`);
  createRoot(root).render(createElement(GuestUploadPage, { lookup, inbox: { call: service }, onClose: close, t }));
  document.documentElement.dataset.polReady = "1";
  document.getElementById("boot-bar")?.remove();
}

document.documentElement.dataset.polBoot = "0.1";
const slug = /^\/events\/([a-z0-9_-]+)\/upload\/?$/.exec(location.pathname)?.[1];
const root = document.getElementById("app");
if (root && slug && isGuest()) startUpload(slug, root);
else startCity();

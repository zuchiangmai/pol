import { applyPageWords, appWords } from "@pol/locale/words";
import { readKeyringHint } from "@pol/ui-identity/start";
import { callService, SvcError, type ValueMap } from "@pol/zu";
import { AccountGallery, GuestGallery, type GuestGalleryData, GuestUploadPage } from "@pol-market/archive/guest";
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

function startVisit(slug: string, root: HTMLElement, gallery?: GuestGalleryData) {
  applyPageWords(__UPLOAD_WORDS__);
  const t = appWords("archive");
  const page = createRoot(root);
  const showAccountGallery = () => {
    if (!gallery || isGuest()) return false;
    window.removeEventListener("storage", showAccountGallery);
    window.removeEventListener("pageshow", showAccountGallery);
    page.render(createElement(AccountGallery, { gallery, t }));
    return true;
  };
  if (showAccountGallery()) return;
  if (gallery) {
    window.addEventListener("storage", showAccountGallery);
    window.addEventListener("pageshow", showAccountGallery);
  }
  const config = JSON.parse(document.getElementById("pol-config")?.textContent ?? "{}");
  const city = typeof config?.did === "string" ? config.did : import.meta.env.VITE_CITY;
  const service = async (name: string, input: ValueMap) => {
    if (name !== "resolve" && name !== "submit") throw new Error("Invalid upload action");
    if (showAccountGallery()) throw new Error("Upload session changed");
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
      if (!gallery && title) document.title = title;
      return { event, title };
    } catch (error) {
      if (error instanceof SvcError && error.err === "deny" && error.status === 403) return null;
      throw error;
    }
  };
  const props = { lookup, inbox: { call: service }, t };
  page.render(
    gallery
      ? createElement(GuestGallery, { ...props, gallery })
      : createElement(GuestUploadPage, { ...props, onClose: () => location.replace(`/events/${slug}`) }),
  );
}

document.documentElement.dataset.polBoot = "0.1";
function readGallery(): GuestGalleryData | undefined {
  if (!/^\/archive\/e\/[a-z0-9_-]+\/?$/.test(location.pathname) || new URLSearchParams(location.search).get("full") === "1") return;
  const data = document.getElementById("event-gallery")?.textContent;
  if (!data) return;
  try {
    const gallery: GuestGalleryData = JSON.parse(data);
    if (typeof gallery.event === "string" && gallery.event && typeof gallery.title === "string" && Array.isArray(gallery.items))
      return typeof gallery.uploadHref === "string" && /^\/events\/[a-z0-9_-]+\/upload$/.test(gallery.uploadHref)
        ? gallery
        : { ...gallery, uploadHref: "?full=1" };
  } catch {
    return undefined;
  }
}

const gallery = readGallery();
const slug = gallery?.event ?? /^\/events\/([a-z0-9_-]+)\/upload\/?$/.exec(location.pathname)?.[1];
const root = document.getElementById("app");
if (root && slug && (gallery || isGuest())) {
  startVisit(slug, root, gallery);
  document.documentElement.dataset.polReady = "1";
  document.getElementById("boot-bar")?.remove();
} else startCity();

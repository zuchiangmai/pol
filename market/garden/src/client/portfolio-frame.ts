import { isSafeInternalRoute } from "@pol/contract/routes";
import type { OpenedDeckSlides } from "@pol/ui-kit/deck-slides";
import { useLayoutEffect, useState } from "react";
import type { PortfolioAccess, WatchPortfolio } from "../portfolio.ts";

export const PLOT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

type Attend = (event: string | undefined) => void;
type Reading = NonNullable<Awaited<ReturnType<PortfolioAccess["read"]>>>;

export interface PortfolioHostNavigation {
  readonly here: string;
  readonly handle: string;
  readonly articlesPath?: string | undefined;
  readonly feedPath?: string | undefined;
  readonly go: (path: string) => void;
}

interface PortfolioFrameOptions {
  readonly here?: string | undefined;
  readonly attend?: Attend | undefined;
  readonly available?: (() => boolean) | undefined;
  readonly home?: (() => void) | undefined;
  readonly navigation?: PortfolioHostNavigation | undefined;
}

interface FrameHomeMemory {
  scrollTop: number;
  focusKey: string;
  returning: boolean;
}

const MAX_FRAME_HOME_MEMORY = 32;
const PORTFOLIO_HOME_MEMORY = new Map<string, FrameHomeMemory>();

function rememberPortfolioHome(here: string, patch: FrameHomeMemory): void {
  PORTFOLIO_HOME_MEMORY.delete(here);
  if (PORTFOLIO_HOME_MEMORY.size >= MAX_FRAME_HOME_MEMORY) {
    const oldest = PORTFOLIO_HOME_MEMORY.keys().next().value;
    if (oldest !== undefined) PORTFOLIO_HOME_MEMORY.delete(oldest);
  }
  PORTFOLIO_HOME_MEMORY.set(here, patch);
}

function figures() {
  let opened: { key: string; work: Promise<OpenedDeckSlides | undefined> } | undefined;
  const close = () => {
    const active = opened;
    opened = undefined;
    if (active) void active.work.then((doc) => doc?.close()).catch(() => undefined);
  };
  return {
    close,
    async show(source: Extract<Reading, { kind: "document" }>, page: number) {
      if (opened?.key !== source.key) {
        close();
        const work = source.read().then(async (bytes) => {
          if (bytes) {
            const { openDeckSlides } = await import("@pol/ui-kit/deck-slides");
            return openDeckSlides(bytes, source.mime);
          }
        });
        opened = { key: source.key, work };
      }
      const active = opened;
      const doc = await active.work;
      if (!doc) {
        if (opened === active) close();
        return;
      }
      if (opened !== active || page > doc.count) return;
      const image = await doc.renderSlideJpeg(page, 1440);
      if (image && active === opened) return { kind: "image", mime: "image/jpeg", ...image };
    },
  };
}

export function offerPortfolio(
  target: Window | HTMLIFrameElement,
  owner: string,
  watch: WatchPortfolio,
  attendOrOptions?: Attend | PortfolioFrameOptions,
  availableArg?: () => boolean,
  homeArg?: () => void,
  navigationArg?: PortfolioHostNavigation,
) {
  const isOptions = typeof attendOrOptions === "object" && attendOrOptions !== null;
  const attend = isOptions ? attendOrOptions.attend : attendOrOptions;
  const available = isOptions ? attendOrOptions.available : availableArg;
  const home = isOptions ? attendOrOptions.home : homeArg;
  const navigation = isOptions ? attendOrOptions.navigation : navigationArg;
  const isFrame = (x: Window | HTMLIFrameElement): x is HTMLIFrameElement => "contentWindow" in x;
  const frameEl = isFrame(target) ? target : undefined;
  const win: Window | null = isFrame(target) ? target.contentWindow : target;
  if (!win) return () => {};
  const { port1, port2 } = new MessageChannel();
  const slides = figures();
  let stop: (() => void) | undefined;
  let access: PortfolioAccess | undefined;
  let revision = 0;
  let chosen: string | undefined;
  const inflight = new Set<number>();
  const reply = (id: number, value?: unknown) => port1.postMessage({ type: "content", id, value });
  const read = async (id: number, ref: string, page?: number, photo?: string) => {
    if (!access || inflight.has(id)) return;
    if (inflight.size >= 8) {
      reply(id);
      return;
    }
    inflight.add(id);
    const request = revision;
    try {
      const content =
        photo !== undefined
          ? await access.read(ref, undefined, photo)
          : page !== undefined
            ? await access.read(ref, page)
            : await access.read(ref);
      const value = request !== revision ? undefined : content?.kind === "document" ? page && (await slides.show(content, page)) : content;
      reply(id, request === revision ? value : undefined);
    } catch {
      reply(id);
    } finally {
      inflight.delete(id);
    }
  };
  port1.onmessage = ({ data }) => {
    if (data === "subscribe" && !stop) {
      if (navigation) {
        const saved = PORTFOLIO_HOME_MEMORY.get(navigation.here);
        let restore: { readonly scrollTop: number; readonly focusKey: string } | undefined;
        if (saved?.returning) {
          saved.returning = false;
          restore = { scrollTop: saved.scrollTop, focusKey: saved.focusKey };
          frameEl?.focus?.();
        }
        port1.postMessage({
          type: "host",
          version: 2,
          handle: navigation.handle,
          ...(navigation.articlesPath ? { articlesPath: navigation.articlesPath } : {}),
          ...(navigation.feedPath ? { feedPath: navigation.feedPath } : {}),
          ...(restore ? { restore } : {}),
        });
      }
      stop = watch(owner, (page, next) => {
        revision++;
        slides.close();
        access = next;
        if (chosen && !access?.attend(chosen)) {
          chosen = undefined;
          attend?.(undefined);
        }
        port1.postMessage(
          attend && (!available || available()) ? page : { ...page, events: page.events.map((e) => ({ ...e, canAttend: false })) },
        );
      });
      return;
    }
    if (!access || !data || typeof data !== "object") return;
    const { type, ref, id, page, photo } = data;
    if (type === "close") {
      slides.close();
      return;
    }
    if (type === "home") {
      home?.();
      return;
    }
    if (type === "open-articles" && navigation) {
      const targetRoute = navigation.articlesPath;
      if (!targetRoute || !isSafeInternalRoute(targetRoute)) return;
      const scrollTop = typeof data.scrollTop === "number" && Number.isFinite(data.scrollTop) ? Math.max(0, data.scrollTop) : 0;
      const focusKey = typeof data.focusKey === "string" && data.focusKey.length <= 240 ? data.focusKey : "all-articles";
      rememberPortfolioHome(navigation.here, { scrollTop, focusKey, returning: true });
      navigation.go(targetRoute);
      return;
    }
    if (typeof ref !== "string" || ref.length === 0 || ref.length > 240) return;
    if (type === "open-article" && navigation) {
      const requestedLang = typeof data.lang === "string" && data.lang.length <= 32 ? data.lang : undefined;
      const targetRoute = access.resolveArticleRoute?.(ref, requestedLang);
      if (!targetRoute || !isSafeInternalRoute(targetRoute)) return;
      const scrollTop = typeof data.scrollTop === "number" && Number.isFinite(data.scrollTop) ? Math.max(0, data.scrollTop) : 0;
      const focusKey = typeof data.focusKey === "string" && data.focusKey.length <= 240 ? data.focusKey : ref;
      rememberPortfolioHome(navigation.here, { scrollTop, focusKey, returning: true });
      navigation.go(targetRoute);
      return;
    }
    if (type === "attend" && attend && (!available || available())) {
      const event = access.attend(ref);
      if (!event) return;
      chosen = ref;
      attend(event);
    } else if (type === "read" && Number.isSafeInteger(id) && id >= 0) {
      if (
        (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) ||
        (photo !== undefined && (typeof photo !== "string" || photo.length === 0 || photo.length > 200)) ||
        (page !== undefined && photo !== undefined)
      ) {
        reply(id);
        return;
      }
      void read(id, ref, page, photo);
    }
  };
  win.postMessage("garden:portfolio:v1", "*", [port2]);
  return () => {
    revision++;
    port1.onmessage = null;
    port1.close();
    slides.close();
    stop?.();
  };
}

export function usePortfolioFrame(
  owner: string,
  watch: WatchPortfolio | undefined,
  page: string | number,
  attend?: Attend,
  available?: () => boolean,
  home?: () => void,
  navigation?: PortfolioHostNavigation,
) {
  const [loaded, setLoaded] = useState<{ frame: HTMLIFrameElement; owner: string; page: string | number }>();
  useLayoutEffect(() => {
    if (!loaded || loaded.owner !== owner || loaded.page !== page || !owner || !watch || typeof MessageChannel === "undefined") return;
    if (loaded.frame.contentWindow) {
      return offerPortfolio(loaded.frame, owner, watch, {
        attend,
        available,
        home,
        navigation,
      });
    }
  }, [loaded, owner, page, watch, attend, available, home, navigation]);
  return (frame: HTMLIFrameElement) => {
    attend?.(undefined);
    setLoaded({ frame, owner, page });
  };
}

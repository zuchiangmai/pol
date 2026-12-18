import type { OpenedDeckSlides } from "@pol/ui-kit/deck-slides";
import { useLayoutEffect, useState } from "react";
import type { PortfolioAccess, WatchPortfolio } from "../portfolio.ts";

type Attend = (event: string | undefined) => void;
type Reading = NonNullable<Awaited<ReturnType<PortfolioAccess["read"]>>>;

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
  target: Window,
  owner: string,
  watch: WatchPortfolio,
  attend?: Attend,
  available?: () => boolean,
  home?: () => void,
) {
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
    if (typeof ref !== "string" || ref.length > 240) return;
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
  target.postMessage("garden:portfolio:v1", "*", [port2]);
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
) {
  const [loaded, setLoaded] = useState<{ frame: HTMLIFrameElement; owner: string; page: string | number }>();
  useLayoutEffect(() => {
    if (!loaded || loaded.owner !== owner || loaded.page !== page || !owner || !watch || typeof MessageChannel === "undefined") return;
    const target = loaded.frame.contentWindow;
    if (target) return offerPortfolio(target, owner, watch, attend, available, home);
  }, [loaded, owner, page, watch, attend, available, home]);
  return (frame: HTMLIFrameElement) => {
    attend?.(undefined);
    setLoaded({ frame, owner, page });
  };
}

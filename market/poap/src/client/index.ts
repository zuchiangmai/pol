import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { PoapModel, PoapPictureInput } from "../model.ts";
import { type PoapEventFace, PoapGuest, PoapStrip, PoapToolbox } from "./event-slots.tsx";
import { type PoapDevice, type PoapFace, PoapPage } from "./page.tsx";
import { poapStore } from "./store.ts";

export const inject = ["slots", "model.poap"];

const SITE_KEY = "sibian:site";
const MAX_IMAGE_BYTES = 1_500_000;

function readSite(): { canonical: string } {
  try {
    const raw = localStorage.getItem(SITE_KEY);
    if (!raw) return { canonical: location.origin };
    const parsed = JSON.parse(raw) as { at?: string; canonical?: string };
    if (parsed.at !== location.origin || !parsed.canonical) return { canonical: location.origin };
    return { canonical: parsed.canonical };
  } catch {
    return { canonical: location.origin };
  }
}

function deviceHelpers(): PoapDevice {
  return {
    publicUrl(path) {
      return new URL(path, readSite().canonical).href;
    },
    async copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
    async readImage(file: File): Promise<PoapPictureInput> {
      if (!/^image\//.test(file.type)) throw new Error("仅支持图片文件");
      if (file.size > MAX_IMAGE_BYTES) throw new Error("图片过大，请控制在 1.5 MB 以内");
      const bytes = new Uint8Array(await file.arrayBuffer());
      return { bytes, type: file.type || "image/png" };
    },
    query(key: string) {
      return new URLSearchParams(location.search).get(key) ?? "";
    },
  };
}

/** Registers the standalone `/poap` page, and the keepsake's parts on an event's strip, settings toolbox and guest detail. */
export function apply(ctx: Context): void {
  const model: PoapModel = ctx["model.poap"];
  const rawDevice = deviceHelpers();
  const actions = withSaid(
    {
      createDrop: model.createDrop,
      updateDrop: model.updateDrop,
      deleteDrop: model.deleteDrop,
      claim: model.claim,
      grant: model.grant,
      revoke: model.revoke,
      uploadImage: model.uploadImage,
      drawArt: model.drawArt,
      readImage: rawDevice.readImage,
    },
    "poap",
  );
  const face = (): PoapFace => ({
    hooks: model.sources,
    ...rawDevice,
    ...actions,
  });
  const store = poapStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "poap", locale: "poap", store, inject: face }, PoapPage));

  const eventFace = (): PoapEventFace => ({
    hooks: model.sources,
    claim: actions.claim,
    createDrop: actions.createDrop,
    updateDrop: actions.updateDrop,
    grant: actions.grant,
    revoke: actions.revoke,
  });
  ctx.slots.inject("events.strip", () =>
    ctx.slots.register({ name: "events.strip", id: "poap", order: 10, locale: "poap", inject: eventFace }, PoapStrip),
  );
  ctx.slots.inject("events.toolbox", () =>
    ctx.slots.register({ name: "events.toolbox", id: "poap", order: 10, locale: "poap", inject: eventFace }, PoapToolbox),
  );
  ctx.slots.inject("events.guest", () =>
    ctx.slots.register({ name: "events.guest", id: "poap", order: 10, locale: "poap", inject: eventFace }, PoapGuest),
  );
}

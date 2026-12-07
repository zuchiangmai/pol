import type { ActionOutcome } from "@pol/app-kit";
import { bindCommands, sayError } from "@pol/ui/helpers";
import type { ReviewHoldInput } from "@pol-market/events";
import type { Context } from "cordis";
import type { SpacePhotoDraft, SpacePictureInput, SpacesModel } from "../model.ts";
import { type FillFace, SpaceBanner, SpaceDuty } from "./fills.tsx";
import { type SpacesDevice, type SpacesFace, SpacesPage } from "./page.tsx";
import { spacesStore } from "./store.ts";

export const inject = ["slots", "model.spaces"];

const MAX_PHOTO_BYTES = 4_000_000;

function deviceHelpers(): Required<SpacesDevice> {
  return {
    async readImage(file: File): Promise<SpacePictureInput> {
      if (!/^image\//.test(file.type)) throw sayError("spaces", new Error("Choose an image file."));
      if (file.size > MAX_PHOTO_BYTES) throw sayError("spaces", new Error("Choose an image under 4 MB."));
      const bytes = new Uint8Array(await file.arrayBuffer());
      return { bytes, type: file.type || "image/jpeg" };
    },
    async copyText(text: string): Promise<boolean> {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };
}

async function unwrap<T>(pending: Promise<ActionOutcome<T>>): Promise<T> {
  const out = await pending;
  if (!out.ok) throw new Error(out.error.messageKey);
  return out.data;
}

export function apply(ctx: Context): void {
  const model: SpacesModel = ctx["model.spaces"];
  const cmds = bindCommands(model.commands, "spaces");
  const rawDevice = deviceHelpers();

  const reviewHold = async (input: ReviewHoldInput): Promise<ActionOutcome<void>> => {
    const out =
      input.decision === "approve"
        ? await cmds.approve({ id: input.holdId, city: input.city })
        : await cmds.reject({
            id: input.holdId,
            city: input.city,
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
          });
    if (!out.ok) return out;
    return { ok: true, data: undefined };
  };

  const face = (): SpacesFace => ({
    hooks: model.sources,
    copyText: rawDevice.copyText,
    readImage: rawDevice.readImage,
    saveSpace: async (input) => {
      const { photos, screenForm, ...rest } = input;
      return (
        await unwrap(
          cmds.saveSpace({
            ...rest,
            ...(screenForm !== undefined ? { screenForm } : {}),
            ...(photos
              ? {
                  photos: photos.map((p) => ({
                    cid: p.cid,
                    mime: p.mime,
                    size: p.size,
                    ...(p.caption !== undefined ? { caption: p.caption } : {}),
                  })),
                }
              : {}),
          }),
        )
      ).id;
    },
    removeSpace: async (id) => {
      await unwrap(cmds.removeSpace({ id }));
    },
    book: async (input) => {
      const { answers, ...rest } = input;
      return (await unwrap(cmds.book({ ...rest, ...(answers !== undefined ? { answers } : {}) }))).key;
    },
    cancelHold: async (id) => {
      await unwrap(cmds.cancel({ id }));
    },
    reviewHold,
    uploadPhoto: async (input): Promise<SpacePhotoDraft> => unwrap(cmds.uploadPhoto(input)),
    venueQrToken: async (space) => (await unwrap(cmds.venueQr({ space }))).token,
    checkInHold: async (id, qrToken) => {
      await unwrap(cmds.checkIn({ id, ...(qrToken !== undefined ? { qrToken } : {}) }));
    },
    saveBadge: async (input) =>
      (
        await unwrap(
          cmds.saveBadge({
            ...(input.slug !== undefined ? { slug: input.slug } : {}),
            title: input.title,
            ...(input.about !== undefined ? { about: input.about } : {}),
            ...(input.issuerBadge !== undefined ? { issuerBadge: input.issuerBadge } : {}),
          }),
        )
      ).slug,
    grantBadge: async (input) => {
      await unwrap(cmds.grantBadge(input));
    },
    revokeBadge: async (badge, subject) => {
      await unwrap(cmds.revokeBadge({ badge, subject }));
    },
  });
  const store = spacesStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "spaces", locale: "spaces", store, inject: face }, SpacesPage));
  const fill = (): FillFace => ({ hooks: model.sources, reviewHold });
  ctx.slots.inject("events.banner", () =>
    ctx.slots.register({ name: "events.banner", id: "spaces", order: 20, locale: "spaces", inject: fill }, SpaceBanner),
  );
  ctx.slots.inject("events.duties", () =>
    ctx.slots.register({ name: "events.duties", id: "spaces", order: 20, locale: "spaces", inject: fill }, SpaceDuty),
  );
}

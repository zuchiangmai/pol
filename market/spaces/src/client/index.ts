import { withSaid } from "@pol/ui/helpers";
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
      if (!/^image\//.test(file.type)) throw new Error("Choose an image file.");
      if (file.size > MAX_PHOTO_BYTES) throw new Error("Choose an image under 4 MB.");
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

const unsupportedPhoto = async (): Promise<SpacePhotoDraft> => {
  throw new Error("Photo storage isn’t available on this device.");
};
const unsupportedQr = async (): Promise<string> => {
  throw new Error("Turn on check-in for this space first.");
};
const noopAsync = async (): Promise<void> => {};
const unsupportedBadge = async (): Promise<string> => {
  throw new Error("Only coordinators or curators can manage spaces.");
};

export function apply(ctx: Context): void {
  const model: SpacesModel = ctx["model.spaces"];
  const rawDevice = deviceHelpers();
  const actions = withSaid(
    {
      saveSpace: model.saveSpace,
      removeSpace: model.removeSpace,
      book: model.book,
      cancelHold: model.cancelHold,
      reviewHold: model.reviewHold,
      uploadPhoto: model.uploadPhoto ?? unsupportedPhoto,
      venueQrToken: model.venueQrToken ?? unsupportedQr,
      checkInHold: model.checkInHold ?? noopAsync,
      saveBadge: model.saveBadge ?? unsupportedBadge,
      grantBadge: model.grantBadge ?? noopAsync,
      revokeBadge: model.revokeBadge ?? noopAsync,
      readImage: rawDevice.readImage,
    },
    "spaces",
  );
  const face = (): SpacesFace => ({
    hooks: model.sources,
    copyText: rawDevice.copyText,
    saveSpace: actions.saveSpace,
    removeSpace: actions.removeSpace,
    book: actions.book,
    cancelHold: actions.cancelHold,
    reviewHold: actions.reviewHold,
    uploadPhoto: actions.uploadPhoto,
    venueQrToken: actions.venueQrToken,
    checkInHold: actions.checkInHold,
    saveBadge: actions.saveBadge,
    grantBadge: actions.grantBadge,
    revokeBadge: actions.revokeBadge,
    readImage: actions.readImage,
  });
  const store = spacesStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "spaces", locale: "spaces", store, inject: face }, SpacesPage));
  const fill = (): FillFace => ({ hooks: model.sources, reviewHold: actions.reviewHold });
  ctx.slots.inject("events.banner", () =>
    ctx.slots.register({ name: "events.banner", id: "spaces", order: 20, locale: "spaces", inject: fill }, SpaceBanner),
  );
  ctx.slots.inject("events.duties", () =>
    ctx.slots.register({ name: "events.duties", id: "spaces", order: 20, locale: "spaces", inject: fill }, SpaceDuty),
  );
}

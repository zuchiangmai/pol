import { bindCommands, sayError } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { PoapDropDraft, PoapModel, PoapPictureInput } from "../model.ts";
import { type PoapEventFace, PoapGuest, PoapStrip } from "./event-slots.tsx";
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
      if (!/^image\//.test(file.type)) throw sayError("poap", new Error("Only image files are supported."));
      if (file.size > MAX_IMAGE_BYTES) throw sayError("poap", new Error("Image is too large (max 1.5 MB)."));
      const bytes = new Uint8Array(await file.arrayBuffer());
      return { bytes, type: file.type || "image/png" };
    },
    query(key: string) {
      return new URLSearchParams(location.search).get(key) ?? "";
    },
  };
}

function issueScalars(draft: PoapDropDraft) {
  return {
    title: draft.title,
    ...(draft.about !== undefined ? { about: draft.about } : {}),
    ...(draft.event !== undefined ? { event: draft.event } : {}),
    frame: draft.frame,
    mode: draft.mode,
    ...(draft.secret !== undefined ? { secret: draft.secret } : {}),
    ...(draft.active !== undefined ? { active: draft.active } : {}),
    ...(draft.image ? { imageCid: draft.image.cid, imageType: draft.image.type, imageSize: draft.image.size } : {}),
  };
}

function updateScalars(draft: PoapDropDraft) {
  return {
    ...issueScalars(draft),
    ...(draft.image === null ? { clearImage: true } : {}),
  };
}

export function apply(ctx: Context): void {
  const model: PoapModel = ctx["model.poap"];
  const cmds = bindCommands(model.commands, "poap");
  const rawDevice = deviceHelpers();

  const issueDrop: PoapFace["issue"] = (draft) => cmds.issue(issueScalars(draft));
  const updateDrop: PoapFace["update"] = (id, draft) => cmds.update({ id, ...updateScalars(draft) });
  const removeDrop: PoapFace["remove"] = (id) => cmds.remove({ id });
  const claimDrop: PoapFace["claim"] = (id, secret) => cmds.claim({ id, ...(secret !== undefined ? { secret } : {}) });
  const grantDrop: PoapFace["grant"] = (id, who, note) => cmds.grant({ id, who, ...(note !== undefined ? { note } : {}) });
  const revokeDrop: PoapFace["revoke"] = (id, who) => cmds.revoke({ id, who });
  const uploadImage: PoapFace["uploadImage"] = (pic) => cmds.uploadImage({ bytes: pic.bytes, type: pic.type });
  const drawArt: PoapFace["drawArt"] = (prompt) => cmds.drawArt({ prompt });

  const face = (): PoapFace => ({
    hooks: model.sources,
    ...rawDevice,
    issue: issueDrop,
    update: updateDrop,
    remove: removeDrop,
    claim: claimDrop,
    grant: grantDrop,
    revoke: revokeDrop,
    uploadImage,
    drawArt,
  });
  const store = poapStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "poap", locale: "poap", store, inject: face }, PoapPage));

  const eventFace = (): PoapEventFace => ({
    hooks: model.sources,
    claim: claimDrop,
    grant: grantDrop,
    revoke: revokeDrop,
  });
  ctx.slots.inject("events.strip", () =>
    ctx.slots.register({ name: "events.strip", id: "poap", order: 10, locale: "poap", inject: eventFace }, PoapStrip),
  );
  ctx.slots.inject("events.guest", () =>
    ctx.slots.register({ name: "events.guest", id: "poap", order: 10, locale: "poap", inject: eventFace }, PoapGuest),
  );
}

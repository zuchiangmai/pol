// 录制: takes of the city's events. The record types are in records.ts.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, desk.ts). The
// microphone, the recorder and what the page draws are the app's interface
// plugin (client/), which came with pol.

import type { AppContext, Grants } from "@pol/app-kit";
import { PAGE_SERVICES } from "@pol/app-kit";
import { deskOf } from "./desk.ts";

export { Marks, Parts, Takes, Texts } from "./records.ts";
export { types } from "./types.ts";

export const name = "tape";
// The city's speech-to-text service is optional: without it the recorder records, and says transcription is off.
export const inject = { required: [...PAGE_SERVICES, "files"], optional: ["svc.stt"] } as const;
export const grants: Grants = {
  keys: { types: ["tape/take", "tape/mark", "tape/part", "tape/text", "arc/item", "arc/file"] },
  files: { write: ["audio/*", "image/*"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.views.show("tape", deskOf(ctx));
}

// The event form's draft: what the fields hold as text, and the check that
// turns it into an ev/event body.

import { type EventBody, fromInput, toInput } from "@pol/app-kit";

export interface Draft {
  title: string;
  start: string;
  end: string;
  place: string;
  about: string;
  cap: string;
}

export const emptyDraft = (): Draft => ({ title: "", start: "", end: "", place: "", about: "", cap: "" });

export const draftOf = (body: EventBody, zone: number): Draft => ({
  title: body.title,
  start: toInput(body.start, zone),
  end: toInput(body.end, zone),
  place: body.place,
  about: body.about,
  cap: body.cap === undefined ? "" : String(body.cap),
});

/** The body the draft names; or what is wrong with it (nothing said while it is only unfinished). */
export function check(draft: Draft, zone: number): { body: EventBody } | { error: string | undefined } {
  const title = draft.title.trim();
  const start = fromInput(draft.start, zone);
  const end = fromInput(draft.end, zone);
  const cap = draft.cap.trim();
  if (start !== undefined && end !== undefined && end <= start) return { error: "结束要晚于开始。" };
  if (cap !== "" && !/^[1-9]\d{0,5}$/.test(cap)) return { error: "人数上限填正整数。" };
  if (title === "" || start === undefined || end === undefined) return { error: undefined };
  return {
    body: { title, start, end, place: draft.place.trim(), about: draft.about.trim(), ...(cap === "" ? {} : { cap: Number(cap) }) },
  };
}

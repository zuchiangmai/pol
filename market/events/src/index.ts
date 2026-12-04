import { type AppContext, derive, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { DRAFT, eventsBundleOf, MARKS, OPTIONAL, PREF } from "./api.ts";

export type {
  ActionError,
  ActionErrorCode,
  ActionOutcome,
  AttendanceCounts,
  AttendanceQuery,
  AttendanceRow,
  AttendanceView,
  BatchGuestsOutcome,
  BatchPersonResult,
  CalendarQuery,
  CapabilityId,
  CapabilityStatus,
  DecideInput,
  DutyItem,
  EventAccess,
  EventGuestAt,
  EventGuestOwner,
  EventKey,
  EventPhase,
  EventRole,
  EventSlotOwner,
  EventSurface,
  EventsPlace,
  EventsPlaces,
  GuestsInput,
  InternalRoute,
  Page,
  PublicEventSummary,
  PublicEventView,
  ReviewEventInput,
  ReviewHoldInput,
  SaveRulesInput,
  SetCapabilityInput,
  SyncState,
  SyncView,
} from "./model.ts";
export { types } from "./types.ts";

export const name = "events";
export const inject = { required: [...PAGE_SERVICES, "pod", "data", "files", "keys"], optional: OPTIONAL } as const;
export const grants: Grants = {
  keys: {
    types: [
      "ev/event",
      "ev/edit",
      "ev/hosts",
      "ev/join",
      "ev/ok",
      "ev/seen",
      "ev/checkin",
      "ev/review",
      "ev/capability",
      "ev/season",
      "ev/ticket",
      "form/entry",
    ],
  },
  data: { read: [PREF, MARKS, DRAFT], write: [PREF, MARKS, DRAFT] },
  files: { write: ["image/*"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  const { model, calendar } = eventsBundleOf(ctx);
  ctx.provide("model.events", model);
  ctx.provide("domain.events", { events: derive([model.sources.events], (snap) => snap), calendar });
}

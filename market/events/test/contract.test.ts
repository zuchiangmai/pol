import type { SlotMap } from "@deepseek-ai/dsh-client-ui-slots";
import type { DutyItem as ContractDuty } from "@pol/contract/duty";
import { describe, expect, expectTypeOf, test } from "vitest";
import type {
  ActionError,
  ActionErrorCode,
  ActionOutcome,
  AttendanceRow,
  BatchGuestsOutcome,
  BatchPersonResult,
  CapabilityId,
  CapabilityStatus,
  DutyItem,
  EventGuestAt,
  EventGuestOwner,
  EventKey,
  EventPhase,
  EventRole,
  EventSlotOwner,
  EventSurface,
  EventsPlaces,
  InternalRoute,
  PublicEventView,
  ReviewEventInput,
  ReviewHoldInput,
  SaveRulesInput,
  SetCapabilityInput,
  SyncState,
  SyncView,
} from "../src/model.ts";

const key: EventKey = { city: "did:zu:city", event: "did:zu:host~k1" };

describe("L1 frozen contracts", () => {
  test("the slot owner and its unions are exactly as frozen", () => {
    expectTypeOf<EventPhase>().toEqualTypeOf<"before" | "day" | "after" | "cancelled">();
    expectTypeOf<EventSurface>().toEqualTypeOf<
      "home" | "create" | "public" | "prepare" | "live" | "recap" | "settings" | "drawer" | "ticket"
    >();
    expectTypeOf<EventRole>().toEqualTypeOf<"host" | "steward" | "crew" | "attendee" | "curator" | "space-admin" | "visitor">();
    expectTypeOf<EventKey>().toEqualTypeOf<Readonly<{ city: string; event: string }>>();
    expectTypeOf<EventSlotOwner>().toEqualTypeOf<{
      readonly event: EventKey;
      readonly sub: string;
      readonly phase: EventPhase;
      readonly surface: EventSurface;
      readonly role: EventRole;
      readonly from: InternalRoute;
      readonly guestUpload?: true;
      readonly uploadTitle?: string;
      readonly uploadRequest?: number;
      readonly upload?: true;
    }>();
    const owner: EventSlotOwner = { event: key, sub: key.event, phase: "day", surface: "live", role: "host", from: "/events" };
    // @ts-expect-error from must be an internal route
    const offsite: EventSlotOwner = { ...owner, from: "https://evil.com" };
    // @ts-expect-error an unknown surface is refused
    const surface: EventSlotOwner = { ...owner, surface: "admin" };
    // @ts-expect-error owners are read-only
    owner.role = "visitor";
    expect([offsite, surface].length).toBe(2);
  });

  test("the six event places take an EventSlotOwner, duties a city and role, and no old place is left", () => {
    type New = "events.strip" | "events.next" | "events.promote" | "events.recap" | "events.toolbox" | "events.banner";
    expectTypeOf<EventsPlaces[New]>().toEqualTypeOf<EventSlotOwner>();
    expectTypeOf<EventsPlaces["events.duties"]>().toEqualTypeOf<Readonly<{ city: string; role: EventRole }>>();
    expectTypeOf<SlotMap["events.strip"]["owner"]>().toEqualTypeOf<EventSlotOwner>();
    expectTypeOf<SlotMap["events.banner"]["owner"]>().toEqualTypeOf<EventSlotOwner>();
    expectTypeOf<SlotMap["events.duties"]["owner"]>().toEqualTypeOf<Readonly<{ city: string; role: EventRole }>>();
    expectTypeOf<keyof EventsPlaces>().toEqualTypeOf<
      | "events.strip"
      | "events.next"
      | "events.promote"
      | "events.recap"
      | "events.toolbox"
      | "events.banner"
      | "events.duties"
      | "events.out"
      | "events.new"
      | "events.guest"
      | "events.person"
    >();
    expectTypeOf<SlotMap["events.out"]["owner"]>().toEqualTypeOf<{ readonly sub: string }>();
    expectTypeOf<SlotMap["events.new"]["owner"]>().toEqualTypeOf<{
      readonly sub: string;
      readonly scope: string;
      readonly review: boolean;
    }>();
    const contributor = (owner: SlotMap["events.strip"]["owner"]): string => `${owner.event.city}/${owner.sub}/${owner.role}`;
    // @ts-expect-error a contributor cannot read a field the owner does not carry
    const leak = (owner: SlotMap["events.strip"]["owner"]): unknown => owner.guests;
    expect([contributor, leak].length).toBe(2);
  });

  test("no owner hands its contributors a prop React keeps for itself, so each one reaches them", () => {
    type Reserved = "key" | "ref";
    expectTypeOf<Extract<keyof EventSlotOwner, Reserved>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof EventGuestOwner, Reserved>>().toEqualTypeOf<never>();
    for (const place of ["events.strip", "events.next", "events.promote", "events.recap", "events.toolbox", "events.banner"] as const) {
      expectTypeOf<Extract<keyof SlotMap[typeof place]["owner"], Reserved>>().toEqualTypeOf<never>();
    }
    expectTypeOf<Extract<keyof SlotMap["events.guest"]["owner"], Reserved>>().toEqualTypeOf<never>();
    expectTypeOf<EventGuestOwner["event"]>().toEqualTypeOf<EventKey>();
  });

  test("a guest line tells its contributors where it is drawn: the detail, a roster row or a live feed row", () => {
    expectTypeOf<EventGuestAt>().toEqualTypeOf<"detail" | "row" | "feed">();
    expectTypeOf<SlotMap["events.guest"]["owner"]["at"]>().toEqualTypeOf<EventGuestAt | undefined>();
  });

  test("a duty is the contract's own, handed on unchanged", () => {
    expectTypeOf<DutyItem>().toEqualTypeOf<ContractDuty>();
  });

  test("results and errors are a closed union", () => {
    expectTypeOf<SyncState>().toEqualTypeOf<"local" | "pending" | "synced" | "failed">();
    expectTypeOf<SyncView>().toEqualTypeOf<Readonly<{ state: SyncState; reason?: string }>>();
    expectTypeOf<ActionErrorCode>().toEqualTypeOf<
      | "invalid"
      | "forbidden"
      | "not_found"
      | "conflict"
      | "offline"
      | "unavailable"
      | "external_failed"
      | "outcome_unknown"
      | "needs_approval"
    >();
    const outcome = {} as ActionOutcome<number>;
    if (outcome.ok) expectTypeOf(outcome.data).toEqualTypeOf<number>();
    else expectTypeOf(outcome.error).toEqualTypeOf<ActionError>();
    // @ts-expect-error an ok outcome carries no error
    const both: ActionOutcome = { ok: true, data: undefined, error: { code: "invalid", retryable: false, messageKey: "x" } };
    // @ts-expect-error a failure needs its error
    const bare: ActionOutcome = { ok: false };
    // @ts-expect-error an unknown error code is refused
    const odd: ActionError = { code: "teapot", retryable: false, messageKey: "x" };
    const narrow: ActionError<"forbidden"> = { code: "forbidden", retryable: false, messageKey: "x" };
    // @ts-expect-error a narrowed error takes only its code
    const wide: ActionError<"forbidden"> = { code: "offline", retryable: true, messageKey: "x" };
    expect([both, bare, odd, narrow, wide].length).toBe(5);
  });

  test("reviews: approving takes no reason, declining an event needs one, declining a hold may give one", () => {
    const ok: ReviewEventInput = { key, decision: "approve" };
    const no: ReviewEventInput = { key, decision: "decline", reason: "地点不清楚" };
    // @ts-expect-error approving with a reason
    const okWhy: ReviewEventInput = { key, decision: "approve", reason: "x" };
    // @ts-expect-error declining without a reason
    const noWhy: ReviewEventInput = { key, decision: "decline" };
    // @ts-expect-error an unknown decision
    const maybe: ReviewEventInput = { key, decision: "maybe" };
    const hold: ReviewHoldInput = { city: key.city, holdId: "h1", decision: "decline", reason: "维修中" };
    const holdNo: ReviewHoldInput = { city: key.city, holdId: "h1", decision: "decline" };
    // @ts-expect-error a hold approval with a reason
    const holdOk: ReviewHoldInput = { city: key.city, holdId: "h1", decision: "approve", reason: "x" };
    // @ts-expect-error a hold review needs the hold
    const holdless: ReviewHoldInput = { city: key.city, decision: "approve" };
    expect([ok, no, okWhy, noWhy, maybe, hold, holdNo, holdOk, holdless].length).toBe(9);
  });

  test("rule patches: omitted keeps, null clears only the plan, unknown keys and content fields are refused", () => {
    const keep: SaveRulesInput = { key, patch: {} };
    const clear: SaveRulesInput = { key, patch: { plan: null } };
    const set: SaveRulesInput = { key, patch: { plan: 30, approve: true, checkin: "self", live: false } };
    // @ts-expect-error approve cannot be cleared
    const nullApprove: SaveRulesInput = { key, patch: { approve: null } };
    // @ts-expect-error checkin cannot be cleared
    const nullCheckin: SaveRulesInput = { key, patch: { checkin: null } };
    // @ts-expect-error an explicit undefined is not omission
    const undef: SaveRulesInput = { key, patch: { live: undefined } };
    // @ts-expect-error rules do not edit the title
    const title: SaveRulesInput = { key, patch: { title: "x" } };
    // @ts-expect-error an unknown check-in mode
    const mode: SaveRulesInput = { key, patch: { checkin: "door" } };
    // @ts-expect-error a plan is a number
    const text: SaveRulesInput = { key, patch: { plan: "30" } };
    expect([keep, clear, set, nullApprove, nullCheckin, undef, title, mode, text].length).toBe(9);
  });

  test("capabilities: writing takes a known id, statuses carry the frozen fields", () => {
    const on: SetCapabilityInput = { key, capability: "live", enabled: true };
    // @ts-expect-error an app that no longer has a per-event switch
    const unknown: SetCapabilityInput = { key, capability: "poap", enabled: true };
    // @ts-expect-error enabled is required
    const half: SetCapabilityInput = { key, capability: "live" };
    expectTypeOf<CapabilityStatus["id"]>().toEqualTypeOf<CapabilityId>();
    expectTypeOf<CapabilityStatus["setup"]>().toEqualTypeOf<"ready" | "required" | "unavailable">();
    expect([on, unknown, half].length).toBe(3);
  });

  test("the public view cannot carry the guest list, the venue code, a drop secret or someone else's reason", () => {
    type Event = PublicEventView["event"];
    for (const field of [
      "guests",
      "people",
      "going",
      "here",
      "seen",
      "checked",
      "checkinCode",
      "crew",
      "mods",
      "why",
      "reviewBy",
    ] as const) {
      expectTypeOf<Event>().not.toHaveProperty(field);
    }
    for (const field of ["guests", "venueQr", "venueQrPayload", "poapSecret", "solaAccount", "attendance", "people"] as const) {
      expectTypeOf<PublicEventView>().not.toHaveProperty(field);
    }
    const read = (v: PublicEventView): unknown => {
      // @ts-expect-error the venue code is not on the public view
      v.event.checkinCode;
      // @ts-expect-error nor is the list
      return v.guests;
    };
    expect(typeof read).toBe("function");
  });

  test("batch results are per person, and only failures carry an error", () => {
    const ok: BatchPersonResult = { who: "did:zu:a", status: "ok" };
    const failed: BatchPersonResult = { who: "did:zu:b", status: "failed", error: { code: "conflict", retryable: false, messageKey: "x" } };
    // @ts-expect-error a failure must say why
    const silent: BatchPersonResult = { who: "did:zu:c", status: "failed" };
    // @ts-expect-error a success carries no error
    const noisy: BatchPersonResult = { who: "did:zu:d", status: "ok", error: { code: "invalid", retryable: false, messageKey: "x" } };
    const all: BatchGuestsOutcome = { items: [ok, failed] };
    expectTypeOf<AttendanceRow["sync"]>().toEqualTypeOf<SyncView>();
    expect([silent, noisy, all].length).toBe(3);
  });
});

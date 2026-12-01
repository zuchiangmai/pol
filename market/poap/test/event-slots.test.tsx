// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import { withFrom } from "@pol/contract/routes";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { type EntryProps, UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import type { EventGuestOwner, EventPhase, EventRole, EventSlotOwner, EventSurface } from "@pol-market/events";
import { Context } from "cordis";
import { act, createElement, type ReactNode, useSyncExternalStore } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { eventBadgeOf, eventIssuingOf, holderOf } from "../src/client/event.ts";
import * as client from "../src/client/index.ts";
import type { PoapDrop, PoapDropDraft, PoapModel, PoapSnap } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const EVENT = `${HOST}~ev1`;
const DROP = `${HOST}~d1`;
const CODE = "Lantern-42";
const ROLES: readonly EventRole[] = ["host", "steward", "crew", "attendee", "curator", "space-admin", "visitor"];
const PHASES: readonly EventPhase[] = ["before", "day", "after", "cancelled"];
const SURFACES: readonly EventSurface[] = ["public", "live", "prepare", "recap", "settings", "create", "drawer", "ticket"];

const dropOf = (over: Partial<PoapDrop> = {}): PoapDrop => ({
  id: DROP,
  key: "d1",
  by: HOST,
  at: 1,
  title: "Night Talk POAP",
  about: "",
  event: EVENT,
  eventTitle: "Night Talk",
  eventStart: 1,
  eventTz: "",
  frame: "stamp",
  image: null,
  mode: "secret",
  secret: "",
  active: true,
  pending: false,
  canManage: false,
  owned: false,
  ownedAt: null,
  ownedVia: null,
  eligible: true,
  capabilityOn: true,
  revoked: false,
  holders: [],
  count: over.holders?.length ?? 0,
  ...over,
});

const snapOf = (me: string, drops: readonly PoapDrop[], event: { canManage?: boolean; poapOn?: boolean } = {}): PoapSnap => ({
  loaded: true,
  me,
  city: { id: CITY, name: "City", residents: [HOST, GUEST], canIssueCity: true },
  artAvailable: false,
  drops,
  events: [
    {
      id: EVENT,
      title: "Night Talk",
      start: 1,
      tz: "",
      canManage: event.canManage ?? false,
      checkedIn: false,
      poapOn: event.poapOn ?? true,
    },
  ],
  marks: new Map(),
});

const HOST_SNAP = snapOf(
  HOST,
  [dropOf({ canManage: true, secret: CODE, eligible: false, holders: [{ who: GUEST, at: 5, via: "secret", by: GUEST, pending: false }] })],
  {
    canManage: true,
  },
);
const GUEST_SNAP = snapOf(GUEST, [dropOf()]);

const ownerOf = (role: EventRole, phase: EventPhase, surface: EventSurface): EventSlotOwner => ({
  event: { city: CITY, event: EVENT },
  sub: EVENT,
  role,
  phase,
  surface,
  from: `/events/${EVENT}`,
});

describe("selectors", () => {
  test("a badge exists when POAP is on for the event and a drop is configured, and with POAP off only for its holder, read-only", () => {
    expect(eventBadgeOf(GUEST_SNAP, EVENT)?.dropId).toBe(DROP);
    expect(eventBadgeOf(snapOf(GUEST, [dropOf({ capabilityOn: false })]), EVENT)).toBeUndefined();
    const kept = eventBadgeOf(snapOf(HOST, [dropOf({ capabilityOn: false, owned: true, canManage: true, secret: CODE })]), EVENT);
    expect(kept).toMatchObject({ dropId: DROP, claimed: true, canManage: false });
    expect(JSON.stringify(kept)).not.toContain(CODE);
    expect(eventBadgeOf(snapOf(GUEST, []), EVENT)).toBeUndefined();
    expect(eventBadgeOf({ ...GUEST_SNAP, loaded: false }, EVENT)).toBeUndefined();
    expect(eventBadgeOf(GUEST_SNAP, "")).toBeUndefined();
    expect(eventBadgeOf(GUEST_SNAP, `${HOST}~other`)).toBeUndefined();
  });

  test("the code is in the badge only for someone who manages the drop, and never for a check-in or manual drop", () => {
    expect(eventBadgeOf(HOST_SNAP, EVENT)?.code).toBe(CODE);
    expect(Object.keys(eventBadgeOf(GUEST_SNAP, EVENT) ?? {})).not.toContain("code");
    const leaked = snapOf(GUEST, [dropOf({ secret: CODE, canManage: false })]);
    expect(JSON.stringify(eventBadgeOf(leaked, EVENT))).not.toContain(CODE);
    expect(eventBadgeOf(snapOf(HOST, [dropOf({ canManage: true, mode: "checkin", secret: CODE })]), EVENT)?.code).toBeUndefined();
  });

  test("issuing is offered only to managers with POAP on; holders are seen only by managers", () => {
    expect(eventIssuingOf(HOST_SNAP, EVENT)?.author).toBe(true);
    expect(eventIssuingOf(snapOf(HOST, [], { canManage: true }), EVENT)?.drop).toBeUndefined();
    expect(eventIssuingOf(snapOf(HOST, [], { canManage: true, poapOn: false }), EVENT)).toBeUndefined();
    expect(eventIssuingOf(GUEST_SNAP, EVENT)).toBeUndefined();
    expect(holderOf(HOST_SNAP, EVENT, GUEST)?.holds).toBe(true);
    expect(holderOf(HOST_SNAP, EVENT, "did:zu:x")?.holds).toBe(false);
    expect(holderOf(GUEST_SNAP, EVENT, GUEST)).toBeUndefined();
    expect(holderOf(HOST_SNAP, EVENT, "")).toBeUndefined();
  });
});

type GuestOwner = EventGuestOwner & { readonly at?: "detail" | "row" | "feed" };

type Owners = Readonly<{
  strip?: EventSlotOwner;
  toolbox?: EventSlotOwner;
  guest?: GuestOwner;
}>;

const owners = cell<Owners>({});
const subscribe = (fn: () => void): (() => void) => owners.subscribe(fn);

type Places = "events.strip" | "events.toolbox" | "events.guest";

function Host({ renderSlot }: Pick<EntryProps<"main", object, Places>, "renderSlot">): ReactNode {
  const o = useSyncExternalStore(subscribe, owners.getSnapshot);
  return createElement(
    "div",
    { className: "ev-host" },
    o.strip ? createElement("div", { className: "ev-strip" }, renderSlot("events.strip", o.strip)) : null,
    o.toolbox ? createElement("div", { className: "ev-tools" }, renderSlot("events.toolbox", o.toolbox)) : null,
    o.guest ? createElement("aside", { className: "ev-guest" }, renderSlot("events.guest", o.guest)) : null,
  );
}

interface Mounted {
  readonly root: Context;
  readonly box: HTMLElement;
  readonly snap: ReturnType<typeof cell<PoapSnap>>;
  readonly calls: [string, ...unknown[]][];
  readonly app: { dispose(): Promise<void> | void };
}

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.root.fiber.dispose();
  mounted = undefined;
  owners.set({});
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

async function mount(first: PoapSnap, set: Owners): Promise<Mounted> {
  await applyLanguages(["zh-Hans"]);
  const root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  const snap = cell(first);
  const calls: [string, ...unknown[]][] = [];
  const model: PoapModel = {
    sources: { poap: snap },
    createDrop: async (draft: PoapDropDraft) => {
      calls.push(["createDrop", draft]);
      return DROP;
    },
    updateDrop: async (id: string, draft: PoapDropDraft) => {
      calls.push(["updateDrop", id, draft]);
      return true;
    },
    deleteDrop: async () => true,
    claim: async (id: string, secret?: string) => {
      calls.push(["claim", id, secret ?? ""]);
      return true;
    },
    grant: async (id: string, who: string) => {
      calls.push(["grant", id, who]);
      return true;
    },
    revoke: async (id: string, who: string) => {
      calls.push(["revoke", id, who]);
      return true;
    },
    uploadImage: async () => ({ cid: "bafy", type: "image/png", size: 1 }),
    drawArt: async () => [],
  };
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("poap", model) }, "poap"));
  await app;
  root.slots.register(
    {
      name: "main",
      key: "events",
      children: {
        "events.strip": { kind: "list", scope: "root" },
        "events.toolbox": { kind: "list", scope: "root" },
        "events.guest": { kind: "list", scope: "root" },
      },
      inject: () => ({}),
    },
    Host,
  );
  await vi.waitFor(() => expect(root.slots.entriesOfSlot("events.strip").map((e) => e.options.id)).toEqual(["poap"]));
  owners.set(set);
  frame.open("events");
  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host")).not.toBeNull());
  await settle();
  mounted = { root, box: frame.box, snap, calls, app };
  return mounted;
}

const anchorOf = (box: ParentNode, name: string): Element | null => box.querySelector(`[data-slot="${name}"]`);
const buttonOf = (box: ParentNode, text: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const press = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement | null)?.click());
  await settle();
};
const pressEscape = async (): Promise<void> => {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  await settle();
};
const typeInto = async (input: HTMLInputElement | null, value: string): Promise<void> => {
  await act(async () => {
    if (!input) return;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

describe("contributions", () => {
  test("poap fills strip, toolbox and the guest detail, and goes away when unloaded", async () => {
    const { root, app, box } = await mount(HOST_SNAP, { strip: ownerOf("host", "day", "live") });
    expect(root.slots.entriesOfSlot("events.toolbox").map((e) => e.options.id)).toEqual(["poap"]);
    expect(root.slots.entriesOfSlot("events.guest").map((e) => e.options.id)).toEqual(["poap"]);
    expect(anchorOf(box, "events.strip")?.childElementCount).toBe(1);

    await app.dispose();
    await vi.waitFor(() => expect(root.slots.entriesOfSlot("events.strip")).toEqual([]));
    expect(root.slots.entriesOfSlot("events.toolbox")).toEqual([]);
    expect(root.slots.entriesOfSlot("events.guest")).toEqual([]);
    await settle();
    expect(box.querySelector(".ev-host")).not.toBeNull();
    expect(box.querySelector(".ev-strip")?.textContent).toBe("");
  });

  test("the claim code is shown only to a host or co-host on the live surface before or on the day (role × phase × surface)", async () => {
    const m = await mount(HOST_SNAP, {});
    for (const snap of [HOST_SNAP, GUEST_SNAP]) {
      await act(async () => m.snap.set(snap));
      for (const role of ROLES) {
        for (const phase of PHASES) {
          for (const surface of SURFACES) {
            const label = `${snap.me} ${role} ${phase} ${surface}`;
            await act(async () => owners.set({ strip: ownerOf(role, phase, surface), toolbox: ownerOf(role, phase, surface) }));
            const opener = m.box.querySelector(".poap-code-open");
            if (opener) await press(opener);
            const allowed =
              snap === HOST_SNAP &&
              (role === "host" || role === "steward") &&
              surface === "live" &&
              (phase === "before" || phase === "day");
            expect(document.body.textContent?.includes(CODE), label).toBe(allowed);
            const input = document.body.querySelector<HTMLInputElement>(".poap-tb input");
            expect(input?.value.includes(CODE) ?? false, label).toBe(false);
            if (opener) await pressEscape();
          }
        }
      }
    }
  }, 60_000);

  test("with POAP off or not configured, strip and guest places stay empty for every role and phase", async () => {
    const off = snapOf(HOST, [dropOf({ canManage: true, secret: CODE, capabilityOn: false })], { canManage: true, poapOn: false });
    const bare = snapOf(HOST, [], { canManage: true });
    const m = await mount(off, {});
    for (const snap of [off, bare, snapOf(GUEST, [dropOf({ capabilityOn: false })], { poapOn: false })]) {
      await act(async () => m.snap.set(snap));
      for (const role of ROLES) {
        for (const phase of PHASES) {
          for (const surface of SURFACES) {
            await act(async () =>
              owners.set({
                strip: ownerOf(role, phase, surface),
                guest: { event: { city: CITY, event: EVENT }, sub: EVENT, who: GUEST, from: "/events" },
              }),
            );
            expect(anchorOf(m.box, "events.strip")?.childElementCount, `${role} ${phase} ${surface}`).toBe(0);
            expect(anchorOf(m.box, "events.guest")?.childElementCount).toBe(0);
          }
        }
      }
      await act(async () => owners.set({ toolbox: ownerOf("host", "before", "settings") }));
      expect(anchorOf(m.box, "events.toolbox")?.childElementCount).toBe(snap === bare ? 1 : 0);
    }
  }, 60_000);
});

describe("attendee claim on the public page", () => {
  test("a checked-in attendee claims a check-in keepsake with one press, then sees it held", async () => {
    const ready = snapOf(GUEST, [dropOf({ mode: "checkin" })]);
    const m = await mount(ready, { strip: ownerOf("attendee", "day", "public") });
    await press(buttonOf(m.box, "领取纪念章"));
    expect(m.calls).toEqual([["claim", DROP, ""]]);
    await act(async () =>
      m.snap.set(
        snapOf(GUEST, [
          dropOf({
            mode: "checkin",
            owned: true,
            ownedVia: "checkin",
            eligible: false,
            holders: [{ who: GUEST, at: 9, via: "checkin", by: GUEST, pending: true }],
          }),
        ]),
      ),
    );
    await settle();
    expect(m.box.querySelector(".ev-strip")?.textContent).toContain("已领纪念章");
    expect(m.box.querySelector(".ev-strip .unsent")).not.toBeNull();
    expect(buttonOf(m.box, "领取纪念章")).toBeUndefined();
  });

  test("no claim entry for someone not yet checked in, after a revoke, when paused, or before the day", async () => {
    const cases: [string, PoapSnap, EventPhase][] = [
      ["not checked in", snapOf(GUEST, [dropOf({ mode: "checkin", eligible: false })]), "day"],
      ["revoked", snapOf(GUEST, [dropOf({ revoked: true, eligible: false })]), "day"],
      ["paused", snapOf(GUEST, [dropOf({ active: false, eligible: false })]), "day"],
      ["manual", snapOf(GUEST, [dropOf({ mode: "manual", eligible: false })]), "after"],
      ["before", snapOf(GUEST, [dropOf()]), "before"],
      ["visitor", snapOf("", [dropOf({ eligible: false })]), "day"],
    ];
    const m = await mount(cases[0]?.[1] ?? GUEST_SNAP, {});
    for (const [label, snap, phase] of cases) {
      await act(async () => m.snap.set(snap));
      await act(async () => owners.set({ strip: ownerOf(snap.me === "" ? "visitor" : "attendee", phase, "public") }));
      expect(anchorOf(m.box, "events.strip")?.childElementCount, label).toBe(0);
    }
  });

  test("a code keepsake is claimed in a sheet; Escape closes it and gives focus back", async () => {
    const m = await mount(GUEST_SNAP, { strip: ownerOf("attendee", "after", "public") });
    const open = buttonOf(m.box, "领取纪念章");
    await press(open);
    const sheet = document.body.querySelector(".poap-sheet.poap-claim-sheet");
    expect(sheet).not.toBeNull();
    expect(sheet?.classList.contains("ui-tone-warm")).toBe(true);
    await typeInto(sheet?.querySelector("input") ?? null, "  lantern-42 ");
    await press(buttonOf(sheet ?? document.body, "领取"));
    expect(m.calls).toEqual([["claim", DROP, "  lantern-42 "]]);

    await press(buttonOf(m.box, "领取纪念章"));
    expect(document.body.querySelector(".poap-claim-sheet")).not.toBeNull();
    await pressEscape();
    expect(document.body.querySelector(".poap-claim-sheet")).toBeNull();
    expect(document.activeElement).toBe(buttonOf(m.box, "领取纪念章"));
  });
});

describe("host on the day", () => {
  test("the code sheet shows the code and the claimed count; Escape gives focus back to the chip", async () => {
    const m = await mount(HOST_SNAP, { strip: ownerOf("steward", "day", "live") });
    const chip = m.box.querySelector<HTMLButtonElement>(".poap-chip.poap-code-open");
    expect(chip?.textContent).toContain("1");
    await press(chip);
    const sheet = document.body.querySelector(".poap-sheet.poap-code-sheet");
    expect(sheet?.textContent).toContain(CODE);
    expect(sheet?.classList.contains("ui-tone-warm")).toBe(true);
    expect(sheet?.textContent).toContain("已领 1 枚");
    await pressEscape();
    expect(document.body.querySelector(".poap-code-sheet")).toBeNull();
    expect(document.activeElement).toBe(chip);
  });
});

describe("issuing in the settings toolbox", () => {
  test("a host picks code claiming, sets the code and starts issuing", async () => {
    const m = await mount(snapOf(HOST, [], { canManage: true }), { toolbox: ownerOf("host", "before", "settings") });
    await press(buttonOf(m.box, "口令领取"));
    await typeInto(m.box.querySelector(".poap-tb input"), "Lantern-42");
    await press(buttonOf(m.box, "开始发放"));
    expect(m.calls).toEqual([
      ["createDrop", { title: "Night Talk", event: EVENT, frame: "stamp", mode: "secret", secret: "Lantern-42", active: true }],
    ]);
  });

  test("each issuing mode can be chosen, and check-in is the default", async () => {
    const m = await mount(snapOf(HOST, [], { canManage: true }), { toolbox: ownerOf("steward", "before", "settings") });
    await press(buttonOf(m.box, "开始发放"));
    await press(buttonOf(m.box, "手动发放"));
    await press(buttonOf(m.box, "开始发放"));
    expect(m.calls.map((c) => (c[1] as PoapDropDraft).mode)).toEqual(["checkin", "manual"]);
  });

  test("the author pauses a configured drop and can open the studio with a way back", async () => {
    const m = await mount(HOST_SNAP, { toolbox: ownerOf("host", "day", "settings") });
    expect(m.box.querySelector(".poap-tb")?.textContent).toContain("已领 1 枚");
    await press(buttonOf(m.box, "暂停领取"));
    expect(m.calls).toEqual([
      [
        "updateDrop",
        DROP,
        { title: "Night Talk POAP", event: EVENT, frame: "stamp", image: null, mode: "secret", secret: CODE, active: false },
      ],
    ]);
    const studio = m.box.querySelector<HTMLAnchorElement>(".poap-tb a");
    expect(studio?.getAttribute("href")).toBe(withFrom(`/poap/studio/${encodeURIComponent(DROP)}`, `/events/${EVENT}`));
  });

  test("the toolbox gives nothing on the create page, the day's more-tools menu or to someone who does not run the event", async () => {
    const m = await mount(snapOf(HOST, [], { canManage: true }), {});
    for (const surface of ["create", "live", "public"] as const) {
      await act(async () => owners.set({ toolbox: ownerOf("host", "before", surface) }));
      expect(anchorOf(m.box, "events.toolbox")?.childElementCount, surface).toBe(0);
    }
    await act(async () => m.snap.set(snapOf(GUEST, [], { canManage: false })));
    await act(async () => owners.set({ toolbox: ownerOf("attendee", "before", "settings") }));
    expect(anchorOf(m.box, "events.toolbox")?.childElementCount).toBe(0);
  });
});

describe("holder status in the guest detail", () => {
  const guest = (who: string): EventGuestOwner => ({
    event: { city: CITY, event: EVENT },
    sub: EVENT,
    who,
    from: `/events/${EVENT}/manage/guests`,
  });

  test("a host sees who holds the keepsake and can revoke it or grant it explicitly", async () => {
    const m = await mount(HOST_SNAP, { guest: guest(GUEST) });
    expect(m.box.querySelector(".ev-guest")?.textContent).toContain("已领纪念章");
    await press(buttonOf(m.box, "撤销纪念章"));
    await act(async () => owners.set({ guest: guest("did:zu:new") }));
    expect(m.box.querySelector(".ev-guest")?.textContent).toContain("未领纪念章");
    await press(buttonOf(m.box, "发放纪念章"));
    expect(m.calls).toEqual([
      ["revoke", DROP, GUEST],
      ["grant", DROP, "did:zu:new"],
    ]);
    await act(async () => owners.set({ guest: guest("阿明") }));
    expect(buttonOf(m.box, "发放纪念章")).toBeUndefined();
  });

  test("someone who does not manage the drop sees nothing there", async () => {
    const m = await mount(snapOf(GUEST, [dropOf({ holders: [{ who: GUEST, at: 1, via: "secret", by: GUEST, pending: false }] })]), {
      guest: guest(GUEST),
    });
    expect(anchorOf(m.box, "events.guest")?.childElementCount).toBe(0);
    expect(buttonOf(m.box, "撤销纪念章")).toBeUndefined();
  });
});

describe("holder marks on roster and live feed rows", () => {
  const LATE = "did:zu:late";
  const at = (who: string, where: "row" | "feed"): GuestOwner => ({
    event: { city: CITY, event: EVENT },
    sub: EVENT,
    who,
    from: `/events/${EVENT}/manage/${where === "feed" ? "live" : "guests"}`,
    at: where,
  });
  const ROW_SNAP: PoapSnap = {
    ...HOST_SNAP,
    marks: new Map([
      [`${EVENT}\u0000${GUEST}`, "held"],
      [`${EVENT}\u0000${LATE}`, "pending"],
    ]),
  };

  test("a row or feed line of someone who holds it gets one read-only mark, unsent while only on this device; anyone else gets nothing", async () => {
    const m = await mount(ROW_SNAP, { guest: at(GUEST, "row") });
    const guestBox = (): Element | null => m.box.querySelector(".ev-guest");
    expect(guestBox()?.querySelector(".poap-mark")?.textContent).toBe("已领章");
    expect(guestBox()?.querySelector(".unsent")).toBeNull();
    expect(guestBox()?.querySelectorAll("button, a, input")).toHaveLength(0);

    await act(async () => owners.set({ guest: at(LATE, "feed") }));
    expect(guestBox()?.querySelector(".poap-mark")?.textContent).toContain("已领章");
    expect(guestBox()?.querySelector(".unsent")).not.toBeNull();
    expect(guestBox()?.querySelectorAll("button")).toHaveLength(0);

    for (const where of ["row", "feed"] as const) {
      await act(async () => owners.set({ guest: at("did:zu:none", where) }));
      expect(anchorOf(m.box, "events.guest")?.childElementCount, where).toBe(0);
    }

    await act(async () => owners.set({ guest: { ...at(GUEST, "row"), at: "detail" } }));
    expect(buttonOf(m.box, "撤销纪念章")).toBeDefined();
    await act(async () => owners.set({ guest: at(GUEST, "row") }));
    expect(buttonOf(m.box, "撤销纪念章")).toBeUndefined();
  });

  test("someone who does not manage the drop sees no mark on any row, even their own", async () => {
    const m = await mount(
      snapOf(GUEST, [dropOf({ owned: true, holders: [{ who: GUEST, at: 1, via: "secret", by: GUEST, pending: false }] })]),
      {
        guest: at(GUEST, "row"),
      },
    );
    expect(anchorOf(m.box, "events.guest")?.childElementCount).toBe(0);
    await act(async () => owners.set({ guest: at(GUEST, "feed") }));
    expect(anchorOf(m.box, "events.guest")?.childElementCount).toBe(0);
  });
});

describe("the public strip after the event, whatever the check-in", () => {
  test("a holder whose check-in was undone still sees the badge; a code keepsake is claimable unchecked; otherwise nothing", async () => {
    const held = snapOf(GUEST, [
      dropOf({
        mode: "checkin",
        owned: true,
        ownedVia: "checkin",
        eligible: false,
        holders: [{ who: GUEST, at: 9, via: "checkin", by: GUEST, pending: false }],
      }),
    ]);
    const m = await mount(held, { strip: ownerOf("visitor", "after", "public") });
    expect(m.box.querySelector(".ev-strip")?.textContent).toContain("已领纪念章");

    await act(async () =>
      m.snap.set(snapOf(GUEST, [dropOf({ mode: "manual", owned: true, ownedVia: "grant", eligible: false, holders: [] })])),
    );
    expect(m.box.querySelector(".ev-strip")?.textContent).toContain("已领纪念章");

    await act(async () => m.snap.set(snapOf(GUEST, [dropOf({ mode: "secret", eligible: true })])));
    expect(buttonOf(m.box, "领取纪念章")).toBeDefined();

    await act(async () => m.snap.set(snapOf(GUEST, [dropOf({ mode: "checkin", eligible: false })])));
    expect(anchorOf(m.box, "events.strip")?.childElementCount).toBe(0);
  });
});

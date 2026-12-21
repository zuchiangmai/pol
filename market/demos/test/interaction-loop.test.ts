import { expect, test } from "vitest";
import { deviceCards } from "../src/device-cards.ts";
import { type CardSnapshot, interactionQueue } from "../src/interaction-loop.ts";

const scope = { city: "city", owner: "ada", bot: "pol", job: "draft" };
const action = { app: "spaces", command: "book", surface: "room", action: "schedule" };
test("edit, pause, resume and retry retain only relevant public values for this conversation", () => {
  const q = interactionQueue();
  const events: string[] = [];
  const off = q.listen(scope, (e) => events.push(e.phase));
  q.push(scope, { ...action, phase: "selected", choice: "am" });
  q.push(scope, { ...action, phase: "edited", args: { start: 1000, answers: { name: "private" }, note: "private" } });
  q.push(scope, { ...action, phase: "edited", args: { start: 2000, title: "Reading" } });
  q.push(scope, { ...action, phase: "cancelled" });
  q.push(scope, { ...action, phase: "resumed" });
  q.push(scope, { ...action, phase: "failed", reason: "conflict" });
  const previous = q.peek(scope, ["spaces"]);
  expect(previous.entries.map((e) => e.phase)).toEqual(["selected", "edited", "cancelled", "resumed", "failed"]);
  expect(JSON.stringify(previous.entries)).not.toMatch(/private|1000/);
  for (const other of [{ bot: "two" }, { job: "two" }, { owner: "two" }, { city: "two" }])
    expect(q.peek({ ...scope, ...other }, ["spaces"]).entries).toHaveLength(0);
  expect(q.peek(scope, []).entries).toHaveLength(0);
  q.push(scope, { ...action, phase: "succeeded", args: { start: 3000 }, result: { standing: "ok", token: "private" } });
  previous.ack();
  expect(q.peek(scope, ["spaces"]).entries).toMatchObject([{ phase: "succeeded", values: { start: 3000 }, result: { standing: "ok" } }]);
  expect(events).toHaveLength(7);
  off();
  q.clear();
  expect(q.peek(scope, ["spaces"]).entries).toHaveLength(0);
});
test("never send credentials, contents or chat identifiers with Telegram state", () => {
  const q = interactionQueue();
  q.push(scope, {
    app: "telegram",
    command: "send",
    phase: "uncertain",
    args: { text: "secret", token: "secret", title: "secret" },
    result: { id: "secret" },
  });
  const entries = q.peek(scope, []).entries;
  expect(entries).toHaveLength(1);
  expect(JSON.stringify(entries)).not.toContain("secret");
});

test("late Telegram feedback cannot follow a same-named Bot into a different session", async () => {
  const q = interactionQueue();
  const snapshot = ({ city, owner, bot, job }: typeof scope): CardSnapshot => ({
    city,
    me: owner,
    canManageCity: true,
    activeBot: { id: bot, scope: "self", plugins: [] },
    plugins: [],
    disabledPlugins: [],
    active: { job, owner, bot, scope: "self", deliverables: [] },
  });
  let snap = snapshot(scope);
  const device = deviceCards(
    q,
    () => snap,
    undefined,
    async () => {
      throw new Error("unexpected execution");
    },
  );
  for (const other of [{ bot: "second" }, { job: "second" }, { owner: "bob" }, { city: "other-city" }]) {
    snap = snapshot(scope);
    const report = device.cards.telegram(scope.bot);
    const delayed = Promise.resolve().then(() => report("send", "failed"));
    const next = { ...scope, ...other };
    snap = snapshot(next);
    await delayed;
    expect(device.pending(next.bot, next.job, [])).toBeUndefined();
    expect(q.peek(scope, []).entries).toHaveLength(0);
  }
  snap = snapshot(scope);
  device.cards.telegram(scope.bot)("send", "succeeded");
  expect(q.peek(scope, []).entries).toEqual([{ app: "telegram", command: "send", phase: "succeeded" }]);
});
test("ack retires truncated history without erasing later edits", () => {
  const q = interactionQueue();
  for (let i = 0; i < 12; i++) {
    q.push(scope, {
      ...action,
      surface: `a${i}`,
      phase: "succeeded",
      args: { title: "长".repeat(110), space: "s".repeat(105) },
      result: { id: "i".repeat(102) },
    });
  }
  const sent = q.peek(scope, ["spaces"]);
  expect(sent.entries.length).toBeLessThan(12);
  expect(sent.entries.at(-1)?.surface).toBe("a11");
  expect(q.peek(scope, ["spaces"]).entries).toEqual(sent.entries);
  q.push(scope, { ...action, phase: "edited", args: { start: 333 } });
  sent.ack();
  expect(q.peek(scope, ["spaces"]).entries).toMatchObject([{ phase: "edited", values: { start: 333 } }]);
});

test("a created event reports incomplete setup without retrying creation", () => {
  const q = interactionQueue();
  q.push(scope, { app: "events", command: "create", phase: "succeeded", result: { id: "created", unfinished: ["hosts"] } });
  expect(q.peek(scope, ["events"]).entries[0]?.result).toEqual({ id: "created", status: "partial" });
});

test("a new plugin can resolve its own display data but cannot turn a lookup into a write or leak a stale response", async () => {
  const snap: CardSnapshot = {
    city: "city",
    me: "ada",
    activeBot: { scope: "self", id: "pol", plugins: ["library"] },
    canManageCity: true,
    active: { job: "draft", owner: "ada", bot: "pol", scope: "self", deliverables: [] },
    disabledPlugins: [],
    plugins: [],
  };
  let current = snap;
  let edit = false;
  let stale = false;
  const calls: unknown[] = [];
  const device = deviceCards(
    interactionQueue(),
    () => current,
    {
      async listApps() {
        return [];
      },
      async describeApp() {
        const input = { type: "map" as const, fields: { isbn: { type: "string" as const } }, req: ["isbn"] };
        return {
          app: "library",
          title: "Library",
          summary: "",
          commands: {
            reserve: {
              doc: "Reserve",
              effect: "write",
              confirm: true,
              args: {
                ...input,
                interaction: {
                  action: "save",
                  fields: { isbn: { control: "text" } },
                  lookup: { field: "isbn", command: "findBook", argument: "isbn", name: "item.title", detail: "item.author" },
                },
              },
            },
            findBook: { doc: "Find", effect: edit ? "write" : "read", args: input },
          },
        };
      },
      async invoke(app, name, args) {
        calls.push([app, name, args]);
        if (stale) current = { ...snap, city: "changed" };
        return { ok: true, data: { item: { title: "Book", author: "Author", private: "never returned" } } };
      },
    },
    async () => {
      throw new Error("Unexpected write");
    },
  );
  const lookup = () => device.cards.form("draft", "library", "reserve", "123");
  expect(await lookup()).toEqual({ name: "Book", detail: "Author" });
  expect(calls).toEqual([["library", "findBook", { isbn: "123" }]]);
  edit = true;
  await expect(lookup()).rejects.toThrow("Lookup unavailable.");
  expect(calls).toHaveLength(1);
  edit = false;
  stale = true;
  await expect(lookup()).rejects.toThrow("Check the selection.");
});

test("events.join previews only my public signup state and the remaining confirmed places", async () => {
  const snap: CardSnapshot = {
    city: "city",
    me: "ada",
    activeBot: { scope: "self", id: "pol", plugins: ["events"] },
    canManageCity: true,
    active: { job: "draft", owner: "ada", bot: "pol", scope: "self", deliverables: [] },
    disabledPlugins: [],
    plugins: [],
  };
  const args = { type: "map" as const, fields: { event: { type: "string" as const } }, req: ["event"] };
  const lookup = {
    field: "event",
    command: "show",
    argument: "event",
    name: "view.event.title",
    detail: "view.event.place",
    start: "view.event.start",
    end: "view.event.end",
  };
  const write = (action: "signup" | "cancel" | "save") => ({
    doc: action,
    effect: "write" as const,
    args: { ...args, interaction: { action, selfOnly: true, lookup, fields: { event: { control: "text" } } } },
  });
  const event = { title: "Reading", place: "Hall", start: 100, end: 200, cap: 8, going: 3, approve: false, hosts: ["private"] };
  const view = { role: "host", phase: "day", access: { canView: true, canManageGuests: true }, event, capabilities: [] };
  let current: unknown = view;
  const { cards } = deviceCards(
    interactionQueue(),
    () => snap,
    {
      async listApps() {
        return [];
      },
      async describeApp() {
        return {
          app: "events",
          title: "Events",
          summary: "",
          commands: {
            join: write("signup"),
            create: { doc: "Publish", effect: "write", args },
            leave: write("cancel"),
            update: write("save"),
            saveRules: write("save"),
            show: { doc: "Show", effect: "read", args },
          },
        };
      },
      async invoke(app, name, input) {
        expect([app, name, input]).toEqual(["events", "show", { event: "reading" }]);
        return {
          ok: true,
          data: { id: "event", code: "reading", slug: "reading", view: current, hostFaces: [{ name: "private" }], counts: { pending: 2 } },
        };
      },
    },
    async () => {
      throw new Error("Unexpected write");
    },
  );
  const display = { name: "Reading", detail: "Hall", start: 100, end: 200 };
  const signup = (patch: Record<string, unknown> = {}) => {
    current = { ...view, ...patch };
    return cards.form("draft", "events", "join", "reading");
  };
  expect(await signup()).toEqual({ ...display, eventSlug: "reading", signup: { state: "open", approval: false, remaining: 5 } });
  expect(await cards.form("draft", "events", "leave", "reading")).toEqual(display);
  expect((await signup({ event: { ...event, scope: "public", cap: null } }))?.signup).toEqual({
    scope: "public",
    state: "open",
    approval: false,
  });
  const full = { ...event, going: 8 };
  expect((await signup({ event: full }))?.signup).toEqual({ state: "full", approval: false, remaining: 0 });
  expect((await signup({ event: { ...full, approve: true } }))?.signup).toEqual({ state: "open", approval: true, remaining: 0 });
  expect((await signup({ event: { ...full, cap: null } }))?.signup).toEqual({ state: "open", approval: false });
  expect(await signup({ mySignup: "rejected", myDecline: "private" })).toEqual({
    ...display,
    eventSlug: "reading",
    signup: { state: "open", approval: true, remaining: 5 },
  });
  expect((await signup({ event: full, mySignup: "pending" }))?.signup?.state).toBe("pending");
  expect((await signup({ event: full, mySignup: "going" }))?.signup?.state).toBe("going");
  expect((await signup({ event: full, myCheckedIn: true }))?.signup?.state).toBe("going");
  expect((await signup({ mySignup: "going", phase: "after" }))?.signup?.state).toBe("ended");
  expect((await signup({ mySignup: "pending", phase: "cancelled" }))?.signup?.state).toBe("cancelled");
  await expect(signup({ access: { canView: false } })).rejects.toThrow("Check the selection.");
  await expect(cards.form("draft", "events", "create", "reading")).rejects.toThrow("Check the selection.");
  current = { ...view, event: { ...event, tz: "UTC", allDay: true } };
  expect(await cards.form("draft", "events", "join", "reading")).toMatchObject({ tz: "UTC", allDay: true });
  expect(await cards.form("draft", "events", "create", "reading")).toEqual({ ...display, eventSlug: "reading", tz: "UTC", allDay: true });
  await expect(cards.form("draft", "events", "create", "https://example.test/private")).rejects.toThrow();
  await expect(cards.form("draft", "events", "create", "../private")).rejects.toThrow();
  current = {
    ...view,
    access: { canView: true, canEdit: true },
    event: { ...event, scope: "link", checkin: "host", plan: 5 },
    capabilities: ["live"],
  };
  expect(await cards.form("draft", "events", "update", "reading")).toEqual({
    ...display,
    eventSettings: { scope: "link", approve: false, checkin: "host", plan: 5, cap: 8 },
  });
  expect(await cards.form("draft", "events", "saveRules", "reading")).toEqual({
    ...display,
    eventSettings: { approve: false, checkin: "host", plan: 5, live: true },
  });
  current = { ...view, access: { canView: true, canEdit: false } };
  await expect(cards.form("draft", "events", "update", "reading")).rejects.toThrow();
});

test("venue reads follow only the declared local command and drop private fields and late pages", async () => {
  const snap: CardSnapshot = {
    city: "city",
    me: "ada",
    activeBot: { scope: "self", id: "pol", plugins: ["library"] },
    canManageCity: true,
    active: { job: "draft", owner: "ada", bot: "pol", scope: "self", deliverables: [] },
    disabledPlugins: [],
    plugins: [],
  };
  let current = snap;
  let change = false;
  let confirm = false;
  const calls: unknown[] = [];
  const { cards } = deviceCards(
    interactionQueue(),
    () => current,
    {
      async listApps() {
        return [];
      },
      async describeApp() {
        return {
          app: "library",
          title: "Library",
          summary: "",
          commands: {
            reserve: {
              doc: "Reserve",
              effect: "write",
              confirm: true,
              args: {
                type: "map",
                fields: { office: { type: "string" } },
                interaction: { action: "book", fields: { office: { control: "place", source: "locations", localOnly: true } } },
              },
            },
            locations: {
              doc: "Find",
              effect: "read",
              confirm,
              args: { type: "map", fields: { cursor: { type: "string" }, start: { type: "integer" } } },
            },
          },
        };
      },
      async invoke(app, name, args) {
        calls.push([app, name, args]);
        if (!args || !Object.hasOwn(args, "cursor"))
          return { ok: true, data: { items: [{ id: "a", name: "First", author: "hidden" }], nextCursor: "a" } };
        if (change) current = { ...snap, city: "changed" };
        return { ok: true, data: { items: [{ id: "b", name: "Second", state: "busy", description: "hidden" }] } };
      },
    },
    async () => {
      throw new Error("No writes");
    },
  );
  const source = { job: "draft", app: "library", command: "reserve", field: "office" };
  const read = () => cards.venues?.(source, { start: 20 });
  expect(await read()).toEqual([
    { id: "a", name: "First" },
    { id: "b", name: "Second", state: "busy" },
  ]);
  expect(calls).toEqual([
    ["library", "locations", { start: 20 }],
    ["library", "locations", { start: 20, cursor: "a" }],
  ]);
  await expect(cards.addresses?.(source, "test", "en")).rejects.toThrow();
  await expect(cards.venues?.({ ...source, field: "notDeclared" }, {})).rejects.toThrow();
  confirm = true;
  await expect(read()).rejects.toThrow();
  expect(calls).toHaveLength(2);
  confirm = false;
  change = true;
  await expect(read()).rejects.toThrow();
  expect(calls).toHaveLength(4);
});

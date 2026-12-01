import { Cid, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  type AppContext,
  type CityView,
  CONTACT_CHANNELS,
  checkUnit,
  defaultEventFeedbackDef,
  defaultHostApplyDef,
  defaultSpaceScreenDef,
  FormDefs,
  FormEntries,
  type FormField,
  FormReviews,
  foldForms,
  formDefKey,
  formRecordsOf,
  formsUnit,
  normalizeFormAnswers,
  PAGE_SERVICES,
  POL_TYPES,
  resolveSpaceScreenDef,
  submitFormEntry,
  summarizeEventFeedback,
  typeTable,
  validateFormAnswers,
} from "../src/index.ts";
import { start } from "../src/testing.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const CURATOR = "did:zu:curator";
const HOST = "did:zu:host";
const VISITOR = "did:zu:visitor";
const OTHER = "did:zu:other";
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

const cityView: CityView = {
  did: CITY,
  label: "Zuzalu CM",
  me: COORD,
  resident: true,
  roles: ["coordinator"],
  residents: [COORD, CURATOR, HOST],
  holders: { coordinator: [COORD], curator: [CURATOR], inviter: [] },
  loaded: true,
};

const seedFields = (fields: readonly FormField[]) =>
  fields.map((f) => ({
    id: f.id,
    kind: f.kind,
    label: f.label,
    ...(f.required !== undefined ? { required: f.required } : {}),
    ...(f.placeholder !== undefined ? { placeholder: f.placeholder } : {}),
    ...(f.options !== undefined ? { options: [...f.options] } : {}),
  }));

function makeHeld(n: number, by: string, type: string, key: string, body: ValueMap, at = NOW + n, to = CITY, pending = false) {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + (n % 26))}a`);
  return {
    cid,
    ...(pending ? { pending: true as const } : {}),
    header: {
      $type: "record" as const,
      v: 1 as const,
      by,
      to,
      type,
      key,
      at,
      prev: [],
      body: cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body,
  };
}

const dummyApp = {
  name: "forms-probe",
  inject: { required: [...PAGE_SERVICES] } as const,
  grants: { keys: { types: ["form/def", "form/entry", "form/review"] } },
  apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>) {
    ctx.views.show("forms-probe", { store: ctx.store });
  },
};

describe("form types and schemas", () => {
  test("POL_TYPES declares form/def, form/entry and form/review", () => {
    const table = typeTable({ pol: POL_TYPES });
    expect(table.get("form/def")).toMatchObject({ word: "表单", reach: "public", growth: "state" });
    expect(table.get("form/entry")).toMatchObject({ word: "表单", reach: "public", growth: "state" });
    expect(table.get("form/review")).toMatchObject({ word: "表单", reach: "public", growth: "state", sign: "office" });
  });

  test("validates FormDefs, FormEntries and FormReviews bodies strictly", () => {
    const def = defaultEventFeedbackDef(`${HOST}~ev1`, "Workshop");
    expect(
      FormDefs.fits({
        scope: def.scope,
        target: def.target,
        title: def.title,
        open: true,
        fields: [...def.fields],
      }),
    ).toBe(true);
    expect(
      FormDefs.fits({
        scope: "unknown-scope",
        target: "t1",
        title: "x",
        open: true,
        fields: [],
      }),
    ).toBe(false);

    expect(
      FormEntries.fits({
        form: formDefKey("host-apply", CITY),
        target: CITY,
        answers: {
          name: "Alice",
          contact: { channel: "WhatsApp", value: "+66812345678" },
          background: "Organized 3 meetups",
          topic: "Open source AI salon",
        },
        at: NOW,
      }),
    ).toBe(true);

    expect(
      FormEntries.fits({
        form: formDefKey("space-screen", "podcast"),
        target: "podcast",
        answers: { topic: "Weekly chat", count: 4 },
        at: NOW,
        ref: `${VISITOR}~hold-1`,
      }),
    ).toBe(true);

    expect(
      FormEntries.fits({
        form: formDefKey("event-feedback", "e1"),
        target: "e1",
        answers: { overall: 6 },
        at: NOW,
      }),
    ).toBe(false);

    expect(FormReviews.fits({ entry: `${VISITOR}~k1`, status: "wait" })).toBe(true);
    expect(FormReviews.fits({ entry: `${VISITOR}~k1`, status: "ok", note: "WhatsApp verified" })).toBe(true);
    expect(FormReviews.fits({ entry: `${VISITOR}~k1`, status: "invalid" })).toBe(false);
  });
});

describe("default form templates and answer validation", () => {
  test("defaultEventFeedbackDef includes all required rating and open text fields", () => {
    const def = defaultEventFeedbackDef("ev-1", "City Town Hall");
    expect(def.scope).toBe("event-feedback");
    expect(def.target).toBe("ev-1");
    expect(def.open).toBe(true);
    expect(def.fields.map((f) => [f.id, f.kind, f.required ?? false])).toEqual([
      ["overall", "rating", true],
      ["communication", "rating", true],
      ["support", "rating", true],
      ["highlights", "textarea", false],
      ["issues", "textarea", false],
    ]);
  });

  test("defaultHostApplyDef captures name, contact channels, background, topic and optional url", () => {
    const def = defaultHostApplyDef(CITY);
    expect(def.scope).toBe("host-apply");
    expect(def.target).toBe(CITY);
    expect(def.open).toBe(true);
    expect(def.fields.find((f) => f.id === "contact")).toMatchObject({
      kind: "contact",
      required: true,
      options: CONTACT_CHANNELS,
    });
    expect(def.fields.map((f) => [f.id, f.kind])).toEqual([
      ["name", "text"],
      ["contact", "contact"],
      ["background", "textarea"],
      ["topic", "textarea"],
      ["link", "url"],
    ]);
  });

  test("defaultSpaceScreenDef and resolveSpaceScreenDef support default podcast screening and custom form/def overrides", () => {
    const def = defaultSpaceScreenDef();
    expect(def.scope).toBe("space-screen");
    expect(def.id).toBe("space-screen:podcast");
    expect(def.open).toBe(true);
    expect(def.fields.map((f) => [f.id, f.kind, f.required ?? false])).toEqual([
      ["topic", "text", true],
      ["background", "textarea", true],
      ["outline", "url", false],
      ["equipment", "textarea", false],
      ["contact", "contact", false],
    ]);

    const customDef = {
      id: "space-screen:sp-pod",
      scope: "space-screen" as const,
      target: "sp-pod",
      title: "Studio Custom Check",
      open: true,
      custom: true,
      by: COORD,
      at: NOW,
      fields: [{ id: "topic", kind: "text" as const, label: "Topic", required: true }],
    };
    const defs = new Map([[customDef.id, customDef]]);
    expect(resolveSpaceScreenDef({ id: "sp-pod", name: "播客室", screenForm: "space-screen:sp-pod" }, defs)).toEqual(customDef);
    expect(resolveSpaceScreenDef({ id: "sp-pod", name: "播客室" }, defs)).toEqual(customDef);
    expect(resolveSpaceScreenDef({ id: "sp-other", name: "播客室" }, defs)).toEqual(def);
  });

  test("validateFormAnswers and normalizeFormAnswers enforce bounds and drop blank optional answers", () => {
    const feedback = defaultEventFeedbackDef("ev-1");
    expect(validateFormAnswers(feedback.fields, { overall: 0, communication: 5, support: 6 })).toMatchObject({
      overall: expect.any(String),
      support: expect.any(String),
    });

    const host = defaultHostApplyDef(CITY);
    expect(
      validateFormAnswers(host.fields, {
        name: "   ",
        contact: { channel: "Telegram", value: "" },
        background: "Organized workshops",
        topic: "Decentralized web",
        link: "ftp://bad.example",
      }),
    ).toMatchObject({
      name: expect.any(String),
      contact: expect.any(String),
      link: expect.any(String),
    });

    const clean = normalizeFormAnswers(host.fields, {
      name: "  Alice  ",
      contact: { channel: "WhatsApp", value: "  +66123  " },
      background: " Ran salons ",
      topic: " P2P city ",
      link: "   ",
    });
    expect(clean).toEqual({
      name: "Alice",
      contact: { channel: "WhatsApp", value: "+66123" },
      background: "Ran salons",
      topic: "P2P city",
    });
  });
});

describe("formsUnit, foldForms and summarizeEventFeedback", () => {
  test("formsUnit passes checkUnit order-invariance and filters unrelated records", () => {
    const evDefKey = formDefKey("event-feedback", `${HOST}~e1`);
    const applyDefKey = formDefKey("host-apply", CITY);
    const entryKey = "k1";
    const entryRef = `${VISITOR}~${entryKey}`;

    const res = checkUnit(
      formsUnit(CITY),
      [
        makeHeld(1, COORD, "form/def", applyDefKey, {
          scope: "host-apply",
          target: CITY,
          title: "Host Application",
          open: true,
          fields: seedFields(defaultHostApplyDef(CITY).fields),
        }),
        makeHeld(2, VISITOR, "form/entry", evDefKey, {
          form: evDefKey,
          target: `${HOST}~e1`,
          answers: { overall: 5, communication: 4, support: 5, highlights: "Great Q&A" },
          at: NOW + 20,
        }),
        makeHeld(3, VISITOR, "form/entry", entryKey, {
          form: applyDefKey,
          target: CITY,
          answers: {
            name: "Vee",
            contact: { channel: "Email", value: "vee@example.org" },
            background: "Community lead",
            topic: "Chiang Mai Walk",
          },
          at: NOW + 30,
        }),
        makeHeld(4, CURATOR, "form/review", entryRef, {
          entry: entryRef,
          status: "ok",
          note: "Chatted on Email",
        }),
      ],
      [
        makeHeld(5, OTHER, "other/type", "x", { ok: true }),
        makeHeld(6, VISITOR, "form/entry", "elsewhere", { form: "x", target: "y", answers: {}, at: NOW }, NOW + 6, "did:zu:other"),
      ],
    );

    const folded = res.fold(cityView);
    expect(folded.defs.get(applyDefKey)?.open).toBe(true);
    expect(folded.entries).toHaveLength(2);
    const app = folded.entries.find((e) => e.id === entryRef);
    expect(app).toMatchObject({ scope: "host-apply", status: "ok", note: "Chatted on Email", reviewBy: CURATOR });
  });

  test("foldForms enforces authority on form/def and form/review under arbitrary record permutations", () => {
    const applyKey = formDefKey("host-apply", CITY);
    const fbKey = formDefKey("event-feedback", `${HOST}~e1`);
    const entryRef = `${VISITOR}~app1`;
    const records = [
      makeHeld(1, VISITOR, "form/def", applyKey, {
        scope: "host-apply",
        target: CITY,
        title: "Hijacked",
        open: false,
        fields: seedFields(defaultHostApplyDef(CITY).fields),
      }),
      makeHeld(2, HOST, "form/def", fbKey, {
        scope: "event-feedback",
        target: `${HOST}~e1`,
        title: "Workshop Feedback",
        open: true,
        fields: seedFields(defaultEventFeedbackDef(`${HOST}~e1`).fields),
      }),
      makeHeld(3, VISITOR, "form/entry", "app1", {
        form: applyKey,
        target: CITY,
        answers: {
          name: "Vee",
          contact: { channel: "Telegram", value: "@vee" },
          background: "Salon organizer",
          topic: "Music Jam",
        },
        at: NOW + 100,
      }),
      makeHeld(4, OTHER, "form/review", entryRef, {
        entry: entryRef,
        status: "no",
        note: "Fake reviewer",
      }),
      makeHeld(5, COORD, "form/review", entryRef, {
        entry: entryRef,
        status: "ok",
        note: "Verified by coordinator",
      }),
    ];

    const baseline = foldForms(formRecordsOf(records, CITY), cityView, {
      allowDef: (def) => (def.body.scope === "event-feedback" ? def.by === HOST : false),
    });

    fc.assert(
      fc.property(fc.shuffledSubarray(records, { minLength: records.length, maxLength: records.length }), (shuffled) => {
        const current = foldForms(formRecordsOf(shuffled, CITY), cityView, {
          allowDef: (def) => (def.body.scope === "event-feedback" ? def.by === HOST : false),
        });
        expect(current.defs).toEqual(baseline.defs);
        expect(current.entries).toEqual(baseline.entries);
      }),
      { numRuns: 30 },
    );

    expect(baseline.defs.has(applyKey)).toBe(false);
    expect(baseline.defs.get(fbKey)?.by).toBe(HOST);
    expect(baseline.entries[0]).toMatchObject({ status: "ok", note: "Verified by coordinator", reviewBy: COORD });
  });

  test("summarizeEventFeedback computes exact averages and counts across generated ratings", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            overall: fc.integer({ min: 1, max: 5 }),
            communication: fc.integer({ min: 1, max: 5 }),
            support: fc.integer({ min: 1, max: 5 }),
            pending: fc.boolean(),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        (rows) => {
          const evId = `${HOST}~ev1`;
          const entries = rows.map((row, idx) => ({
            id: `did:zu:u${idx}~event-feedback:${evId}`,
            by: `did:zu:u${idx}`,
            key: `event-feedback:${evId}`,
            at: NOW + idx,
            form: `event-feedback:${evId}`,
            target: evId,
            scope: "event-feedback" as const,
            answers: { overall: row.overall, communication: row.communication, support: row.support },
            pending: row.pending,
            status: "wait" as const,
            note: "",
            reviewBy: "",
            reviewAt: 0,
            reviewRec: "",
          }));
          const summary = summarizeEventFeedback(entries, evId);
          expect(summary.count).toBe(rows.length);
          expect(summary.pendingCount).toBe(rows.filter((r) => r.pending).length);
          const mean = (k: "overall" | "communication" | "support") => rows.reduce((sum, r) => sum + r[k], 0) / rows.length;
          expect(summary.averages.overall).toBeCloseTo(mean("overall"), 10);
          expect(summary.averages.communication).toBeCloseTo(mean("communication"), 10);
          expect(summary.averages.support).toBeCloseTo(mean("support"), 10);
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("submitFormEntry helper", () => {
  test("writes valid form/entry for event-feedback, host-apply, and space-screen ref", async () => {
    const device = start(dummyApp, { me: VISITOR, residents: [COORD, HOST], now: NOW });
    const { store } = device.model<{ store: Parameters<typeof submitFormEntry>[0] }>("forms-probe");
    const fbDef = defaultEventFeedbackDef(`${HOST}~e1`, "Workshop");

    const fbWritten = await submitFormEntry(store, {
      def: fbDef,
      city: CITY,
      at: NOW,
      answers: {
        overall: 5,
        communication: 4,
        support: 5,
        highlights: "Smooth check-in",
        issues: "",
      },
    });
    expect(fbWritten.key).toBe(`event-feedback:${HOST}~e1`);

    const podcastDef = {
      id: formDefKey("space-screen", "podcast"),
      scope: "space-screen" as const,
      target: "podcast",
      title: "Podcast Room Screening",
      open: true,
      fields: [{ id: "topic", kind: "text" as const, label: "Topic", required: true }],
    };
    const holdRef = `${VISITOR}~hold-99`;
    const podWritten = await submitFormEntry(store, {
      def: podcastDef,
      city: CITY,
      at: NOW + 10,
      target: holdRef,
      ref: holdRef,
      by: VISITOR,
      answers: { topic: "Episode 12" },
    });
    expect(device.records("form/entry")).toHaveLength(2);
    expect(device.records("form/entry")[1]?.body).toMatchObject({
      form: formDefKey("space-screen", "podcast"),
      target: holdRef,
      ref: holdRef,
      answers: { topic: "Episode 12" },
      at: NOW + 10,
    });
    expect(podWritten.id).toBe(`${VISITOR}~${podWritten.key}`);

    await expect(
      submitFormEntry(store, {
        def: { ...fbDef, open: false },
        city: CITY,
        at: NOW + 20,
        answers: { overall: 5, communication: 5, support: 5 },
      }),
    ).rejects.toThrow("已关闭");
  });
});

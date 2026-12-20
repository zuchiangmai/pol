import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActionOutcome, defaultEventFeedbackDef, defaultHostApplyDef, foldForms, formRecordsOf, unwrapOutcome } from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { appId, codeCid, type Listing, manifestOf, type RecordClient, readCity } from "@pol/device";
import { profiles } from "@pol/profiles";
import {
  Cid,
  createGenesis,
  hasRole,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");

let freshListing!: Listing;
let dir: string;
let hostApp: App | undefined;
const devices: App[] = [];
let city: string;
let origin: string;
let directory: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function createPerson(): Promise<{ did: string; signer: ReturnType<typeof secretKeySigner> }> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
}

beforeAll(async () => {
  const built = await buildApp(join(MARKET, "events"));
  const manifest = manifestOf(built.code);
  freshListing = {
    id: appId("pol", built.name),
    cid: codeCid(built.code),
    publisher: "pol",
    name: built.name,
    title: built.title,
    summary: built.summary,
    version: built.version,
    notes: "",
    code: built.code,
    grants: manifest.grants,
    services: [],
    category: built.category,
    icon: built.icon,
    color: built.color,
    for: [],
    desk: built.desk,
    at: 0,
  };
}, 30_000);

afterEach(async () => {
  for (const app of devices.splice(0)) await app.dispose();
  if (hostApp) {
    await hostApp.dispose();
    hostApp = undefined;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("signed-out visitor, signed-in visitor, pending waiting member, and official resident can all submit feedback and host applications to host", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-events-forms-roles-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  const coordSigner = secretKeySigner(randomSecretKey());
  const coordGenesis = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [coordSigner.pub] });
  const coordinator = { did: coordGenesis.did, signer: coordSigner };

  const hostLayer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
      { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
      { op: "config", id: "did", config: { data: dir, directory, dev: true } },
      { op: "config", id: "records", config: { data: dir } },
      {
        op: "config",
        id: "cities",
        config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "manual", appoint: [coordinator.did] },
      },
    ],
  };
  hostApp = await boot(profiles.dev, [hostLayer]);
  await submitOperation(directory, coordinator.did, coordGenesis.op);
  city = hostApp.ctx.get("cities")?.city() as string;

  const startActorDevice = async (identity?: { did: string; signer: ReturnType<typeof secretKeySigner> }) => {
    const app = await boot(
      profiles.device,
      [
        {
          source: "test",
          patches: [
            { op: "config", id: "log", config: { level: 0 } },
            { op: "disabled", id: "host", disabled: true },
            { op: "disabled", id: "confirm", disabled: true },
            { op: "config", id: "link", config: { origin } },
            { op: "config", id: "store", config: { directory, dev: true } },
            { op: "config", id: "city", config: { city, label: "测试城" } },
            { op: "config", id: "sync", config: { city, firstReadMs: 0, settleMs: 10 } },
          ],
        },
      ],
      { modules: deviceModules },
    );
    devices.push(app);
    if (identity) app.ctx.get("keys")?.load(identity);
    await app.ctx.get("apps")?.install(freshListing, city, freshListing.grants, true);
    await app.loader.await();
    return app;
  };

  const coordDevice = await startActorDevice(coordinator);
  const coordStore = coordDevice.ctx.get("store") as RecordClient;

  await coordDevice.ctx.intercept("keys", { types: [ROLE_TYPE] }).use({
    name: "coordinator-join",
    inject: ["store"],
    async apply(ctx: Context) {
      await ctx.store.write({
        type: ROLE_TYPE,
        key: "coord-join",
        to: city,
        body: { who: coordinator.did, kind: "resident", ok: true },
      });
    },
  });
  await vi.waitFor(
    async () => {
      const { state } = await readCity(coordStore, city);
      expect(state.residents.has(coordinator.did)).toBe(true);
      expect(hasRole(state, coordinator.did, "coordinator")).toBe(true);
    },
    { timeout: 5000 },
  );

  const eventId = `${coordinator.did}~e1`;
  await coordDevice.ctx.intercept("keys", { types: ["ev/event"] }).use({
    name: "seed-event",
    inject: ["store"],
    async apply(ctx: Context) {
      await ctx.store.write({
        type: "ev/event",
        key: "e1",
        to: city,
        body: {
          title: "Sound Walk",
          about: "Field recording walk",
          place: "Studio",
          start: Date.now() - 7_200_000,
          end: Date.now() - 3_600_000,
          tz: "Asia/Bangkok",
          scope: "public",
        },
      });
    },
  });

  type SubmitModel = {
    readonly sources: { readonly events: { getSnapshot(): { readonly world: ReadonlyMap<string, unknown> } } };
    readonly commands: {
      readonly submitForm: {
        run(opts: {
          def: ReturnType<typeof defaultHostApplyDef> | ReturnType<typeof defaultEventFeedbackDef>;
          answers: Record<string, unknown>;
        }): Promise<ActionOutcome<{ id: string; key: string }>>;
      };
    };
  };

  const syncEvent = async (app: App, model: SubmitModel) => {
    await vi.waitFor(
      async () => {
        await app.ctx.get("sync")?.now({ to: city, type: "ev/event", all: true });
        expect(model.sources.events.getSnapshot().world.has(eventId)).toBe(true);
      },
      { timeout: 5000 },
    );
  };

  const guestDevice = await startActorDevice();
  let askedIdentity = 0;
  guestDevice.ctx.on("store/no-identity", () => {
    askedIdentity += 1;
    return undefined;
  });
  const guestModel = guestDevice.ctx.get("model.events") as SubmitModel;
  expect(typeof guestModel.commands.submitForm.run).toBe("function");
  await expect(
    unwrapOutcome(
      guestModel.commands.submitForm.run({
        def: defaultHostApplyDef(city),
        answers: {
          name: "Anon",
          contact: { channel: "Telegram", value: "@anon" },
          background: "Organized salons",
          topic: "Open Studio",
        },
      }),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(askedIdentity).toBe(1);

  const signedInVisitor = await createPerson();
  guestDevice.ctx.get("keys")?.load(signedInVisitor);
  expect((await readCity(guestDevice.ctx.get("store") as RecordClient, city)).state.residents.has(signedInVisitor.did)).toBe(false);
  await unwrapOutcome(
    guestModel.commands.submitForm.run({
      def: defaultHostApplyDef(city),
      answers: {
        name: "External Visitor",
        contact: { channel: "WhatsApp", value: "+66810000001" },
        background: "Organized music circles",
        topic: "Acoustic Lab",
      },
    }),
  );
  await syncEvent(guestDevice, guestModel);
  await expect(
    unwrapOutcome(
      guestModel.commands.submitForm.run({
        def: defaultEventFeedbackDef(`${coordinator.did}~missing`, "Missing event"),
        answers: { overall: 5, communication: 5, support: 4 },
      }),
    ),
  ).rejects.toMatchObject({ code: "not_found" });
  await unwrapOutcome(
    guestModel.commands.submitForm.run({
      def: defaultEventFeedbackDef(eventId, "Sound Walk"),
      answers: { overall: 5, communication: 5, support: 4, highlights: "Great acoustics" },
    }),
  );

  const waitingMember = await createPerson();
  const waitingDevice = await startActorDevice(waitingMember);
  await vi.waitFor(
    async () => {
      await waitingDevice.ctx.get("sync")?.now({ to: city, type: ROLE_TYPE, all: true });
      expect(hasRole((await readCity(waitingDevice.ctx.get("store") as RecordClient, city)).state, coordinator.did, "coordinator")).toBe(
        true,
      );
    },
    { timeout: 5000 },
  );
  await waitingDevice.ctx.intercept("keys", { types: [ROLE_TYPE] }).use({
    name: "join-manual",
    inject: ["store"],
    async apply(ctx: Context) {
      const latest = (await readCity(ctx.store, city)).chain.at(-1)?.cid;
      await ctx.store.write({
        type: ROLE_TYPE,
        key: "wait-join",
        to: city,
        body: { who: waitingMember.did, kind: "resident", ok: true },
        prev: latest ? [latest] : [],
      });
    },
  });
  await vi.waitFor(
    async () => {
      await coordDevice.ctx.get("sync")?.now({ to: city, type: ROLE_TYPE, all: true });
      expect((await coordStore.query({ to: city, type: ROLE_TYPE, all: true })).some((r) => r.header.by === waitingMember.did)).toBe(true);
    },
    { timeout: 5000 },
  );
  expect((await readCity(waitingDevice.ctx.get("store") as RecordClient, city)).state.residents.has(waitingMember.did)).toBe(false);
  const waitingModel = waitingDevice.ctx.get("model.events") as SubmitModel;
  await syncEvent(waitingDevice, waitingModel);
  await unwrapOutcome(
    waitingModel.commands.submitForm.run({
      def: defaultHostApplyDef(city),
      answers: {
        name: "Waiting Applicant",
        contact: { channel: "Email", value: "wait@example.org" },
        background: "Pop-up co-working host",
        topic: "Builder Salon",
      },
    }),
  );
  await unwrapOutcome(
    waitingModel.commands.submitForm.run({
      def: defaultEventFeedbackDef(eventId, "Sound Walk"),
      answers: { overall: 4, communication: 4, support: 5, highlights: "Warm space" },
    }),
  );

  const officialResident = await createPerson();
  const residentDevice = await startActorDevice(officialResident);
  await vi.waitFor(
    async () => {
      await residentDevice.ctx.get("sync")?.now({ to: city, type: ROLE_TYPE, all: true });
      expect(hasRole((await readCity(residentDevice.ctx.get("store") as RecordClient, city)).state, coordinator.did, "coordinator")).toBe(
        true,
      );
    },
    { timeout: 5000 },
  );
  await residentDevice.ctx.intercept("keys", { types: [ROLE_TYPE] }).use({
    name: "resident-join",
    inject: ["store"],
    async apply(ctx: Context) {
      const latest = (await readCity(ctx.store, city)).chain.at(-1)?.cid;
      await ctx.store.write({
        type: ROLE_TYPE,
        key: "res-join",
        to: city,
        body: { who: officialResident.did, kind: "resident", ok: true },
        prev: latest ? [latest] : [],
      });
    },
  });
  let joinCid!: Cid;
  await vi.waitFor(
    async () => {
      await coordDevice.ctx.get("sync")?.now({ to: city, type: ROLE_TYPE, all: true });
      const found = (await coordStore.query({ to: city, type: ROLE_TYPE, all: true })).find((r) => r.header.by === officialResident.did);
      expect(found).toBeDefined();
      joinCid = Cid.parse(String(found?.cid));
    },
    { timeout: 5000 },
  );
  await coordDevice.ctx.intercept("keys", { types: [ROLE_TYPE] }).use({
    name: "admit-resident",
    inject: ["store"],
    async apply(ctx: Context) {
      const latest = (await readCity(ctx.store, city)).chain.at(-1)?.cid;
      await ctx.store.write({
        type: ROLE_TYPE,
        key: `res-${Date.now()}`,
        to: city,
        body: { who: officialResident.did, kind: "resident", ok: true },
        prev: latest ? [latest, joinCid] : [joinCid],
      });
    },
  });
  await vi.waitFor(
    async () => {
      await residentDevice.ctx.get("sync")?.now({ to: city, type: ROLE_TYPE, all: true });
      expect((await readCity(residentDevice.ctx.get("store") as RecordClient, city)).state.residents.has(officialResident.did)).toBe(true);
    },
    { timeout: 5000 },
  );
  const residentModel = residentDevice.ctx.get("model.events") as SubmitModel;
  await syncEvent(residentDevice, residentModel);
  await unwrapOutcome(
    residentModel.commands.submitForm.run({
      def: defaultHostApplyDef(city),
      answers: {
        name: "Full Resident",
        contact: { channel: "Telegram", value: "@resident" },
        background: "Resident workshop facilitator",
        topic: "Zuzalu Demo Night",
      },
    }),
  );
  await unwrapOutcome(
    residentModel.commands.submitForm.run({
      def: defaultEventFeedbackDef(eventId, "Sound Walk"),
      answers: { overall: 5, communication: 5, support: 5, highlights: "Smooth delivery" },
    }),
  );

  await vi.waitFor(
    async () => {
      await coordDevice.ctx.get("sync")?.now({ to: city, type: "form/*" });
      const held = await coordStore.query({ to: city, type: "form/*" });
      const cityState = (await readCity(coordStore, city)).state;
      const roleHolders = (role: "coordinator" | "curator" | "inviter") =>
        [...cityState.roles.entries()].filter(([, set]) => set.has(role)).map(([did]) => did);
      const folded = foldForms(formRecordsOf(held, city), {
        did: city,
        label: "测试城",
        me: coordinator.did,
        resident: true,
        roles: ["coordinator"],
        loaded: true,
        residents: [...cityState.residents],
        holders: {
          coordinator: roleHolders("coordinator"),
          curator: roleHolders("curator"),
          inviter: roleHolders("inviter"),
        },
      });
      const submitters = new Set(folded.entries.map((entry) => `${entry.scope}:${entry.by}`));
      expect(submitters.has(`host-apply:${signedInVisitor.did}`)).toBe(true);
      expect(submitters.has(`event-feedback:${signedInVisitor.did}`)).toBe(true);
      expect(submitters.has(`host-apply:${waitingMember.did}`)).toBe(true);
      expect(submitters.has(`event-feedback:${waitingMember.did}`)).toBe(true);
      expect(submitters.has(`host-apply:${officialResident.did}`)).toBe(true);
      expect(submitters.has(`event-feedback:${officialResident.did}`)).toBe(true);
    },
    { timeout: 10_000 },
  );
}, 45_000);

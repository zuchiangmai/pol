import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cityKeys, deliver, Storage as HostStorage, madeBlobs, openBlob, Services, staticKeys } from "@pol/host";
import { DemosServer } from "@pol/srv-demos";
import { type MeterSpec, memoryLimits, type Provider, Quota, QuotaLedger } from "@pol/svc-kit";
import {
  bodyCid,
  CAP_GRANT_TYPE,
  type Cid,
  encode,
  type Header,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import { afterEach, vi } from "vitest";
import { obey, type Script, scripted, tell } from "../../srv-demos/test/support.ts";
import { apply, Config } from "../src/index.ts";

export const CITY = "did:zu:testcity2222222222222222";
export const CAROL = "did:zu:carol2222222222222222222";
export const ALICE = "did:zu:alice2222222222222222222";
export const BOB = "did:zu:bobbb2222222222222222222";
const PEOPLE = [CITY, CAROL, ALICE, BOB];

const openServer = DemosServer.open.bind(DemosServer);
interface Reply {
  readonly items: readonly { readonly workId: string; readonly payloadJson: string }[];
  readonly item: { readonly status: string };
  readonly artifacts: readonly unknown[];
  readonly bot: { readonly agentDid: string };
  readonly textPreview: string;
  readonly revision: string;
  readonly uploadId: string;
  readonly threadId: string;
}

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

export function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "svc-city-mcp-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export async function openCity(root = makeRoot(), script: Script = obey, settings: { readonly tokensPerDay?: number } = {}) {
  const storage = new HostStorage(root);
  const signers = new Map(PEOPLE.map((did) => [did, secretKeySigner(randomSecretKey())]));
  const keys = staticKeys(Object.fromEntries([...signers].map(([did, signer]) => [did, [signer.pub]])));
  const services = new Services();
  let clock = Math.trunc(storage.now()) - 1_000;

  const sign = async (by: string, type: string, key: string, body: ValueMap, to = CITY): Promise<Header> => {
    const signer = signers.get(by);
    if (!signer) throw new Error(`No key for ${by}`);
    clock += 1;
    return signRecord({ by, to, type, key, at: clock, body: bodyCid(body) }, signer);
  };
  const keep = async (header: Header, body: ValueMap) => {
    const cid = recordCid(header);
    const stats = await deliver({ storage, keys }, { recs: [header], blocks: { [bodyCid(body).toString()]: body } });
    return { stat: stats[cid.toString()] ?? "bad", cid };
  };
  const put = async (by: string, type: string, key: string, body: ValueMap) => {
    const { stat, cid } = await keep(await sign(by, type, key, body), body);
    if (stat !== "ok") throw new Error(`${type} ${key} was not kept: ${stat}`);
    return cid;
  };
  const state = {
    residents: new Set([CAROL, ALICE, BOB]),
    roles: new Map([[CAROL, new Set(["coordinator"])]]),
    seatDids: new Map(),
    openSeats: new Map(),
  };

  const quota = new Quota({
    ledger: new QuotaLedger(join(root, "quota.sqlite")),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => ["resident"], aliases: () => new Map() },
  });

  const ctx = new Context();
  Object.assign(ctx, {
    records: {
      storage,
      keys,
      dev: false,
      madeBlobs: (tag: string) => madeBlobs(storage, tag),
      openBlob: (cid: Cid) => openBlob(storage.root, cid),
      cityKeys: (city: string) => cityKeys(storage.root, city),
      deliver: (request: ValueMap) => deliver({ storage, keys }, request),
    },
    cities: {
      city: () => CITY,
      state: () => state,
      terms: () => [],
      putRecord: async (type: string, key: string, body: ValueMap) => keep(await sign(CITY, type, key, body), body),
    },
    quota: { city: quota, meter: (spec: MeterSpec) => quota.register(spec).meter },
    svc: { services, provide: (city: string, provider: Provider) => services.load(city, provider) },
  });

  let demos!: DemosServer;
  vi.spyOn(DemosServer, "open").mockImplementation(async (options) => {
    demos = await openServer({ ...options, ...scripted(script) });
    return demos;
  });
  await apply(ctx, Config({ keyEnv: "POL_TEST_NO_KEY", exeTokenEnv: "POL_TEST_NO_TOKEN", ...settings }));

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await demos.close();
    await ctx.fiber.dispose();
    quota.ledger.close();
    storage.close();
  };
  cleanups.push(close);

  const as = (asker: string | undefined, service = "demos") => {
    const provider = services.get(CITY, service);
    if (!provider) throw new Error(`No service ${service}`);
    return async (call: string, args: Record<string, unknown> = {}) =>
      (await provider.call(call, args as ValueMap, { to: CITY, ...(asker !== undefined ? { asker } : {}) })) as unknown as Reply;
  };
  const recordOf = (by: string, type: string, key: string) => storage.existing(by)?.current(type, key);

  return {
    ctx,
    demos,
    services,
    quota,
    sign,
    keep,
    put,
    close,
    as,
    recordOf,
    ask: (who: string, threadId: string, tool: string, args: Record<string, unknown>) => {
      const code = `return await mcp({ action: "call", server: "pol", tool: ${JSON.stringify(tool)}, args: ${JSON.stringify(args)} });`;
      return tell(demos, who, threadId, "codemode", { code });
    },
    pass: (by: string, agentDid: string, can: string[]) => put(by, CAP_GRANT_TYPE, `pass-${can.length}-${clock}`, { who: agentDid, can }),
  };
}

export const envelope = (header: Header, body: ValueMap): string =>
  JSON.stringify({ headerHex: toHex(encode(header)), bodyHex: toHex(encode(body)) });

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { Layer } from "@pol/boot";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/contract/city";
import { appId, DEFAULT_TYPE } from "@pol/contract/market";
import {
  asHeader,
  bodyCid,
  type Cid,
  createGenesis,
  decode,
  encode,
  fromHex,
  type Header,
  isValueMap,
  type PlcOperation,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  submitOperation,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { createServer as createViteServer, type ViteDevServer } from "vite";

export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface FuzzUiOptions {
  readonly url: string | undefined;
  readonly timeLimit: string;
  readonly specFile: string;
  readonly headless: boolean;
  readonly exitOnViolation: boolean;
  readonly seedCity: boolean;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly outputPath: string | undefined;
  readonly extraArgs: readonly string[];
}

export interface DevFuzzPorts {
  readonly hostPort: number;
  readonly dirPort: number;
  readonly webPort: number;
}

export interface FuzzSeedIdentity {
  readonly role: "coordinator" | "resident";
  readonly handle: string;
  readonly name: string;
  readonly did: string;
  readonly secret: string;
  readonly pub: string;
  readonly op: PlcOperation;
}

export interface SignedFuzzRecord {
  readonly label: string;
  readonly cid: Cid;
  readonly header: Header;
  readonly body: ValueMap;
}

export interface BuildFuzzCitySeedInput {
  readonly cityDid: string;
  readonly citySecret: string;
  readonly now?: number;
  readonly initialHead?: { readonly cid: Cid; readonly at: number };
}

export interface FuzzCitySeedPlan {
  readonly cityDid: string;
  readonly coordinator: FuzzSeedIdentity;
  readonly resident: FuzzSeedIdentity;
  readonly governance: readonly SignedFuzzRecord[];
  readonly content: readonly SignedFuzzRecord[];
}

export interface SeedFuzzCityOptions {
  readonly hostOrigin: string;
  readonly dirOrigin: string;
  readonly cityDid: string;
  readonly cityKeyFile: string;
  readonly now?: number;
}

export interface SeedFuzzCityResult {
  readonly cityDid: string;
  readonly coordinatorDid: string;
  readonly residentDid: string;
  readonly operations: number;
  readonly records: number;
}

function parseViewportDimension(raw: string | undefined, flag: string): number {
  if (raw === undefined || !/^[1-9][0-9]{0,4}$/.test(raw)) {
    throw new Error(`${flag} expects a positive integer pixel value`);
  }
  return Number(raw);
}

export function parseFuzzUiArgs(argv: readonly string[], envUrl?: string): FuzzUiOptions {
  let url = envUrl && envUrl.trim().length > 0 ? envUrl.trim() : undefined;
  let timeLimit = "30s";
  let specFile = "scripts/bombadil-ui.ts";
  let headless = true;
  let exitOnViolation = true;
  let seedCity = true;
  let width: number | undefined;
  let height: number | undefined;
  let outputPath: string | undefined;
  const extraArgs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--") {
      extraArgs.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--url" && argv[i + 1]) {
      url = argv[i + 1];
      i += 1;
    } else if (arg === "--time-limit" && argv[i + 1]) {
      timeLimit = argv[i + 1] ?? timeLimit;
      i += 1;
    } else if (arg === "--spec" && argv[i + 1]) {
      specFile = argv[i + 1] ?? specFile;
      i += 1;
    } else if (arg === "--output-path" && argv[i + 1]) {
      outputPath = argv[i + 1];
      i += 1;
    } else if (arg === "--headed") {
      headless = false;
    } else if (arg === "--headless") {
      headless = true;
    } else if (arg === "--keep-going") {
      exitOnViolation = false;
    } else if (arg === "--exit-on-violation") {
      exitOnViolation = true;
    } else if (arg === "--seed-city") {
      seedCity = true;
    } else if (arg === "--empty-city" || arg === "--no-seed-city") {
      seedCity = false;
    } else if (arg === "--mobile") {
      width = MOBILE_VIEWPORT.width;
      height = MOBILE_VIEWPORT.height;
    } else if (arg === "--width") {
      width = parseViewportDimension(argv[i + 1], "--width");
      i += 1;
    } else if (arg === "--height") {
      height = parseViewportDimension(argv[i + 1], "--height");
      i += 1;
    } else {
      extraArgs.push(arg);
    }
  }

  return { url, timeLimit, specFile, headless, exitOnViolation, seedCity, width, height, outputPath, extraArgs };
}

export function buildDevPatchLayer(dataDir: string, ports: DevFuzzPorts): Layer {
  const dirUrl = `http://127.0.0.1:${ports.dirPort}`;
  const webOrigin = `http://localhost:${ports.webPort}`;
  return {
    source: "pol-fuzz-ui",
    patches: [
      { op: "config", id: "http", config: { port: ports.hostPort, hostname: "127.0.0.1" } },
      {
        op: "config",
        id: "devdir",
        config: { port: ports.dirPort, hostname: "127.0.0.1", file: join(dataDir, "directory.jsonl") },
      },
      { op: "config", id: "did", config: { data: dataDir, directory: dirUrl, dev: true } },
      { op: "config", id: "records", config: { data: dataDir } },
      { op: "config", id: "auth", config: { loginPage: `${webOrigin}/login` } },
      {
        op: "config",
        id: "cities",
        config: { keyFile: join(dataDir, "city.json"), create: true, endpoint: webOrigin, admit: "open" },
      },
    ],
  };
}

export function buildBombadilArgs(rootDir: string, origin: string, options: FuzzUiOptions): string[] {
  const args = ["browser", "test"];
  if (options.headless) args.push("--headless");
  if (options.exitOnViolation) args.push("--exit-on-violation");
  args.push("--time-limit", options.timeLimit);
  if (options.width !== undefined) args.push("--width", String(options.width));
  if (options.height !== undefined) args.push("--height", String(options.height));
  if (options.outputPath) {
    args.push("--output-path", options.outputPath, "--output-path-overwrite");
  }
  const hasInstrumentJavascript = options.extraArgs.some(
    (arg) => arg === "--instrument-javascript" || arg.startsWith("--instrument-javascript="),
  );
  if (!hasInstrumentJavascript) {
    args.push("--instrument-javascript", "inline");
  }
  args.push(...options.extraArgs);
  const resolvedSpec = isAbsolute(options.specFile) ? options.specFile : resolve(rootDir, options.specFile);
  args.push(origin, resolvedSpec);
  return args;
}

async function mintSeedIdentity(
  role: "coordinator" | "resident",
  handle: string,
  name: string,
): Promise<{ readonly identity: FuzzSeedIdentity; readonly signer: Signer }> {
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const rotation = randomRotationSecret("p256");
  const { did, op } = await createGenesis({
    rotation: rotationKey("p256", rotation),
    zuKeys: [signer.pub],
  });
  return {
    identity: { role, handle, name, did, secret: toHex(secret), pub: signer.pub, op },
    signer,
  };
}

async function signSeedRecord(
  label: string,
  signer: Signer,
  draft: {
    readonly by: string;
    readonly to: string;
    readonly type: string;
    readonly key: string;
    readonly at: number;
    readonly prev?: readonly Cid[];
    readonly body: ValueMap;
  },
): Promise<SignedFuzzRecord> {
  const header = await signRecord(
    {
      by: draft.by,
      to: draft.to,
      type: draft.type,
      key: draft.key,
      at: draft.at,
      prev: draft.prev ? [...draft.prev] : [],
      body: bodyCid(draft.body),
    },
    signer,
  );
  return { label, cid: recordCid(header), header, body: draft.body };
}

export async function buildFuzzCitySeed(input: BuildFuzzCitySeedInput): Promise<FuzzCitySeedPlan> {
  const now = Math.trunc(input.now ?? Date.now());
  const citySigner = secretKeySigner(fromHex(input.citySecret));
  const coordinatorPair = await mintSeedIdentity("coordinator", "fuzz-coordinator", "City Coordinator");
  const residentPair = await mintSeedIdentity("resident", "fuzz-resident", "City Resident");
  const coordinator = coordinatorPair.identity;
  const resident = residentPair.identity;

  let cursorAt = Math.max((input.initialHead?.at ?? 0) + 1, now - 5_000);
  const stepAt = (): number => {
    const at = cursorAt;
    cursorAt += 1;
    return at;
  };

  const joinCoordinator = await signSeedRecord("join-coordinator", coordinatorPair.signer, {
    by: coordinator.did,
    to: input.cityDid,
    type: ROLE_TYPE,
    key: "fuzz-join-coordinator",
    at: stepAt(),
    ...(input.initialHead ? { prev: [input.initialHead.cid] } : {}),
    body: { who: coordinator.did, kind: "resident", ok: true },
  });
  const admitCoordinator = await signSeedRecord("admit-coordinator", citySigner, {
    by: input.cityDid,
    to: input.cityDid,
    type: ROLE_TYPE,
    key: "fuzz-admit-coordinator",
    at: stepAt(),
    prev: [joinCoordinator.cid],
    body: { who: coordinator.did, kind: "resident", ok: true },
  });
  const grantCoordinator = await signSeedRecord("grant-coordinator", citySigner, {
    by: input.cityDid,
    to: input.cityDid,
    type: ROLE_TYPE,
    key: "fuzz-grant-coordinator",
    at: stepAt(),
    prev: [admitCoordinator.cid],
    body: { who: coordinator.did, kind: "coordinator", ok: true },
  });
  const grantCurator = await signSeedRecord("grant-curator", citySigner, {
    by: input.cityDid,
    to: input.cityDid,
    type: ROLE_TYPE,
    key: "fuzz-grant-curator",
    at: stepAt(),
    prev: [grantCoordinator.cid],
    body: { who: coordinator.did, kind: "curator", ok: true },
  });
  const joinResident = await signSeedRecord("join-resident", residentPair.signer, {
    by: resident.did,
    to: input.cityDid,
    type: ROLE_TYPE,
    key: "fuzz-join-resident",
    at: stepAt(),
    prev: [grantCurator.cid],
    body: { who: resident.did, kind: "resident", ok: true },
  });
  const admitResident = await signSeedRecord("admit-resident", citySigner, {
    by: input.cityDid,
    to: input.cityDid,
    type: ROLE_TYPE,
    key: "fuzz-admit-resident",
    at: stepAt(),
    prev: [joinResident.cid],
    body: { who: resident.did, kind: "resident", ok: true },
  });

  const governance: readonly SignedFuzzRecord[] = [
    joinCoordinator,
    admitCoordinator,
    grantCoordinator,
    grantCurator,
    joinResident,
    admitResident,
  ];

  const bulletinAppId = appId("pol", "bulletin");
  const liveStart = Math.floor(now / HOUR_MS) * HOUR_MS;
  const upcomingStart = liveStart + DAY_MS;
  const liveEventKey = "fuzz-open-forum";
  const liveEventRef = `${resident.did}~${liveEventKey}`;
  const upcomingEventKey = "fuzz-interface-clinic";
  const upcomingEventRef = `${coordinator.did}~${upcomingEventKey}`;

  const content: readonly SignedFuzzRecord[] = [
    await signSeedRecord("city-card", citySigner, {
      by: input.cityDid,
      to: input.cityDid,
      type: CITY_CARD_TYPE,
      key: CITY_CARD_KEY,
      at: stepAt(),
      body: { name: "ZuChiangMai", tagline: "Open city workspace", admit: "open" },
    }),
    await signSeedRecord("default-bulletin", citySigner, {
      by: input.cityDid,
      to: input.cityDid,
      type: DEFAULT_TYPE,
      key: bulletinAppId,
      at: stepAt(),
      body: { app: bulletinAppId, ok: true },
    }),
    await signSeedRecord("coordinator-handle", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "garden/name",
      key: coordinator.handle,
      at: stepAt(),
      body: {},
    }),
    await signSeedRecord("coordinator-card", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "site/card",
      key: "card",
      at: stepAt(),
      body: { name: coordinator.name, bio: "Coordinates city spaces and notices.", links: [] },
    }),
    await signSeedRecord("resident-handle", residentPair.signer, {
      by: resident.did,
      to: input.cityDid,
      type: "garden/name",
      key: resident.handle,
      at: stepAt(),
      body: {},
    }),
    await signSeedRecord("resident-card", residentPair.signer, {
      by: resident.did,
      to: input.cityDid,
      type: "site/card",
      key: "card",
      at: stepAt(),
      body: { name: resident.name, bio: "Hosts open sessions and writes shared notes.", links: [] },
    }),
    await signSeedRecord("resident-garden-page", residentPair.signer, {
      by: resident.did,
      to: input.cityDid,
      type: "site/page",
      key: "home",
      at: stepAt(),
      body: { title: "Session Notes", text: "Notes from weekly open forum discussions.", order: 0 },
    }),
    await signSeedRecord("bulletin-notice", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "notice/post",
      key: "fuzz-welcome",
      at: stepAt(),
      body: { title: "Weekly Assembly", text: "Open hall check-in starts at 10:00 in Main Commons.", pinned: true },
    }),
    await signSeedRecord("space-commons", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "space/item",
      key: "fuzz-commons",
      at: stepAt(),
      body: {
        name: "Main Commons",
        place: "First Floor",
        kind: "public",
        category: "commons",
        cap: 40,
        hours: "09:00-21:00",
        rule: "open",
        about: "Shared hall for talks and working sessions.",
        order: 0,
      },
    }),
    await signSeedRecord("space-studio", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "space/item",
      key: "fuzz-studio",
      at: stepAt(),
      body: {
        name: "Audio Studio",
        place: "Second Floor",
        kind: "room",
        category: "studio",
        cap: 6,
        hours: "09:00-21:00",
        rule: "direct",
        about: "Quiet room for recording and small meetings.",
        order: 1,
      },
    }),
    await signSeedRecord("space-hold", residentPair.signer, {
      by: resident.did,
      to: input.cityDid,
      type: "space/hold",
      key: "fuzz-hold-1",
      at: stepAt(),
      body: {
        space: "fuzz-studio",
        start: upcomingStart,
        end: upcomingStart + HOUR_MS,
        tz: "UTC",
        title: "Recording Check",
        note: "Microphone level check",
      },
    }),
    await signSeedRecord("event-live", residentPair.signer, {
      by: resident.did,
      to: input.cityDid,
      type: "ev/event",
      key: liveEventKey,
      at: stepAt(),
      body: {
        title: "Open Protocol Forum",
        start: liveStart,
        end: liveStart + 2 * HOUR_MS,
        place: "Main Commons",
        space: "fuzz-commons",
        about: "Weekly technical roundtable and open Q&A.",
        tz: "UTC",
        scope: "public",
      },
    }),
    await signSeedRecord("event-live-review", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "ev/review",
      key: liveEventRef,
      at: stepAt(),
      body: { ok: true },
    }),
    await signSeedRecord("event-live-join", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "ev/join",
      key: liveEventRef,
      at: stepAt(),
      body: {},
    }),
    await signSeedRecord("event-upcoming", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "ev/event",
      key: upcomingEventKey,
      at: stepAt(),
      body: {
        title: "Interface Clinic",
        start: upcomingStart,
        end: upcomingStart + 2 * HOUR_MS,
        place: "Main Commons",
        space: "fuzz-commons",
        about: "Hands-on layout and accessibility review.",
        tz: "UTC",
        scope: "public",
      },
    }),
    await signSeedRecord("event-upcoming-review", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "ev/review",
      key: upcomingEventRef,
      at: stepAt(),
      body: { ok: true },
    }),
    await signSeedRecord("event-upcoming-join", residentPair.signer, {
      by: resident.did,
      to: input.cityDid,
      type: "ev/join",
      key: upcomingEventRef,
      at: stepAt(),
      body: {},
    }),
    await signSeedRecord("archive-note", residentPair.signer, {
      by: resident.did,
      to: input.cityDid,
      type: "arc/item",
      key: "fuzz-forum-note",
      at: stepAt(),
      body: {
        kind: "note",
        title: "Forum Takeaways",
        text: "Summary of sync and offline-first invariants.",
        event: liveEventRef,
        tags: ["protocol", "notes"],
      },
    }),
    await signSeedRecord("plaza-config", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "plaza/show",
      key: "_config",
      at: stepAt(),
      body: { showResidents: true, showSoon: true, showStats: true },
    }),
    await signSeedRecord("plaza-pin", coordinatorPair.signer, {
      by: coordinator.did,
      to: input.cityDid,
      type: "plaza/show",
      key: liveEventRef,
      at: stepAt(),
      body: { on: true, pin: true, order: 1 },
    }),
  ];

  return { cityDid: input.cityDid, coordinator, resident, governance, content };
}

function readCitySecret(cityKeyFile: string, expectedDid: string): string {
  const parsed: unknown = JSON.parse(readFileSync(cityKeyFile, "utf8"));
  if (!isValueMap(parsed) || typeof parsed.did !== "string" || typeof parsed.secret !== "string") {
    throw new Error(`Invalid city key file at ${cityKeyFile}`);
  }
  if (parsed.did !== expectedDid) {
    throw new Error(`City key file DID ${parsed.did} does not match running city ${expectedDid}`);
  }
  return parsed.secret;
}

async function fetchLatestRoleHead(hostOrigin: string, cityDid: string): Promise<{ readonly cid: Cid; readonly at: number } | undefined> {
  const res = await fetch(`${hostOrigin}/.well-known/zu-recs?to=${encodeURIComponent(cityDid)}&type=${encodeURIComponent(ROLE_TYPE)}&n=1`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to query latest governance head (${res.status})`);
  }
  const decoded = decode(new Uint8Array(await res.arrayBuffer()));
  if (!isValueMap(decoded) || !Array.isArray(decoded.recs) || decoded.recs[0] === undefined) {
    return undefined;
  }
  const header = asHeader(decoded.recs[0]);
  if (typeof header === "string") return undefined;
  return { cid: recordCid(header), at: Number(header.at) };
}

async function deliverSeedBatch(hostOrigin: string, records: readonly SignedFuzzRecord[]): Promise<void> {
  if (records.length === 0) return;
  const blocks: ValueMap = {};
  for (const item of records) {
    blocks[bodyCid(item.body).toString()] = item.body;
  }
  const payload = encode({ recs: records.map((item) => item.header), blocks });
  const res = await fetch(`${hostOrigin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: payload.slice(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`zu-recs POST failed with status ${res.status}`);
  }
  const decoded = decode(new Uint8Array(await res.arrayBuffer()));
  const stat = isValueMap(decoded) && isValueMap(decoded.stat) ? decoded.stat : undefined;
  if (!stat) {
    throw new Error("zu-recs POST returned malformed stat response");
  }
  for (const item of records) {
    const outcome = stat[item.cid.toString()];
    if (outcome !== "ok") {
      throw new Error(`Host rejected seeded record ${item.label} (${item.header.type} ${item.header.key}): ${String(outcome)}`);
    }
  }
}

export async function seedFuzzCity(options: SeedFuzzCityOptions): Promise<SeedFuzzCityResult> {
  const hostOrigin = options.hostOrigin.replace(/\/$/, "");
  const dirOrigin = options.dirOrigin.replace(/\/$/, "");
  const citySecret = readCitySecret(options.cityKeyFile, options.cityDid);
  const initialHead = await fetchLatestRoleHead(hostOrigin, options.cityDid);
  const plan = await buildFuzzCitySeed({
    cityDid: options.cityDid,
    citySecret,
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(initialHead !== undefined ? { initialHead } : {}),
  });

  await submitOperation(dirOrigin, plan.coordinator.did, plan.coordinator.op);
  await submitOperation(dirOrigin, plan.resident.did, plan.resident.op);

  const allRecords = [...plan.governance, ...plan.content];
  await deliverSeedBatch(hostOrigin, allRecords);

  return {
    cityDid: plan.cityDid,
    coordinatorDid: plan.coordinator.did,
    residentDid: plan.resident.did,
    operations: 2,
    records: allRecords.length,
  };
}

function tryBindPort(port: number, host: string): Promise<number | null> {
  return new Promise((resolvePort) => {
    const srv = createTcpServer();
    srv.unref();
    srv.once("error", () => resolvePort(null));
    srv.listen(port, host, () => {
      const addr = srv.address();
      const bound = typeof addr === "object" && addr !== null ? addr.port : null;
      srv.close(() => resolvePort(bound));
    });
  });
}

async function isLocalhostPortFree(port: number): Promise<boolean> {
  const v4 = await tryBindPort(port, "127.0.0.1");
  if (v4 === null) return false;
  const v6 = await tryBindPort(port, "::1");
  return v6 !== null;
}

async function reserveLoopbackPort(preferred: number, checkIpv6: boolean, taken: ReadonlySet<number>): Promise<number> {
  if (!taken.has(preferred)) {
    const ok = checkIpv6 ? await isLocalhostPortFree(preferred) : (await tryBindPort(preferred, "127.0.0.1")) !== null;
    if (ok) return preferred;
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = await tryBindPort(0, "127.0.0.1");
    if (candidate === null || taken.has(candidate)) continue;
    if (!checkIpv6 || (await isLocalhostPortFree(candidate))) return candidate;
  }
  throw new Error(`Unable to reserve a free loopback port (preferred ${preferred})`);
}

async function reserveFuzzPorts(): Promise<DevFuzzPorts> {
  const taken = new Set<number>();
  const hostPort = await reserveLoopbackPort(4100, false, taken);
  taken.add(hostPort);
  const dirPort = await reserveLoopbackPort(4101, false, taken);
  taken.add(dirPort);
  const webPort = await reserveLoopbackPort(4102, true, taken);
  return { hostPort, dirPort, webPort };
}

function runChild(cmd: string, args: readonly string[], cwd: string): Promise<number> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit" });
    const forwardSigint = (): void => {
      child.kill("SIGINT");
    };
    const forwardSigterm = (): void => {
      child.kill("SIGTERM");
    };
    process.on("SIGINT", forwardSigint);
    process.on("SIGTERM", forwardSigterm);
    child.once("error", (err) => {
      process.off("SIGINT", forwardSigint);
      process.off("SIGTERM", forwardSigterm);
      reject(err);
    });
    child.once("exit", (code, signal) => {
      process.off("SIGINT", forwardSigint);
      process.off("SIGTERM", forwardSigterm);
      resolveExit(code ?? (signal ? 130 : 1));
    });
  });
}

async function waitForPolCity(hostOrigin: string, hostProc: ChildProcess, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hostProc.exitCode !== null) {
      throw new Error(`pol dev host exited prematurely with code ${hostProc.exitCode}`);
    }
    try {
      const res = await fetch(`${hostOrigin}/.well-known/pol-city`);
      if (res.ok) {
        const body: unknown = await res.json();
        if (isValueMap(body) && typeof body.did === "string" && body.did.length > 0) return body.did;
      }
    } catch {
      await new Promise<void>((r) => setTimeout(r, 150));
      continue;
    }
    await new Promise<void>((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${hostOrigin}/.well-known/pol-city`);
}

async function stopChildProcess(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  await new Promise<void>((resolveDone) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }, 3_000);
    timer.unref();
    proc.once("exit", () => {
      clearTimeout(timer);
      resolveDone();
    });
    proc.kill("SIGTERM");
  });
}

async function main(): Promise<number> {
  const rootDir = resolve(import.meta.dirname, "..");
  const options = parseFuzzUiArgs(process.argv.slice(2), process.env.POL_FUZZ_URL);
  const bombadilBin = join(rootDir, "node_modules", ".bin", process.platform === "win32" ? "bombadil.cmd" : "bombadil");

  if (options.url) {
    return runChild(bombadilBin, buildBombadilArgs(rootDir, options.url, options), rootDir);
  }

  const ports = await reserveFuzzPorts();
  const tempDir = mkdtempSync(join(tmpdir(), "pol-fuzz-ui-"));
  const patchPath = join(tempDir, "patch.json");
  writeFileSync(patchPath, `${JSON.stringify(buildDevPatchLayer(tempDir, ports), null, 2)}\n`);

  const hostOrigin = `http://127.0.0.1:${ports.hostPort}`;
  const dirOrigin = `http://127.0.0.1:${ports.dirPort}`;
  const webOrigin = `http://localhost:${ports.webPort}`;

  let hostProc: ChildProcess | undefined;
  let viteServer: ViteDevServer | undefined;
  try {
    hostProc = spawn(process.execPath, [join(rootDir, "apps/cli/src/main.ts"), "--profile", "dev", "--patch", patchPath], {
      cwd: rootDir,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const cityDid = await waitForPolCity(hostOrigin, hostProc);

    if (options.seedCity) {
      await seedFuzzCity({
        hostOrigin,
        dirOrigin,
        cityDid,
        cityKeyFile: join(tempDir, "city.json"),
      });
    }

    viteServer = await createViteServer({
      configFile: join(rootDir, "apps/web/vite.config.ts"),
      root: join(rootDir, "apps/web"),
      logLevel: "error",
      define: {
        "import.meta.env.VITE_DIRECTORY": JSON.stringify(dirOrigin),
        "import.meta.env.VITE_CITY": JSON.stringify(cityDid),
      },
      server: {
        host: "localhost",
        port: ports.webPort,
        strictPort: true,
        proxy: {
          "/.well-known": { target: hostOrigin, changeOrigin: false },
        },
      },
    });
    await viteServer.listen();

    return await runChild(bombadilBin, buildBombadilArgs(rootDir, webOrigin, options), rootDir);
  } finally {
    if (viteServer) await viteServer.close();
    await stopChildProcess(hostProc);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const code = await main();
  process.exit(code);
}

// Test people and test data for the preview's city (deploy/polis.exe.xyz/README.md "测试数据"), so that whoever
// checks a change by hand after a deploy has every standing to sign in as: a coordinator, a curator, a host with
// events, someone who signed up, someone waiting to be let into the city, a visitor. A person runs it once, from a
// laptop; no deploy and no workflow does. It is a client only: it talks to the directory and to the city's host over
// the same HTTP a device uses, and what it writes is ordinary signed records, which stay through every deploy.
//
//   node scripts/preview-seed.ts identities <file>
//       makes the six test identities (signing key, recovery key, did:zu genesis; nothing is sent anywhere) and
//       writes them to <file>, readable by its owner only. A file that is there already is kept and read. Prints
//       the coordinator's DID: the city makes it coordinator only when its config lists it in `appoint`.
//   node scripts/preview-seed.ts seed <origin> --directory <url> --identities <file> [--doc <file>] [--site <url>]
//       registers the identities, takes their names, joins the city, has the coordinator name the city and admit and
//       appoint the others, and writes the events, reviews and sign-ups. --doc writes who is who, each with the
//       recovery key to sign in with (使用恢复密钥登录), readable by its owner only; --site is the page's address
//       for that document when it is not the host's (in development the page is Vite's, http://localhost:4102).
//
// It is not the preview's alone: any host takes it whose city's config lists the coordinator, a developer's own
// (`npm run dev`) with identities of their own as well.
//
// Running it again signs only what is missing: each step reads what the directory and the host hold first. So after
// the city is made anew it fills the new one, and what testers changed since (an event they reviewed, a join they
// admitted) is left as they left it. Signing in with a recovery key takes this script's signing key out of the
// identity; when it has something to sign it puts the key back beside the tester's, with the same recovery key.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  type AuditEntry,
  base64urlDecode,
  base64urlEncode,
  bodyCid,
  type Cid,
  type CityState,
  checkLog,
  cityState,
  createGenesis,
  decode,
  encode,
  fromHex,
  type GovernanceRecord,
  type Header,
  hasRole,
  INVITE_TYPE,
  type Invitation,
  isValueMap,
  normalizeOperation,
  orderChain,
  type PlcOperation,
  parseInviteBody,
  parseRoleBody,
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
  updateOperation,
  type ValueMap,
  ZU_FRAGMENT,
} from "@pol/zu";

/** What the test city is called, and how it lets people in: by hand, so that someone can be left waiting. */
export const CITY_NAME = "测试城邦";
const CITY_ADMIT = "manual";

/** The test people: the name each takes in the city, the name on their card, and what they are there for. */
export const PEOPLE = [
  {
    id: "coordinator",
    handle: "test-coordinator",
    name: "测试-协调者",
    standing: "居民、协调者",
    does: "准入或拒绝入城申请，任命策展人，改城的资料和入城方式，也能审核活动",
  },
  {
    id: "curator",
    handle: "test-curator",
    name: "测试-策展人",
    standing: "居民、策展人",
    does: "审核活动（通过或拒绝）；在「测试活动-报名需审批」里有一条等主办批准的报名",
  },
  {
    id: "host",
    handle: "test-host",
    name: "测试-活动主办",
    standing: "居民",
    does: "创建和编辑活动，批准或拒绝报名；四个测试活动都是这个身份办的",
  },
  {
    id: "attendee",
    handle: "test-attendee",
    name: "测试-报名者",
    standing: "居民",
    does: "报名和取消报名；已报名「测试活动-已通过」和「测试活动-报名需审批」（后者已获批准）",
  },
  {
    id: "applicant",
    handle: "test-applicant",
    name: "测试-待入城",
    standing: "已申请入城，等协调者准入",
    does: "看还没入城的人能做什么；用协调者身份准入它，就是一次入城审批",
  },
  {
    id: "visitor",
    handle: "test-visitor",
    name: "测试-访客",
    standing: "访客（有身份和名字，没申请入城）",
    does: "看访客能看到和能做什么，也可以由它发起入城申请",
  },
] as const;
export type PersonId = (typeof PEOPLE)[number]["id"];

/** The test events, all by the host; their keys are fixed, so a second run finds them. */
export const EVENTS = [
  { key: "test-approved", title: "测试活动-已通过", about: "策展人已通过，在日历上。测试-报名者已报名。" },
  { key: "test-pending", title: "测试活动-待审核", about: "还没有人审核。用策展人或协调者身份来通过或拒绝。" },
  { key: "test-declined", title: "测试活动-已拒绝", about: "策展人已拒绝，并写了理由。" },
  {
    key: "test-approval",
    title: "测试活动-报名需审批",
    about: "报名要主办批准。测试-报名者已获批准，测试-策展人的报名在等主办处理。",
  },
] as const;
const DECLINED_WHY = "测试数据：用来看被拒绝的活动是什么样";
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** One test identity as the identities file keeps it. */
export interface Kept {
  readonly did: string;
  /** The Zu signing key this script signs with, in hex. */
  readonly secret: string;
  /** The recovery key as a person types it to sign in: p256:<base64url>. */
  readonly recovery: string;
  /** The genesis that makes the DID, sent to the directory when it does not have it. */
  readonly op: PlcOperation;
}
export type Identities = Readonly<Record<PersonId, Kept>>;

function identitiesOf(get: (id: PersonId) => Kept | undefined): Identities {
  const of = (id: PersonId): Kept => {
    const kept = get(id);
    if (kept === undefined) throw new Error(`the identities have no ${id}`);
    return kept;
  };
  return {
    coordinator: of("coordinator"),
    curator: of("curator"),
    host: of("host"),
    attendee: of("attendee"),
    applicant: of("applicant"),
    visitor: of("visitor"),
  };
}

export async function makeIdentities(): Promise<Identities> {
  const made = new Map<PersonId, Kept>();
  for (const { id } of PEOPLE) {
    const secret = randomSecretKey();
    const rotation = randomRotationSecret("p256");
    const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotation), zuKeys: [secretKeySigner(secret).pub] });
    made.set(id, { did, secret: toHex(secret), recovery: `p256:${base64urlEncode(rotation)}`, op });
  }
  return identitiesOf((id) => made.get(id));
}

export function readIdentities(file: string): Identities {
  const read: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (read === null || typeof read !== "object") throw new Error(`${file} holds no identities`);
  const entries = new Map<string, unknown>(Object.entries(read));
  return identitiesOf((id) => {
    const kept = entries.get(id);
    if (kept === null || typeof kept !== "object") return undefined;
    const { did, secret, recovery, op } = Object.fromEntries(Object.entries(kept));
    if (typeof did !== "string" || typeof secret !== "string" || typeof recovery !== "string" || !isValueMap(op)) return undefined;
    const genesis = normalizeOperation(op);
    return genesis.type === "plc_operation" ? { did, secret, recovery, op: genesis } : undefined;
  });
}

export interface SeedOptions {
  /** The city's host, such as https://polis.exe.xyz. */
  readonly origin: string;
  /** The did:zu directory the host resolves identities in. */
  readonly directory: string;
  readonly identities: Identities;
  /** How long the city is given to make the coordinator one. Default 30 s. */
  readonly waitMs?: number;
  readonly log?: (line: string) => void;
}

export interface SeedReport {
  readonly city: string;
  /** Records this run signed and the host kept. */
  readonly signed: number;
  /** Operations this run sent to the directory: a genesis, or a signing key put back. */
  readonly operations: number;
}

interface Held {
  readonly cid: Cid;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

interface Person {
  readonly id: PersonId;
  readonly did: string;
  readonly handle: string;
  readonly name: string;
  /** The key the person signs with, once the directory says it is theirs. */
  signer(): Promise<Signer>;
}

interface Write {
  readonly type: string;
  readonly key: string;
  readonly body: ValueMap;
  readonly prev?: Cid[];
  readonly at?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Writes the test people and test data into the city at `origin`; what is there already is left as it is. */
export async function seed(options: SeedOptions): Promise<SeedReport> {
  const origin = options.origin.replace(/\/$/, "");
  const directory = options.directory.replace(/\/$/, "");
  const log = options.log ?? (() => undefined);
  let signed = 0;
  let operations = 0;
  let last = 0;
  /** A time after every one this run signed at: a record's `at` is after those of the records it follows. */
  const clock = (): number => {
    last = Math.max(Date.now(), last + 1);
    return last;
  };

  const ask = (url: string, init?: RequestInit): Promise<Response> => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });

  const cityCard: unknown = await (await ask(`${origin}/.well-known/pol-city`)).json();
  const named = isValueMap(cityCard) ? cityCard.did : undefined;
  if (typeof named !== "string") throw new Error(`${origin}/.well-known/pol-city names no city`);
  const city = named;
  const toCity = `to=${encodeURIComponent(city)}`;

  /** What the host holds for a query, every page of it. */
  async function query(params: string): Promise<Held[]> {
    const out: Held[] = [];
    let from = "";
    for (;;) {
      const url = `${origin}/.well-known/zu-recs?${params}${from}`;
      const res = await ask(url);
      if (res.status !== 200) throw new Error(`${url}: ${res.status}`);
      const got = decode(new Uint8Array(await res.arrayBuffer())) as { recs?: Header[]; blocks?: Record<string, ValueMap>; next?: string };
      for (const header of got.recs ?? []) {
        out.push({ cid: recordCid(header), header, body: header.body === null ? undefined : got.blocks?.[header.body.toString()] });
      }
      if (got.next === undefined) return out;
      from = `&from=${encodeURIComponent(got.next)}`;
    }
  }

  async function deliver(header: Header, body: ValueMap): Promise<string> {
    const res = await ask(`${origin}/.well-known/zu-recs`, {
      method: "POST",
      headers: { "content-type": "application/cbor" },
      body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
    });
    if (res.status !== 200) throw new Error(`zu-recs POST: ${res.status}`);
    const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
    return stat[recordCid(header).toString()] ?? "missing";
  }

  async function auditLog(did: string): Promise<AuditEntry[] | undefined> {
    const url = `${directory}/${did}/log/audit`;
    const res = await ask(url);
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return (await res.json()) as AuditEntry[];
  }

  /** Whose signing key was put into the directory by this run: the host may not have read it there yet. */
  const justKeyed = new Set<string>();

  /** The person's signing key, put back into their identity when a sign-in with the recovery key took it out. */
  async function keyOf(kept: Kept): Promise<Signer> {
    const signer = secretKeySigner(fromHex(kept.secret));
    const entries = await auditLog(kept.did);
    if (entries === undefined) throw new Error(`${kept.did} is not in the directory`);
    const check = checkLog(kept.did, entries);
    if (!check.ok) throw new Error(`the directory's log of ${kept.did} does not check: ${check.why}`);
    const entry = entries.findLast((e) => !e.nullified);
    const latest = entry && normalizeOperation(entry.operation as ValueMap);
    if (latest?.type !== "plc_operation") throw new Error(`${kept.did} is no longer in use`);
    const op = latest as PlcOperation;
    const held = Object.entries(op.verificationMethods)
      .filter(([name]) => ZU_FRAGMENT.test(name))
      .map(([, didKey]) => didKey.slice("did:key:".length));
    if (held.includes(signer.pub)) return signer;
    const [, secret = ""] = kept.recovery.split(":");
    const update = await updateOperation(op, { zuKeys: [...held, signer.pub] }, rotationKey("p256", base64urlDecode(secret)));
    await submitOperation(directory, kept.did, update);
    operations++;
    justKeyed.add(kept.did);
    log(`key   ${kept.did}: this script's signing key is in the identity again`);
    return signer;
  }

  const people = new Map<PersonId, Person>();
  for (const { id, handle, name } of PEOPLE) {
    const kept = options.identities[id];
    let signer: Promise<Signer> | undefined;
    people.set(id, {
      id,
      did: kept.did,
      handle,
      name,
      signer: () => {
        signer ??= keyOf(kept);
        return signer;
      },
    });
    if ((await auditLog(kept.did)) === undefined) {
      await submitOperation(directory, kept.did, kept.op);
      operations++;
      log(`made  ${name} ${kept.did}`);
    }
  }
  const person = (id: PersonId): Person => {
    const found = people.get(id);
    if (found === undefined) throw new Error(`no ${id}`);
    return found;
  };

  /** Signs a record to the city and hands it to the host; the host's word, which only `allow` lets be other than ok. */
  async function write(who: Person, record: Write, allow: readonly string[] = []): Promise<{ word: string; header: Header }> {
    const signer = await who.signer();
    const until = Date.now() + 30_000;
    for (;;) {
      const header = await signRecord(
        {
          by: who.did,
          to: city,
          type: record.type,
          key: record.key,
          at: record.at ?? clock(),
          prev: record.prev ?? [],
          body: bodyCid(record.body),
        },
        signer,
      );
      const word = await deliver(header, record.body);
      // A key put into the directory a moment ago: the host asks the directory again ten seconds after it last did.
      if ((word === "bad" || word === "busy") && justKeyed.has(who.did) && Date.now() < until) {
        await sleep(2000);
        continue;
      }
      if (word === "ok") {
        signed++;
        log(`wrote ${record.type} ${record.key} by ${who.name}`);
      } else if (!allow.includes(word)) {
        throw new Error(`the host answered "${word}" for ${record.type} ${record.key} by ${who.name}`);
      }
      return { word, header };
    }
  }

  /** The record at one of a person's paths, a removal too: what was written there once is not written again. */
  const held = async (who: Person, type: string, key: string): Promise<Held | undefined> =>
    (await query(`by=${encodeURIComponent(who.did)}&${toCity}&type=${type}&key=${encodeURIComponent(key)}`))[0];

  /** Writes a record at one of a person's paths unless one is there. */
  async function once(who: Person, type: string, key: string, body: (at: number) => ValueMap): Promise<void> {
    if ((await held(who, type, key)) !== undefined) return;
    const at = clock();
    await write(who, { type, key, body: body(at), at });
  }

  // ---- names and cards

  for (const who of people.values()) {
    const res = await ask(`${origin}/.well-known/pol-garden/name/${who.handle}`);
    if (res.status !== 404 && !res.ok) throw new Error(`the host answered ${res.status} for the name ${who.handle}`);
    const holder = res.status === 404 ? undefined : (await res.text()).trim();
    if (holder !== undefined && holder !== who.did) throw new Error(`the name ${who.handle} is held by ${holder}, not by ${who.name}`);
    if (holder === undefined) await write(who, { type: "garden/name", key: who.handle, body: {} });
    await once(who, "site/card", "card", () => ({ name: who.name, bio: `${CITY_NAME}的测试身份`, links: [] }));
  }

  // ---- the city: who lives in it and who holds an office

  async function chainNow(): Promise<{ chain: GovernanceRecord[]; state: CityState }> {
    const [roles, invites] = await Promise.all([query(`${toCity}&type=${ROLE_TYPE}&all`), query(`${toCity}&type=${INVITE_TYPE}`)]);
    const records: GovernanceRecord[] = roles.map((r) => ({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) }));
    const invitations: Invitation[] = [];
    for (const r of invites) {
      const hash = r.body && parseInviteBody(r.body);
      if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
    }
    const { chain } = orderChain(records);
    return { chain, state: cityState(city, chain, invitations) };
  }

  /** Signs a governance record after the chain's latest; signed again when another record reached the chain first. */
  async function govern(who: Person, body: ValueMap, acts: Cid[] = []): Promise<Cid> {
    for (let attempt = 0; ; attempt++) {
      const latest = (await chainNow()).chain.at(-1);
      // The host's clock may be ahead of this one: what the city signed a moment ago is still followed.
      if (latest) last = Math.max(last, Number(latest.header.at));
      const key = `seed-${clock().toString(36)}`;
      const { word, header } = await write(who, { type: ROLE_TYPE, key, body, prev: [...(latest ? [latest.cid] : []), ...acts] }, [
        "stale",
      ]);
      if (word === "ok") return recordCid(header);
      if (attempt >= 5) throw new Error(`the host answered "stale" for ${who.name}'s record of the city six times`);
      await sleep(300);
    }
  }

  /** The person's own word on living here, when the last one asks to join. */
  const joinOf = (chain: readonly GovernanceRecord[], did: string): Cid | undefined => {
    const own = chain.findLast((r) => r.header.by === did && r.body?.who === did && r.body.kind === "resident");
    return own?.body?.ok ? own.cid : undefined;
  };

  /** Asks to join unless the person lives here or has asked; the join that waits, when they do not live here yet. */
  async function join(who: Person): Promise<Cid | undefined> {
    const { chain, state } = await chainNow();
    if (state.residents.has(who.did)) return undefined;
    return joinOf(chain, who.did) ?? (await govern(who, { who: who.did, kind: "resident", ok: true }));
  }

  const coordinator = person("coordinator");
  await join(coordinator);
  const until = Date.now() + (options.waitMs ?? 30_000);
  while (!hasRole((await chainNow()).state, coordinator.did, "coordinator")) {
    if (Date.now() >= until) {
      throw new Error(
        `the city has not made ${coordinator.did} (${coordinator.name}) coordinator: list this DID in "appoint" of the city's config (deploy/polis.exe.xyz/layer.json), deploy, and run this again`,
      );
    }
    await sleep(500);
  }

  const cardNow = async (): Promise<ValueMap | undefined> =>
    (await query(`by=${encodeURIComponent(city)}&${toCity}&type=pol/city&key=card`))[0]?.body;
  const card = await cardNow();
  const change: ValueMap = {
    ...(card?.name === CITY_NAME ? {} : { name: CITY_NAME }),
    ...(card?.admit === CITY_ADMIT ? {} : { admit: CITY_ADMIT }),
  };
  if (Object.keys(change).length > 0) {
    await write(coordinator, { type: "pol/card", key: `seed-${clock().toString(36)}`, body: change });
    const cardUntil = Date.now() + 15_000;
    for (;;) {
      const now = await cardNow();
      if (now?.name === CITY_NAME && now.admit === CITY_ADMIT) break;
      if (Date.now() >= cardUntil) throw new Error("the city has not signed its card again with the test city's name");
      await sleep(300);
    }
  }

  for (const id of ["curator", "host", "attendee"] as const) {
    const who = person(id);
    const asked = await join(who);
    if (asked === undefined) continue;
    if (!(await chainNow()).state.residents.has(who.did)) await govern(coordinator, { who: who.did, kind: "resident", ok: true }, [asked]);
    if (!(await chainNow()).state.residents.has(who.did)) throw new Error(`${who.name} was not let into the city`);
  }
  const curator = person("curator");
  if (!hasRole((await chainNow()).state, curator.did, "curator")) {
    await govern(coordinator, { who: curator.did, kind: "curator", ok: true });
    if (!hasRole((await chainNow()).state, curator.did, "curator")) throw new Error(`${curator.name} was not made curator`);
  }
  // Left waiting, for whoever signs in as the coordinator to admit.
  await join(person("applicant"));

  // ---- events, their reviews and their sign-ups

  const host = person("host");
  const attendee = person("attendee");
  const first = Math.ceil(Date.now() / HOUR) * HOUR + 90 * DAY;
  for (const [i, event] of EVENTS.entries()) {
    const start = first + i * DAY;
    const approval = event.key === "test-approval";
    await once(host, "ev/event", event.key, (at) => ({
      title: event.title,
      start,
      end: start + 2 * HOUR,
      place: "测试地点",
      about: `测试数据。${event.about}`,
      scope: "public",
      ...(approval ? { approve: true, approveSince: at } : {}),
    }));
    const ref = `${host.did}~${event.key}`;
    if (event.key === "test-declined") await once(curator, "ev/review", ref, () => ({ ok: false, why: DECLINED_WHY }));
    else if (event.key !== "test-pending") await once(curator, "ev/review", ref, () => ({ ok: true }));
    if (event.key === "test-approved") await once(attendee, "ev/join", ref, () => ({}));
    if (approval) {
      await once(attendee, "ev/join", ref, () => ({}));
      await once(host, "ev/ok", `${ref}~${attendee.did}`, () => ({ event: ref, who: attendee.did, ok: true }));
      await once(curator, "ev/join", ref, () => ({}));
    }
  }

  return { city, signed, operations };
}

/** Who is who, each with the recovery key to sign in with: what a tester is handed. */
export function credentials(identities: Identities, origin: string): string {
  const site = origin.replace(/\/$/, "");
  const lines = [
    `# ${CITY_NAME}的测试身份`,
    "",
    `站点：${site}`,
    "",
    "这些身份只在测试环境用，数据都是造的。恢复密钥就是登录凭据，拿到这份文件的人都能以这些身份操作，不要贴到公开的地方。",
    "",
    "## 怎么登录",
    "",
    `1. 打开 ${site}/recover（登录页里的「使用恢复密钥登录」）。用无痕窗口，或者另开一个浏览器配置，免得和自己的身份混在一起。`,
    "2. 账号填下面的名字（也可以填 DID），恢复密钥整段粘贴。",
    "3. 换身份时先退出，或者再开一个无痕窗口。一个身份同一时间只给一个人用：后登录的会让先登录的那台设备签不了名，先约好谁用哪个。",
    "",
    "## 身份",
    "",
  ];
  for (const { id, handle, name, standing, does } of PEOPLE) {
    const kept = identities[id];
    lines.push(
      `### ${name}`,
      "",
      `- 名字：\`${handle}\``,
      `- 恢复密钥：\`${kept.recovery}\``,
      `- DID：\`${kept.did}\``,
      `- 在城里：${standing}`,
      `- 用来：${does}`,
      "",
    );
  }
  lines.push("## 活动", "", "都由「测试-活动主办」创建，时间在写入数据那天的 90 天以后。", "");
  for (const { title, about } of EVENTS) lines.push(`- ${title}：${about}`);
  lines.push(
    "",
    "## 数据被改动以后",
    "",
    "审核掉的活动、准入了的申请不会自己变回去。需要新的待办时，用对应身份再造一条：主办再建一个活动，访客再申请入城。",
    "城被重建以后，按 `deploy/polis.exe.xyz/README.md`「测试数据」再跑一次脚本，身份和恢复密钥不变。",
    "",
  );
  return lines.join("\n");
}

const USAGE =
  "usage: preview-seed.ts identities <file>\n       preview-seed.ts seed <origin> --directory <url> --identities <file> [--doc <file>] [--site <url>]";

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { directory: { type: "string" }, identities: { type: "string" }, doc: { type: "string" }, site: { type: "string" } },
  });
  const [command, target] = positionals;
  if (command === "identities" && target !== undefined) {
    if (!existsSync(target)) writeFileSync(target, `${JSON.stringify(await makeIdentities(), null, 2)}\n`, { mode: 0o600, flag: "wx" });
    console.log(readIdentities(target).coordinator.did);
    return 0;
  }
  if (command === "seed" && target !== undefined && values.directory !== undefined && values.identities !== undefined) {
    const identities = readIdentities(values.identities);
    const report = await seed({ origin: target, directory: values.directory, identities, log: (line) => console.log(line) });
    console.log(
      `preview-seed: ${report.city} has the test data; this run signed ${report.signed} records and sent ${report.operations} operations to the directory`,
    );
    if (values.doc !== undefined) {
      writeFileSync(values.doc, credentials(identities, values.site ?? target), { mode: 0o600 });
      console.log(`preview-seed: who is who, with the recovery keys, is in ${values.doc}`);
    }
    return 0;
  }
  console.error(USAGE);
  return 2;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`preview-seed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}

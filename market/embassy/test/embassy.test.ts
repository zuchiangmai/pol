import { start, type TestDevice } from "@pol/app-kit/testing";
import { fromHex, INVITE_TYPE, ROLE_TYPE, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as embassy from "../src/index.ts";

const CITY = "did:zu:city";
const [ADA, BOB, CY, DAN, MAL] = ["did:zu:ada", "did:zu:bob", "did:zu:cy", "did:zu:dan", "did:zu:mal"] as const;

/**
 * The test device keeps no `prev`, so this stands in for the host's chain: it
 * remembers the `prev` each record was written with and hands it back on a
 * query. What the app writes keeps the `prev` the app gave, so the fold only
 * counts it when the app listed the chain's last record and what it acts on.
 */
function chained(device: TestDevice) {
  const prevs = new Map<string, string[]>();
  const store = device.ctx.store as unknown as {
    query(q: object): Promise<{ cid: object; header: { by: string; type: string; key: string }; body: unknown }[]>;
    write(input: { type: string; key: string; prev?: readonly object[] }): Promise<void>;
  };
  const { query, write } = store;
  const cid = (text: string) => ({ toString: () => text, compare: (other: object) => text.localeCompare(String(other)) });
  store.write = async (input) => {
    prevs.set(`${device.ctx.city.now().me}|${input.type}|${input.key}`, (input.prev ?? []).map(String));
    await write(input);
  };
  store.query = async (q) =>
    (await query(q)).map((r) => ({
      cid: cid(String(r.cid)),
      header: { ...r.header, prev: (prevs.get(`${r.header.by}|${r.header.type}|${r.header.key}`) ?? []).map(cid) },
      body: r.body,
    }));
  let n = 0;
  const last = (type: string): string => String(device.records(type).at(-1)?.cid);
  return {
    /** Puts a city/role record on the chain as `by` signed it, after the last one; returns its CID. */
    role(by: string, body: ValueMap, acts: string[] = []): string {
      const key = `s${n++}`;
      const before = device.records(ROLE_TYPE).length > 0 ? [last(ROLE_TYPE)] : [];
      prevs.set(`${by}|${ROLE_TYPE}|${key}`, [...before, ...acts]);
      device.seed(by, { type: ROLE_TYPE, key, to: CITY, body });
      return last(ROLE_TYPE);
    },
    /** The city admits `who` after their join, and gives them `kinds`. */
    resident(who: string, ...kinds: string[]): void {
      const join = this.role(who, { who, kind: "resident", ok: true });
      this.role(CITY, { who, kind: "resident", ok: true }, [join]);
      for (const kind of kinds) this.role(CITY, { who, kind, ok: true });
    },
  };
}

const bodies = (device: TestDevice, type: string, by: string) => device.records(type).filter((r) => r.header.by === by);

test("a coordinator admits a join, appoints and dismisses a curator, and alone makes another coordinator", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  await device.open();
  expect(await device.text()).toContain("2 居民 1 协调者 0 策展人 0 邀请人");
  expect(await device.text()).toContain("等待准入");

  await device.click("准入");
  const admission = bodies(device, ROLE_TYPE, ADA).at(-1);
  expect(admission?.header).toMatchObject({ type: ROLE_TYPE, to: CITY, by: ADA });
  expect(admission?.body).toEqual({ who: CY, kind: "resident", ok: true });
  const text = await device.text();
  expect(text).toContain("3 居民");
  expect(text).not.toContain("等待准入");

  device.tick(1000);
  await device.open(`p/${BOB}`);
  await device.click("任命策展人");
  expect(bodies(device, ROLE_TYPE, ADA).at(-1)?.body).toEqual({ who: BOB, kind: "curator", ok: true });
  expect(await device.text()).toContain("免去策展人");
  device.tick(1000);
  await device.click("免去策展人");
  expect(bodies(device, ROLE_TYPE, ADA).at(-1)?.body).toEqual({ who: BOB, kind: "curator", ok: false });
  expect(await device.text()).toContain("任命策展人");

  // One coordinator in office: her vote alone passes (1 of 1). The first press signs nothing: the page says what follows.
  const before = bodies(device, ROLE_TYPE, ADA).length;
  await device.click("提议任命协调者");
  expect(bodies(device, ROLE_TYPE, ADA).length).toBe(before);
  expect(await device.text()).toContain("提议任命协调者？");
  expect(await device.text()).toContain("为协调者。签名后立即生效。");
  await device.click("提议任命协调者");
  expect(bodies(device, ROLE_TYPE, ADA).at(-1)?.body).toEqual({ who: BOB, kind: "coordinator", ok: true });
  await device.open("");
  expect(await device.text()).toContain("3 居民 2 协调者");
});

test("with two coordinators a proposal waits for the second vote, and closes after 14 days", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "coordinator");
  chain.resident(CY);
  await device.open(`p/${CY}`);
  await device.click("提议任命协调者");
  expect(await device.text()).toContain("需要 2 票，签名后是第 1 票。");
  await device.click("提议任命协调者");
  await device.open("");
  let text = await device.text();
  expect(text).toContain("1 / 2 票");
  expect(text).toContain("3 居民 2 协调者");
  // Who voted has no second vote.
  expect(text).not.toContain("赞成 ");

  device.as(BOB);
  device.tick(60_000);
  await device.open("");
  await device.click("赞成");
  expect(await device.text()).toContain("签名后立即生效。");
  await device.click("赞成");
  expect(bodies(device, ROLE_TYPE, BOB).at(-1)?.body).toEqual({ who: CY, kind: "coordinator", ok: true });
  text = await device.text();
  expect(text).toContain("3 居民 3 协调者");
  expect(text).not.toContain("提议");

  // A proposal to dismiss, left alone for 15 days, is no longer listed.
  await device.open(`p/${ADA}`);
  await device.click("提议免去协调者");
  await device.click("提议免去协调者");
  await device.open("");
  expect(await device.text()).toContain("1 / 2 票");
  device.tick(15 * 24 * 60 * 60 * 1000);
  expect(await device.text()).not.toContain("1 / 2 票");
});

test("records signed by someone the rules do not let sign them change nothing, and she is shown no controls", async () => {
  const device = start(embassy, { me: MAL, roles: ["coordinator"] });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.resident(MAL);
  chain.role(DAN, { who: DAN, kind: "resident", ok: true });
  chain.role(MAL, { who: MAL, kind: "coordinator", ok: true });
  chain.role(MAL, { who: BOB, kind: "curator", ok: true });
  chain.role(MAL, { who: DAN, kind: "resident", ok: true });
  device.seed(MAL, { type: INVITE_TYPE, key: "x", to: CITY, body: { hash: new Uint8Array(32) } });
  await device.open();
  let text = await device.text();
  expect(text).toContain("3 居民 1 协调者 0 策展人 0 邀请人");
  await expect(device.click("准入")).rejects.toThrow();
  await expect(device.click("邀请")).rejects.toThrow();

  await device.open(`p/${BOB}`);
  text = await device.text();
  for (const label of ["任命", "免去", "提议", "赞成"]) expect(text).not.toContain(label);

  await device.open("invite");
  text = await device.text();
  expect(text).toContain("只有邀请人和协调者能邀请。");
  expect(text).not.toContain("开邀请");

  // Her invitation is not listed for those who may invite either.
  device.as(ADA);
  await device.open("invite");
  expect(await device.text()).toContain("没有。");
});

test("an inviter opens an invitation, a join uses it, and another is withdrawn", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "inviter");
  await device.open();
  await device.click("邀请");
  expect(device.path()).toBe("invite");
  await device.click("开邀请");

  const [made] = device.records(INVITE_TYPE);
  expect(made?.header).toMatchObject({ type: INVITE_TYPE, to: CITY, by: BOB });
  const hash = (made?.body as { hash: Uint8Array } | undefined)?.hash;
  expect(hash).toBeInstanceOf(Uint8Array);
  expect(hash).toHaveLength(32);
  const code = /cid-\d+\.[0-9a-f]{64}/.exec(await device.text())?.[0] as string;
  expect(code.startsWith(`${made?.cid}.`)).toBe(true);
  expect(await device.text()).toContain("撤回");

  // The invited person joins with the code, as 护照 does: the invitation admits them and is spent.
  const [invitation, secret] = code.split(".") as [string, string];
  chain.role(DAN, { who: DAN, kind: "resident", ok: true, code: fromHex(secret) }, [invitation]);
  await device.open("");
  await device.click("刷新");
  expect(await device.text()).toContain("3 居民");
  await device.open("invite");
  expect(await device.text()).toContain("没有。");

  device.tick(1000);
  await device.click("开邀请");
  expect(device.records(INVITE_TYPE)).toHaveLength(2);
  await device.click("撤回");
  expect(device.records(INVITE_TYPE)).toHaveLength(1);
  expect(await device.text()).toContain("没有。");
});

test("a person gives up an office and leaves on their own", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "curator");
  await device.open(`p/${BOB}`);
  await device.click("辞去策展人");
  expect(bodies(device, ROLE_TYPE, BOB).at(-1)?.body).toEqual({ who: BOB, kind: "curator", ok: false });
  expect(await device.text()).not.toContain("辞去");
  device.tick(1000);
  // Leaving weighs more: the first press asks on the page, and 取消 leaves everything as it was.
  const signed = bodies(device, ROLE_TYPE, BOB).length;
  await device.click("离开本城");
  expect(await device.text()).toContain("离开后不再是居民，职务同时结束。");
  await device.click("取消");
  expect(bodies(device, ROLE_TYPE, BOB).length).toBe(signed);
  expect(await device.text()).not.toContain("离开本城？");
  await device.click("离开本城");
  await device.click("离开本城");
  expect(bodies(device, ROLE_TYPE, BOB).at(-1)?.body).toEqual({ who: BOB, kind: "resident", ok: false });
  await device.open("");
  expect(await device.text()).toContain("1 居民 1 协调者 0 策展人");
});

test("the city's only coordinator is told what giving the office up leaves behind, and a step asked on one page is dropped on leaving it", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  await device.open(`p/${ADA}`);
  await device.click("辞去协调者");
  const text = await device.text();
  expect(text).toContain("辞去协调者？");
  expect(text).toContain("辞去后不再准入和任免。本城将没有协调者。");
  // While the page asks, nothing else on it can be pressed.
  await expect(device.click("离开本城")).rejects.toThrow();

  await device.open("");
  await device.open(`p/${ADA}`);
  expect(await device.text()).not.toContain("辞去协调者？");
  expect(bodies(device, ROLE_TYPE, ADA).filter((r) => (r.body as { kind?: string }).kind === "coordinator" && r.header.by === ADA)).toEqual(
    [],
  );
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import {
  bodyCid,
  claimCode,
  createGenesis,
  type Header,
  INVITE_TYPE,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  secretKeySigner,
  sha256,
  signRecord,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, expect, test } from "vitest";
import { deliver, Storage, staticKeys } from "../src/index.ts";
import CitiesService from "../src/plugins/cities.ts";
import QuotaService from "../src/plugins/quota.ts";

class Records extends Service {
  readonly storage: Storage;
  constructor(ctx: Context, config: { dir: string }) {
    super(ctx, "records");
    this.storage = new Storage(config.dir);
  }
}

let dir: string | undefined;
let root: Context | undefined;

afterEach(async () => {
  root?.get("records")?.storage.close();
  await root?.fiber.dispose();
  root = undefined;
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

test("a pol/grant assigned to did:seat:<cid> transfers to the claimer after seat/claim", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-host-quota-"));
  const citySecret = randomSecretKey();
  const citySigner = secretKeySigner(citySecret);
  const rotSecret = randomRotationSecret("p256");
  const { did: CITY } = await createGenesis({
    rotation: rotationKey("p256", rotSecret),
    zuKeys: [citySigner.pub],
  });
  const keyFile = join(dir, "city.json");
  writeFileSync(keyFile, JSON.stringify({ did: CITY, secret: toHex(citySecret), rotation: { curve: "p256", secret: toHex(rotSecret) } }));

  const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const CAROL = "did:zu:cccccccccccccccccccccccc";
  const anaSigner = secretKeySigner(randomSecretKey());
  const carolSigner = secretKeySigner(randomSecretKey());
  const keys = staticKeys({ [CITY]: [citySigner.pub], [ANA]: [anaSigner.pub], [CAROL]: [carolSigner.pub] });

  root = new Context();
  await root.use(Records, { dir });
  await root.use(CitiesService, { keyFile });
  await root.use(QuotaService);

  const storage = root.get("records")?.storage as Storage;
  const ctx = root;
  const send = async (header: Header, body: ValueMap) => {
    const stat = await deliver(
      {
        storage,
        keys,
        check: (h, cid) => ctx.bail("records/check", h, cid),
        kept: (h, cid) => ctx.emit("records/kept", h, cid),
      },
      { recs: [header], blocks: { [bodyCid(body).toString()]: body } },
    );
    expect(stat[recordCid(header).toString()]).toBe("ok");
  };

  const t = Date.now() - 20_000;
  const anaJoinBody: ValueMap = { who: ANA, kind: "resident", ok: true };
  const anaJoin = await signRecord({ by: ANA, to: CITY, type: ROLE_TYPE, key: "r1", at: t, body: bodyCid(anaJoinBody) }, anaSigner);
  await send(anaJoin, anaJoinBody);

  const anaAdmit = await signRecord(
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r2", at: t + 100, prev: [recordCid(anaJoin)], body: bodyCid(anaJoinBody) },
    citySigner,
  );
  await send(anaAdmit, anaJoinBody);

  const anaCoordBody: ValueMap = { who: ANA, kind: "coordinator", ok: true };
  const anaCoord = await signRecord(
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r3", at: t + 200, prev: [recordCid(anaAdmit)], body: bodyCid(anaCoordBody) },
    citySigner,
  );
  await send(anaCoord, anaCoordBody);

  const secret = utf8("quota-seat-secret-token-12345678");
  const inviteBody: ValueMap = { hash: sha256(secret), seat: seatLock(secret), until: t + 1_000_000 };
  const invite = await signRecord(
    { by: ANA, to: CITY, type: INVITE_TYPE, key: seatInviteKey("carol"), at: t + 300, body: bodyCid(inviteBody) },
    anaSigner,
  );
  await send(invite, inviteBody);
  const standIn = seatDid(recordCid(invite).toString());

  const grantBody: ValueMap = { to: standIn, service: "ai", meter: "tokens", amount: 500, until: t + 1_000_000 };
  const grant = await signRecord(
    { by: ANA, to: CITY, type: QUOTA_GRANT_TYPE, key: "g-seat", at: t + 400, body: bodyCid(grantBody) },
    anaSigner,
  );
  await send(grant, grantBody);

  const quota = root.get("quota") as QuotaService;
  const meter = quota.meter({ service: "ai", id: "tokens", label: "AI chat", unit: "tokens", window: "day", perPerson: 100 });
  expect(meter.limit(standIn)).toBe(600);
  expect(meter.limit(CAROL)).toBe(100);
  expect(quota.city.person(CAROL).grants).toEqual([]);

  const claimBody: ValueMap = { code: claimCode(secret) };
  const claim = await signRecord(
    { by: CAROL, to: CITY, type: SEAT_CLAIM_TYPE, key: recordCid(invite).toString(), at: t + 500, body: bodyCid(claimBody) },
    carolSigner,
  );
  await send(claim, claimBody);

  expect(meter.limit(CAROL)).toBe(600);
  expect(quota.city.person(CAROL)).toMatchObject({ resident: true });
  expect(quota.city.person(CAROL).meters.find((m) => m.key === meter.key)).toMatchObject({ limit: 600, granted: 500 });
  const ai = quota.city.ai;
  if (!ai) throw new Error("AI ledger not attached");
  ai.configure({ key: "resident", amount: 400, by: ANA, revision: 0 });
  ai.configure({ key: "coordinator", amount: 800, by: ANA, revision: 1 });
  ai.configure({ key: CITY, amount: 250, by: ANA, revision: 2 });
  expect(ai.balance(ANA)).toMatchObject({ source: "coordinator", limit: 800 });
  expect(ai.balance(CAROL)).toMatchObject({ source: "resident", limit: 400 });
  expect(ai.balance(CITY)).toMatchObject({ source: CITY, limit: 250 });
  expect(quota.city.person(CAROL).grants.map((g) => g.to)).toEqual([CAROL]);
});

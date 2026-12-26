import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import { deliver, Storage, staticKeys } from "@pol/host";
import {
  bodyCid,
  createGenesis,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { expect, test } from "vitest";
import { Config, choiceOf } from "../src/switch.ts";

const check = (config: unknown) => Config["~standard"].validate(config);

test("offer: row ids with their default, empty when left out", () => {
  expect(check({ offer: { social: false, ai: true } })).toEqual({ value: { offer: { social: false, ai: true } } });
  expect(check({})).toEqual({ value: { offer: {} } });
});

test("offer refuses a list, a default that is not true or false, a name that is no row id, and unknown fields", () => {
  const issue = (config: unknown) => {
    const got = check(config);
    return "issues" in got ? got.issues?.map((i) => i.message) : [];
  };
  expect(issue({ offer: ["social"] })).toEqual(["must be an object: row id → on by default"]);
  expect(issue({ offer: { social: "on" } })).toEqual(["social: must be true or false (on while no coordinator has chosen)"]);
  expect(issue({ offer: { "../x": true } })).toEqual(['"../x" is not a row id']);
  expect(issue({ offer: {}, rows: [] })).toEqual(["unknown field rows"]);
});

test("choiceOf falls back from demos to legacy signed agent switch record until demos is explicitly recorded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-switch-compat-"));
  const storage = new Storage(dir);
  try {
    const signer = secretKeySigner(randomSecretKey());
    const { did: city } = await createGenesis({
      rotation: rotationKey("p256", randomRotationSecret("p256")),
      zuKeys: [signer.pub],
    });
    const keys = staticKeys({ [city]: [signer.pub] });
    const putChoice = async (id: string, on: boolean, at: number) => {
      const body: ValueMap = { on, by: "did:zu:coord0000000000000000000" };
      const bCid = bodyCid(body);
      const signed = await signRecord({ by: city, to: city, type: SWITCH_TYPE, key: id, at, body: bCid }, signer);
      const cid = recordCid(signed);
      const res = await deliver({ storage, keys }, { recs: [signed], blocks: { [bCid.toString()]: body } });
      expect(res[cid.toString()]).toBe("ok");
    };

    await putChoice("agent", false, 1_000);
    expect(choiceOf(storage, city, "demos")).toEqual({ on: false, by: "did:zu:coord0000000000000000000", at: 1_000 });

    await putChoice("demos", true, 2_000);
    expect(choiceOf(storage, city, "demos")).toEqual({ on: true, by: "did:zu:coord0000000000000000000", at: 2_000 });
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

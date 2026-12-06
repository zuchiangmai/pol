import fc from "fast-check";
import { expect, test } from "vitest";
import { appKeyMissing, insSignInVia } from "../src/app-keys.ts";
import type { EmbassyAppKey } from "../src/model.ts";

const key = (name: string, set: boolean): EmbassyAppKey => ({ name, set, from: set ? "city" : "" });

const pairArb = fc.record({ read: fc.boolean(), appId: fc.boolean(), appSecret: fc.boolean(), configId: fc.boolean() });

interface Pair {
  readonly read: boolean;
  readonly appId: boolean;
  readonly appSecret: boolean;
  readonly configId: boolean;
}

const appsOf = (ins: Pair, fb: Pair) => ({
  ...(ins.read ? { ins: [key("appId", ins.appId), key("appSecret", ins.appSecret), key("configId", ins.configId)] } : {}),
  ...(fb.read ? { fb: [key("appId", fb.appId), key("appSecret", fb.appSecret)] } : {}),
});

test("Instagram lacks app keys exactly when its own pair is half set, or it has none of its own and Facebook's pair is not whole; an unread platform never lacks them (fix d06dcc07a)", () => {
  fc.assert(
    fc.property(pairArb, pairArb, (ins, fb) => {
      const apps = appsOf(ins, fb);
      const own = Number(ins.appId) + Number(ins.appSecret);
      const fbWhole = fb.read && fb.appId && fb.appSecret;
      expect(appKeyMissing("ins", apps)).toBe(ins.read && (own === 1 || (own === 0 && !fbWhole)));
      expect(appKeyMissing("fb", apps)).toBe(fb.read && !(fb.appId && fb.appSecret));
      expect(appKeyMissing("x", apps)).toBe(false);
      expect(appKeyMissing("ins", undefined)).toBe(false);
    }),
    { numRuns: 200 },
  );
});

test("Instagram signs in on its own page only with its own whole pair and no configuration id, through Facebook otherwise, and nowhere until its keys are read (fix 86d12ef57)", () => {
  fc.assert(
    fc.property(pairArb, pairArb, (ins, fb) => {
      const apps = appsOf(ins, fb);
      const via = insSignInVia(apps);
      expect(via).toBe(!ins.read ? undefined : ins.appId && ins.appSecret && !ins.configId ? "instagram" : "facebook");
      if (via === "instagram") expect(appKeyMissing("ins", apps)).toBe(false);
      if (via === "facebook" && !ins.appId && !ins.appSecret)
        expect(appKeyMissing("ins", apps)).toBe(appKeyMissing("fb", apps) || !fb.read);
    }),
    { numRuns: 200 },
  );
});

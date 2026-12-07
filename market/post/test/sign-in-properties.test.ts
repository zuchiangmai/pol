import { SOCIAL_PLATFORMS } from "@pol/contract/svc/social";
import fc from "fast-check";
import { expect, test } from "vitest";
import { SIGN_IN_PARAMS, signInFrom } from "../src/client/sign-in.ts";

const platformArb = fc.constantFrom(...SOCIAL_PLATFORMS);
const wordArb = fc.string({ unit: fc.constantFrom("a", "b", "7", "-", "_", " ", "&", "="), minLength: 1, maxLength: 12 });

test("a deep link's platform to connect and draft to open are read off the address in every case, and an address with none of the known parts is no sign-in (fix 7f49f77ae)", () => {
  fc.assert(
    fc.property(
      fc.record(
        {
          connect: fc.oneof(platformArb, wordArb),
          draft: wordArb,
          connected: fc.oneof(platformArb, wordArb),
          social_err: wordArb,
          platform: fc.oneof(platformArb, wordArb),
          other: wordArb,
        },
        { requiredKeys: [] },
      ),
      (parts) => {
        const known = (raw: string | undefined) => SOCIAL_PLATFORMS.find((p) => p === raw);
        const read = signInFrom(`?${new URLSearchParams(parts).toString()}`);
        const openConnect = known(parts.connect);
        const draftId = parts.draft?.trim() || undefined;
        const connected = known(parts.connected);
        const reason = connected ? "" : (parts.social_err ?? "");
        if (!connected && reason === "" && !openConnect && !draftId) {
          expect(read).toBeNull();
          return;
        }
        expect(read).toEqual({
          connected: connected !== undefined,
          reason,
          ...(connected ? { platform: connected } : reason !== "" && known(parts.platform) ? { platform: known(parts.platform) } : {}),
          ...(openConnect ? { openConnect } : {}),
          ...(draftId ? { draftId } : {}),
        });
        for (const key of Object.keys(parts)) if (key !== "other") expect(SIGN_IN_PARAMS).toContain(key);
      },
    ),
    { numRuns: 200 },
  );
});

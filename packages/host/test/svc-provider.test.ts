// provider(): one function for each call of a description, checked by the type checker and when the provider is made.

import { service } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { provider, SvcFailure } from "../src/svc.ts";

const echo = service({
  $type: "svc",
  v: 1,
  name: "echo",
  calls: {
    say: {
      args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
      ret: { type: "map", req: ["text", "n"], fields: { text: { type: "string" }, n: { type: "integer" } } },
    },
    ping: {},
  },
});

const ctx = { to: "city" };

describe("provider()", () => {
  test("calls the function named by the call, with the input and the context", async () => {
    const p = provider(echo, {
      say: async (input, c) => ({ text: `${input.text} to ${c.to}`, n: input.text.length }),
      ping: async () => ({}),
    });
    expect(p.description).toBe(echo);
    expect(await p.call("say", { text: "hi" }, ctx)).toEqual({ text: "hi to city", n: 2 });
    expect(await p.call("ping", {}, ctx)).toEqual({});
  });

  test("answers a call it has no function for with none", async () => {
    const p = provider(echo, { say: async () => ({ text: "", n: 0 }), ping: async () => ({}) });
    await expect(p.call("shout", {}, ctx)).rejects.toMatchObject({ word: "none" });
    await expect(p.call("toString", {}, ctx)).rejects.toBeInstanceOf(SvcFailure);
  });

  test("keeps who may call", () => {
    const p = provider(echo, { say: async () => ({ text: "", n: 0 }), ping: async () => ({}) }, (asker) => asker === "did:x");
    expect(p.allows?.("did:x")).toBe(true);
    expect(p.allows?.(undefined)).toBe(false);
    expect("allows" in provider(echo, { say: async () => ({ text: "", n: 0 }), ping: async () => ({}) })).toBe(false);
  });

  test("refuses a missing function, to the type checker and when made", () => {
    // @ts-expect-error: ping has no function
    expect(() => provider(echo, { say: async () => ({ text: "", n: 0 }) })).toThrow(/no function for the call ping/);
  });

  test("the type checker refuses a call the description does not have, and an output it does not allow", () => {
    provider(echo, {
      say: async () => ({ text: "", n: 0 }),
      ping: async () => ({}),
      // @ts-expect-error: shout is not a call of echo
      shout: async () => ({}),
    });
    provider(echo, {
      // @ts-expect-error: n is required
      say: async () => ({ text: "" }),
      ping: async () => ({}),
    });
    provider(echo, {
      // @ts-expect-error: text is a string
      say: async (input) => ({ text: input.text.length, n: 0 }),
      ping: async () => ({}),
    });
  });
});

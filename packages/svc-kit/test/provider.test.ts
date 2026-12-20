import { provider, SvcFailure, ward } from "@pol/host";
import { service } from "@pol/zu";
import { describe, expect, test } from "vitest";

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

  test("enforces declarative per-call wards before running handlers and exposes ward metadata", async () => {
    let ran = 0;
    const is = (asker: string | undefined, role: "coordinator" | "curator") =>
      (role === "coordinator" && asker === "did:coord") || (role === "curator" && asker === "did:cur");
    const p = provider(
      echo,
      {
        say: async (input) => {
          ran += 1;
          return { text: input.text, n: input.text.length };
        },
        ping: async () => ({}),
      },
      undefined,
      { say: ward(is, ["coordinator", "curator"]) },
      {
        async *say(input, caller, signal) {
          signal.throwIfAborted();
          yield { text: input.text + caller.to, n: input.text.length };
        },
      },
    );
    expect(p.wards?.say?.roles).toEqual(["coordinator", "curator"]);
    expect(p.wards?.ping).toBeUndefined();
    await expect(p.call("say", { text: "hi" }, { to: "city", asker: "did:other" })).rejects.toMatchObject({
      word: "deny",
      message: "only coordinator and curators may do this",
    });
    const { signal } = new AbortController();
    expect(() => p.watch?.("say", { text: "hi" }, ctx, signal)).toThrow(SvcFailure);
    const stream = p.watch?.("say", { text: "hi" }, { ...ctx, asker: "did:cur" }, signal);
    if (!stream) throw new Error("missing watch");
    expect(await stream[Symbol.asyncIterator]().next()).toEqual({ done: false, value: { text: "hicity", n: 2 } });
    expect(ran).toBe(0);
    expect(await p.call("say", { text: "hi" }, { to: "city", asker: "did:cur" })).toEqual({ text: "hi", n: 2 });
    expect(ran).toBe(1);
    expect(await p.call("ping", {}, { to: "city", asker: "did:other" })).toEqual({});
  });

  test("refuses a ward for an unknown call at construction time", () => {
    const anyWard = { allows: () => true };
    expect(() =>
      provider(
        echo,
        { say: async () => ({ text: "", n: 0 }), ping: async () => ({}) },
        undefined,
        // @ts-expect-error: shout is not a call of echo
        { shout: anyWard },
      ),
    ).toThrow(/ward for unknown call shout/);
  });
});

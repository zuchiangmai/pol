import { expect, test } from "vitest";
import { confirmHandle, didByDns, didByHttps, resolveHandle } from "../src/index.ts";

const A = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const B = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

const txt = (table: Record<string, string[][]>) => async (name: string) => {
  const r = table[name];
  if (!r) throw new Error("ENOTFOUND");
  return r;
};
const web = (table: Record<string, string>) =>
  (async (input: RequestInfo | URL) => {
    const body = table[String(input)];
    return body === undefined ? new Response("", { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;

test("DNS: one did= value names the DID; other values are ignored; two DIDs fail", async () => {
  expect(await didByDns("alice.4seas.example", txt({ "_zu.alice.4seas.example": [["v=spf1"], ["did=", A]] }))).toBe(A);
  expect(await didByDns("alice.4seas.example", txt({ "_zu.alice.4seas.example": [[`did=${A}`], [`did=${B}`]] }))).toBeUndefined();
  expect(await didByDns("alice.4seas.example", txt({}))).toBeUndefined();
});

test("HTTPS: the body is the DID, small whitespace stripped", async () => {
  const f = web({ "https://alice.4seas.example/.well-known/zu-did": `\n${A}\n` });
  expect(await didByHttps("alice.4seas.example", { fetch: f })).toBe(A);
  expect(await didByHttps("bob.4seas.example", { fetch: f })).toBeUndefined();
  expect(
    await didByHttps("alice.4seas.example", { fetch: web({ "https://alice.4seas.example/.well-known/zu-did": "hello" }) }),
  ).toBeUndefined();
});

test("both methods: DNS wins when they disagree; the handle is lowercased", async () => {
  const options = {
    txt: txt({ "_zu.alice.4seas.example": [[`did=${A}`]] }),
    fetch: web({ "https://alice.4seas.example/.well-known/zu-did": B }),
  };
  expect(await resolveHandle("Alice.4Seas.example", options)).toBe(A);
  expect(await resolveHandle("not a handle", options)).toBeUndefined();
});

test("confirmation needs both directions", async () => {
  const fetch = web({ "https://alice.4seas.example/.well-known/zu-did": A });
  expect(await confirmHandle("alice.4seas.example", A, ["alice.4seas.example"], { fetch })).toBe(true);
  expect(await confirmHandle("alice.4seas.example", A, [], { fetch })).toBe(false); // the DID does not claim it
  expect(await confirmHandle("alice.4seas.example", B, ["alice.4seas.example"], { fetch })).toBe(false); // the domain names another DID
});

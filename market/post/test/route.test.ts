import { expect, test } from "vitest";
import { eventDraftAddress, postRouteOf } from "../src/client/route.ts";

const TALK = "did:zu:host~talk";

test("reads a draft for an event: warm-up or recap, with any refs", () => {
  expect(postRouteOf(`from-event/${TALK}||promote`)).toEqual({ kind: "event", event: TALK, mode: "promote", refs: [] });
  expect(postRouteOf(`from-event/${TALK}|did:zu:bob~a, did:zu:bob~b|recap`)).toEqual({
    kind: "event",
    event: TALK,
    mode: "recap",
    refs: ["did:zu:bob~a", "did:zu:bob~b"],
  });
});

test("keeps the older addresses: an event and refs, refs alone, and from/<refs>", () => {
  expect(postRouteOf(`from-event/${TALK}|did:zu:bob~a`)).toEqual({ kind: "refs", event: TALK, refs: ["did:zu:bob~a"] });
  expect(postRouteOf("from-event/did:zu:bob~a,did:zu:bob~b")).toEqual({ kind: "refs", refs: ["did:zu:bob~a", "did:zu:bob~b"] });
  expect(postRouteOf("from/did:zu:bob~a")).toEqual({ kind: "refs", refs: ["did:zu:bob~a"] });
});

test("reads nothing from an empty, unknown or malformed address", () => {
  for (const sub of [
    "",
    "inbox",
    "from/",
    "from-event/",
    "from-event/||promote",
    `from-event/${TALK}||publish`,
    `from-event/${TALK}|a|b|recap`,
  ])
    expect(postRouteOf(sub), sub).toBeUndefined();
});

test("an event's draft address is one path part, so the event's ref survives the way through the shell", () => {
  const address = eventDraftAddress(TALK, "recap");
  expect(address).toBe(`/post/from-event/${encodeURIComponent(`${TALK}||recap`)}`);
  expect(postRouteOf(decodeURIComponent(address.slice("/post/".length)))).toEqual({ kind: "event", event: TALK, mode: "recap", refs: [] });
});

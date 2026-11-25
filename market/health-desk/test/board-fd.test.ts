// pol: ForceDecks devices on the desk's board (ForceDecks system document v1.0 §8.2): the backend's fd part is read
// when it's there, left out when it's malformed, and a lease held over an hour shows red. Every value is invented.

import { expect, test } from "vitest";
import { FD_LONG_MS, fdRow } from "../src/client/lib/board.ts";
import { parseBoard } from "../src/client/lib/desk.ts";

const T0 = Date.UTC(2026, 10, 24, 3, 0, 0);
const fdDevice = (fd: unknown) => ({ id: "forcedecks-01", name: "ForceDecks", self: false, kind: "forcedecks", fd });

test("the board reads a ForceDecks device's state and lease; an older backend's line without them still reads", () => {
  const b = parseBoard({
    devices: [
      fdDevice({ state: "in_use", detail: "recording_view", since: T0, lease: { label: "20261124200002 K7Q2", state: "open", since: T0 } }),
      { id: "seca-mbca-01", name: "seca", self: true },
    ],
    rooms: [],
    pending: [],
  });
  expect(b?.devices[0]).toEqual({
    id: "forcedecks-01",
    name: "ForceDecks",
    self: false,
    kind: "forcedecks",
    fd: { state: "in_use", detail: "recording_view", since: T0, lease: { label: "20261124200002 K7Q2", state: "open", since: T0 } },
  });
  expect(b?.devices[1]).toEqual({ id: "seca-mbca-01", name: "seca", self: true });
});

test("a device the backend never heard from reads with no since", () => {
  const b = parseBoard({ devices: [fdDevice({ state: "unavailable", detail: "no_heartbeat", since: null })], rooms: [], pending: [] });
  expect(b?.devices[0]?.fd).toEqual({ state: "unavailable", detail: "no_heartbeat", since: null });
});

test("a malformed fd part is left out, and the rest of the board still reads", () => {
  const b = parseBoard({ devices: [fdDevice({ state: "weird", since: T0 })], rooms: [], pending: [] });
  expect(b?.devices[0]).toEqual({ id: "forcedecks-01", name: "ForceDecks", self: false, kind: "forcedecks" });
});

test("who holds it and for how long; over an hour is long; a closed lease holds nothing", () => {
  const open = {
    state: "in_use" as const,
    detail: null,
    since: T0,
    lease: { label: "20261124200002 K7Q2", state: "open" as const, since: T0 },
  };
  expect(fdRow(open, T0 + 10 * 60_000)).toEqual({ state: "in_use", label: "20261124200002 K7Q2", held: 600_000, long: false });
  expect(fdRow(open, T0 + FD_LONG_MS + 1).long).toBe(true);
  expect(fdRow({ ...open, state: "available", lease: { ...open.lease, state: "closed" } }, T0 + 2 * FD_LONG_MS)).toEqual({
    state: "available",
    label: null,
    held: null,
    long: false,
  });
});

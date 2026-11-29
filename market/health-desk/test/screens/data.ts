import type { Board } from "../../src/client/lib/desk.ts";
import type { DeskSeen } from "../../src/model.ts";

export const NOW = Date.UTC(2026, 10, 18, 9);

/** This device's desk account. */
export const ME = "a".repeat(64);
/** A customer, and the code they showed. */
export const UID = "c".repeat(64);
export const QR = `SBH1:${UID.toUpperCase()}:${"A".repeat(52)}`;

export const BOARD: Board = {
  devices: [
    { id: "scale-1", name: "体重秤", self: true },
    {
      id: "bia-1",
      name: "人体成分仪",
      self: false,
      open: { session: "s-1", device: "bia-1", uid: UID, from: NOW - 600_000, until: NOW + 3 * 3_600_000, code: "180013" },
    },
    {
      id: "forcedecks-01",
      name: "VALD ForceDecks",
      self: false,
      kind: "forcedecks",
      fd: {
        state: "in_use",
        detail: "recording_view",
        since: NOW - 75 * 60_000,
        lease: { label: "20261124200002 K7Q2", state: "open", since: NOW - 75 * 60_000 },
      },
    },
    {
      id: "forcedecks-02",
      name: "VALD ForceDecks 2",
      self: false,
      kind: "forcedecks",
      fd: {
        state: "unavailable",
        detail: "no_plate",
        since: NOW - 2 * 60_000,
        lease: { label: "20261118085500 M3RX", state: "open", since: NOW - 5 * 60_000 },
      },
    },
    {
      id: "forcedecks-03",
      name: "VALD ForceDecks 3",
      self: false,
      kind: "forcedecks",
      fd: { state: "unavailable", detail: "no_plate", since: NOW },
    },
  ],
  rooms: [{ id: "room-1", name: "一号房" }],
  pending: [{ id: "p-1", device: "scale-1", at: NOW - 3_600_000, hint: "患者编号 48213（无效）" }],
};

export const NOTES: Readonly<Record<string, string>> = { [UID]: "王女士" };
export const RECENT: readonly DeskSeen[] = [{ uid: UID, qr: QR, at: NOW - 300_000 }];

/** A desk code as V0.2's QR draws it: a 2×2 figure is enough to compare the markup. */
export const PASS = { size: 2, ground: "#FFFFFF", light: "M0 0h2v2H0z", ink: "#0A1D15", dark: "M0 0.5h1" } as const;

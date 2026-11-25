// preview-releases.ts: which releases of the preview go once a new one is
// live, and whether the disk has room for a deploy. Fed with fixtures; what
// install.sh does with the answers is in preview-deploy.test.ts.

import { expect, test } from "vitest";
import { free, outdated, room } from "./preview-releases.ts";

/** A release last made live (or, never live, installed) on this day of November 2026. */
const on = (name: string, day: number) => ({ name, at: Date.UTC(2026, 10, day) });

test("five releases are kept, the ones installed most recently; the rest go, oldest first", () => {
  const releases = [on("c3", 3), on("g7", 7), on("a1", 1), on("e5", 5), on("b2", 2), on("f6", 6), on("d4", 4)];

  expect(outdated(releases, "g7", "f6")).toEqual(["a1", "b2"]);
});

test("the live release and the one live before it stay whatever their age, and count among the five", () => {
  // As on the machine at the first run: the live one and the one before carry short SHAs and are the oldest there.
  const releases = [on("0ld0ld0", 1), on("5854a0c9", 2), on("c3", 3), on("d4", 4), on("e5", 5), on("f6", 6), on("g7", 7)];

  expect(outdated(releases, "5854a0c9", "0ld0ld0")).toEqual(["c3", "d4"]);
  expect(outdated(releases, "0ld0ld0", null)).toEqual(["5854a0c9", "c3"]);
});

test("releases of the same time are told apart by name, so the answer does not depend on how the directory lists them", () => {
  const newer = [on("c3", 3), on("d4", 4), on("e5", 5), on("f6", 6)];

  expect(outdated([on("aa", 1), on("bb", 1), ...newer], "f6", "e5")).toEqual(["aa"]);
  expect(outdated([on("bb", 1), on("aa", 1), ...newer], "f6", "e5")).toEqual(["aa"]);
});

test("nothing is named for removal while it is not known which release is live", () => {
  const releases = [on("a1", 1), on("b2", 2), on("c3", 3), on("d4", 4), on("e5", 5), on("f6", 6)];

  expect(() => outdated(releases, "", null)).toThrow("the live release is not one of the releases; nothing is removed");
  expect(() => outdated(releases, "9z", "f6")).toThrow("the live release is not one of the releases; nothing is removed");
});

const MB = 1024 * 1024;

test("a deploy has room on a disk with a gigabyte free, and none on one with less; either way it says how much is free and how much is needed", () => {
  // The preview on 2026-11-25: 9.0 GB free.
  expect(room(9413536 * 1024)).toEqual({ enough: true, says: "9192 MB free, 1024 MB needed" });
  expect(room(412 * MB)).toEqual({ enough: false, says: "412 MB free, 1024 MB needed" });
  expect(room(1024 * MB)).toEqual({ enough: true, says: "1024 MB free, 1024 MB needed" });
  // One byte short is short, and is not said to be 1024 MB.
  expect(room(1024 * MB - 1)).toEqual({ enough: false, says: "1023 MB free, 1024 MB needed" });
});

test("what `df -Pk` prints is read as the bytes still free, on Linux and on macOS", () => {
  const linux = `Filesystem     1024-blocks     Used Available Capacity Mounted on
/dev/vda1         25624756 15169364   9413536      62% /
`;
  const macos = `Filesystem   1024-blocks      Used Available Capacity  Mounted on
/dev/disk3s5   482746452 142950220 289872236    34%    /System/Volumes/Data
`;
  // A file system whose name has a space in it.
  const spaced = `Filesystem    1024-blocks Used Available Capacity  Mounted on
map auto_home           0    0         0   100%    /System/Volumes/Data/home
`;

  expect(free(linux)).toBe(9413536 * 1024);
  expect(free(macos)).toBe(289872236 * 1024);
  expect(free(spaced)).toBe(0);
});

test("what is not the answer of `df -Pk` for one directory is refused, not read as some number", () => {
  for (const said of [
    "",
    "df: /srv/pol-releases: No such file or directory",
    "Filesystem 1024-blocks Used Available Capacity Mounted on\n",
  ]) {
    expect(() => free(said)).toThrow("df -Pk did not say how much is free");
  }
});

import { expect, test } from "vitest";
import { check, checkReleaseHygiene } from "./check-commits.ts";

test("a message in English passes", () => {
  expect(check([{ id: "abc1234", text: "Put the city's bar over Settings. app-hall 0.1.13\n\nAcross both columns." }])).toEqual([]);
});

test("a Chinese word or full-width punctuation fails, naming the commit and the character", () => {
  expect(
    check([
      { id: "abc1234", text: "Put the city's bar over 设置" },
      { id: "def5678", text: "Keep the line as tall\n\nas it was（24px）" },
    ]),
  ).toEqual([
    `abc1234 "Put the city's bar over 设置": says "设"; write the whole message in English`,
    `def5678 "Keep the line as tall": says "（"; write the whole message in English`,
  ]);
});

test("checkReleaseHygiene rejects PR version bumps, existing CHANGELOG edits, and root package.json version while allowing new apps", () => {
  expect(
    checkReleaseHygiene([
      { path: "package.json", before: '{"name":"pol"}', after: '{"name":"pol","version":"0.4.0"}' },
      { path: "market/mail/CHANGELOG.md", before: "# 0.1.0\n", after: "# 0.1.1\n" },
      { path: "market/mail/package.json", before: '{"version":"0.1.0"}', after: '{"version":"0.1.1"}' },
      { path: "market/newapp/package.json", before: undefined, after: '{"version":"0.1.0"}' },
      { path: "market/newapp/CHANGELOG.md", before: undefined, after: "# 0.1.0\n" },
    ]),
  ).toEqual([
    expect.stringContaining("root package.json must stay unversioned"),
    expect.stringContaining("do not modify CHANGELOG.md in PRs"),
    expect.stringContaining("do not bump package version (0.1.0 -> 0.1.1)"),
  ]);

  expect(
    checkReleaseHygiene([
      { path: "package.json", before: '{"name":"pol"}', after: '{"name":"pol","scripts":{}}' },
      { path: "market/mail/package.json", before: '{"version":"0.1.0"}', after: '{"version":"0.1.0","dependencies":{}}' },
    ]),
  ).toEqual([]);
});

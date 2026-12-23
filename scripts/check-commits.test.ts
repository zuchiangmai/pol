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

test("checkReleaseHygiene allows strict forward X.Y.Z bumps on market/*, apps/*, and packages/app-* plus new packages", () => {
  expect(
    checkReleaseHygiene([
      { path: "package.json", before: '{"name":"pol"}', after: '{"name":"pol","scripts":{}}' },
      { path: "market/health/package.json", before: '{"version":"0.1.48"}', after: '{"version":"0.1.49"}' },
      { path: "market/mail/package.json", before: '{"version":"0.1.9"}', after: '{"version":"0.1.10"}' },
      { path: "market/events/package.json", before: '{"version":"0.1.47"}', after: '{"version":"0.2.0"}' },
      { path: "apps/web/package.json", before: '{"version":"0.6.104"}', after: '{"version":"0.6.105"}' },
      { path: "apps/cli/package.json", before: '{"version":"0.1.38"}', after: '{"version":"1.0.0"}' },
      { path: "packages/app-hall/package.json", before: '{"version":"0.1.34"}', after: '{"version":"0.1.35"}' },
      { path: "packages/app-notes/package.json", before: '{"version":"0.0.0"}', after: '{"version":"0.1.0"}' },
      { path: "market/mail/package.json", before: '{"version":"0.1.0"}', after: '{"version":"0.1.0","dependencies":{}}' },
      { path: "packages/zu/package.json", before: '{"version":"0.1.13"}', after: '{"version":"0.1.13","dependencies":{}}' },
      { path: "market/newapp/package.json", before: undefined, after: '{"version":"0.1.0"}' },
      { path: "market/newapp/CHANGELOG.md", before: undefined, after: "# 0.1.0\n" },
    ]),
  ).toEqual([]);
});

test("checkReleaseHygiene rejects downgrades, malformed or missing app semver, internal package bumps, root version, and CHANGELOG edits", () => {
  const problems = checkReleaseHygiene([
    { path: "package.json", before: '{"name":"pol"}', after: '{"name":"pol","version":"0.4.0"}' },
    { path: "market/mail/CHANGELOG.md", before: "# 0.1.0\n", after: "# 0.1.1\n" },
    { path: "market/health/package.json", before: '{"version":"0.1.48"}', after: '{"version":"0.1.47"}' },
    { path: "apps/web/package.json", before: '{"version":"0.6.10"}', after: '{"version":"0.6.9"}' },
    { path: "packages/app-hall/package.json", before: '{"version":"0.1.34"}', after: '{"version":"0.1.35-rc.1"}' },
    { path: "market/clock/package.json", before: '{"version":"0.1.17"}', after: '{"version":"v0.1.18"}' },
    { path: "market/curate/package.json", before: '{"version":"0.1.33"}', after: '{"version":"01.1.34"}' },
    { path: "market/echo/package.json", before: '{"version":"0.1.27"}', after: '{"name":"@pol-market/echo"}' },
    { path: "packages/zu/package.json", before: '{"version":"0.1.13"}', after: '{"version":"0.1.14"}' },
    { path: "packages/client/ui-kit/package.json", before: '{"version":"0.1.24"}', after: '{"version":"0.1.25"}' },
  ]);

  expect(problems).toEqual([
    expect.stringContaining("root package.json must stay unversioned"),
    expect.stringContaining("do not modify CHANGELOG.md in PRs"),
    expect.stringMatching(/market\/health\/package\.json:.*0\.1\.48 -> 0\.1\.47.*Fix:/),
    expect.stringMatching(/apps\/web\/package\.json:.*0\.6\.10 -> 0\.6\.9.*Fix:/),
    expect.stringMatching(/packages\/app-hall\/package\.json:.*0\.1\.35-rc\.1.*Fix:/),
    expect.stringMatching(/market\/clock\/package\.json:.*v0\.1\.18.*Fix:/),
    expect.stringMatching(/market\/curate\/package\.json:.*01\.1\.34.*Fix:/),
    expect.stringMatching(/market\/echo\/package\.json:.*missing.*Fix:/),
    expect.stringMatching(/packages\/zu\/package\.json:.*0\.1\.13 -> 0\.1\.14.*Fix:/),
    expect.stringMatching(/packages\/client\/ui-kit\/package\.json:.*0\.1\.24 -> 0\.1\.25.*Fix:/),
  ]);
});

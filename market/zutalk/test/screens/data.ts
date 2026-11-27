// Deterministic fixture data for ZuTalk's HTML screen snapshots.

import type { ZutalkCity, ZutalkGrant } from "../../src/model.ts";

export const FROM = Date.UTC(2026, 10, 18);
export const DAY = 86_400_000;

export const CITY: ZutalkCity = { id: "did:zu:city", name: "测试城" };

export const NAMES: Readonly<Record<string, string>> = {
  "did:zu:ada": "阿达",
  "did:zu:bob": "小博",
  "did:zu:carol": "卡萝",
};

export const RESIDENTS: readonly string[] = ["did:zu:ada", "did:zu:bob", "did:zu:carol"];

export const GRANTS: readonly ZutalkGrant[] = [
  {
    id: "did:zu:ada~g2",
    by: "did:zu:ada",
    to: "did:zu:bob",
    at: FROM + 7_200_000,
    cents: 1000,
    until: FROM + 90 * DAY,
    active: true,
    pending: false,
    mineToRevoke: true,
  },
  {
    id: "did:zu:ada~g1",
    by: "did:zu:ada",
    to: "did:zu:carol",
    at: FROM - 2 * DAY,
    cents: 500,
    until: FROM - 3_600_000,
    active: false,
    pending: false,
    mineToRevoke: true,
  },
];

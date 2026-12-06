import { defineTable, s } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";
import type { PlatformStatus, SocialAccount } from "./model.ts";

const ACCOUNT_TYPE = "post/account";

export interface AccountBody {
  readonly city: string;
  readonly platform: string;
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatar?: string;
  readonly at: number;
  readonly leaving?: boolean;
  readonly lost?: boolean;
}

export const AccountTable = defineTable({
  type: ACCOUNT_TYPE,
  reach: "self",
  schema: s.object({
    city: s.string(200),
    platform: s.string(32),
    id: s.string(200),
    handle: s.string(200),
    name: s.string(500),
    avatar: s.optional(s.string(2000)),
    at: s.int(),
    leaving: s.optional(s.boolean()),
    lost: s.optional(s.boolean()),
  }),
});

export const accountKey = (city: string, platform: string, id: string): string => `${city}|${platform}|${id}`;

const ownOf = (rows: readonly AccountBody[], city: string, platform: SocialPlatform): AccountBody[] =>
  rows.filter((r) => r.city === city && r.platform === platform).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

export function withRecordedAccounts(platforms: readonly PlatformStatus[], rows: readonly AccountBody[], city: string): PlatformStatus[] {
  return platforms.map((p) => {
    const recorded = ownOf(rows, city, p.platform);
    const hostOwn = p.accounts.filter((a) => a.owner === "me");
    const own: SocialAccount[] = recorded
      .filter((r) => !r.leaving)
      .map((r) => {
        const read = hostOwn.find((a) => a.id === r.id);
        const avatar = read?.avatar ?? r.avatar;
        return {
          platform: p.platform,
          id: r.id,
          handle: read?.handle ?? r.handle,
          name: read?.name ?? r.name,
          ...(avatar ? { avatar } : {}),
          owner: "me",
          broken: r.lost === true || read?.broken === true,
        };
      });
    for (const a of hostOwn) if (!recorded.some((r) => r.id === a.id)) own.push(a);
    const first = own.find((a) => !a.broken);
    return {
      ...p,
      accounts: [...own, ...p.accounts.filter((a) => a.owner !== "me")],
      connected: first !== undefined,
      ...(first ? { handle: first.handle, name: first.name } : {}),
    };
  });
}

interface AccountPlan {
  readonly put: readonly AccountBody[];
  readonly remove: readonly string[];
  readonly logout: readonly string[];
}

export function reconcileAccounts(
  rows: readonly AccountBody[],
  city: string,
  platform: SocialPlatform,
  hostOwn: readonly SocialAccount[],
  now: number,
): AccountPlan {
  const mine = ownOf(rows, city, platform);
  const put: AccountBody[] = [];
  const remove: string[] = [];
  const logout: string[] = [];
  for (const a of hostOwn) {
    const row = mine.find((r) => r.id === a.id);
    if (!row) {
      put.push({ city, platform, id: a.id, handle: a.handle, name: a.name, ...(a.avatar ? { avatar: a.avatar } : {}), at: now });
    } else if (row.leaving) {
      logout.push(a.id);
    } else if (row.lost || row.handle !== a.handle || row.name !== a.name || (a.avatar !== undefined && row.avatar !== a.avatar)) {
      const { lost: _, ...kept } = row;
      put.push({ ...kept, handle: a.handle, name: a.name, ...(a.avatar ? { avatar: a.avatar } : {}) });
    }
  }
  for (const row of mine) {
    if (hostOwn.some((a) => a.id === row.id)) continue;
    if (row.leaving) remove.push(accountKey(city, platform, row.id));
    else if (!row.lost) put.push({ ...row, lost: true });
  }
  return { put, remove, logout };
}

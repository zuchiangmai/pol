// The person's own connected social accounts, as their own records (pol#122). The tokens stay on the city's host,
// which needs them to send scheduled posts while the device is away; that an account is connected, as whom, is the
// person's: a Personal Pod `self` table (zumind 0181), sealed to the person and carried to their other devices.
//
// A row is written once the host has the account (after a sign-in, or when the host's reading lists one the device
// has no row for). Disconnecting marks the row `leaving` first, so the account goes from the page at once, offline
// too; the host is told then, or at its next reading. A row the host no longer holds is marked `lost`, shown as needing
// to be connected again, never dropped silently. The city's accounts are the city's, and stay the host's to list.

import { defineTable, s } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";
import type { PlatformStatus, SocialAccount } from "./model.ts";

export const ACCOUNT_TYPE = "post/account";

export interface AccountBody {
  /** The city whose host holds the account's token. */
  readonly city: string;
  readonly platform: string;
  /** The platform's id of the account. */
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatar?: string;
  /** When it was connected, ms. */
  readonly at: number;
  /** The person disconnected it; the host has not yet been told. */
  readonly leaving?: boolean;
  /** The host answered without it: it needs connecting again. */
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

/**
 * The platforms as the person sees them: their own accounts from their records first (with what the host's latest
 * reading adds: a newer handle, broken), then the city's from that reading. An account the host lists and no row holds
 * yet is shown too: its row is on its way.
 */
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
      accounts: [...own, ...p.accounts.filter((a) => a.owner === "city")],
      connected: first !== undefined,
      ...(first ? { handle: first.handle, name: first.name } : {}),
    };
  });
}

export interface AccountPlan {
  /** Rows to write: an account the host has and no row holds, or a row the host's reading changes. */
  readonly put: readonly AccountBody[];
  /** Keys of rows done with: disconnected, and the host no longer holds them. */
  readonly remove: readonly string[];
  /** Ids the person disconnected that the host still holds: tell the host. */
  readonly logout: readonly string[];
}

/** What a reading of the person's own accounts on one platform, from the host that answered, changes in their rows. */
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

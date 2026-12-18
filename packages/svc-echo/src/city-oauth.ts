import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { HeldRecord } from "@pol/contract/records";
import {
  isSocialGrantee,
  parseSocialEntity,
  parseSocialGrant,
  type ResolvedSocialEntity,
  resolveSocialEntities,
  SOCIAL_ENTITY_TYPE,
  SOCIAL_GRANT_TYPE,
  SOCIAL_PLATFORMS,
  type SocialEntityVersion,
  type SocialGrant,
  type SocialGrantRole,
  type SocialPlatform,
} from "@pol/contract/svc/social";

export interface CityOAuthAccount {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly at: number;
}

const safeName = (raw: string): string => raw.replace(/[^A-Za-z0-9._-]/g, "_");

function readCredMeta(
  file: string,
  expectedHolder: string,
): { readonly id: string; readonly handle: string; readonly name: string; readonly at: number } | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.holder === "string" && obj.holder && obj.holder !== expectedHolder) return undefined;
    const acct = obj.account;
    if (typeof acct !== "object" || acct === null || Array.isArray(acct)) return undefined;
    const a = acct as Record<string, unknown>;
    const id = typeof a.id === "string" ? a.id.trim() : "";
    const handle = typeof a.handle === "string" ? a.handle.trim().replace(/^@+/, "") : "";
    const name = typeof a.name === "string" ? a.name.trim() : "";
    const at = typeof obj.at === "number" && Number.isFinite(obj.at) ? obj.at : 0;
    if (!id || (!handle && !name)) return undefined;
    return { id, handle: handle || name, name: name || handle, at };
  } catch {
    return undefined;
  }
}

export function readCityOAuthAccounts(root: string, city: string): readonly CityOAuthAccount[] {
  const base = join(root, "social", safeName(city));
  if (!existsSync(base)) return [];
  const out: CityOAuthAccount[] = [];
  const seen = new Set<string>();
  const holderSlug = safeName(city);
  for (const platform of SOCIAL_PLATFORMS) {
    const pushFrom = (file: string) => {
      const meta = readCredMeta(file, city);
      if (!meta) return;
      const key = `${platform}\u0000${meta.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ platform, ...meta });
    };
    const holderDir = join(base, platform, holderSlug);
    if (existsSync(holderDir)) {
      let isDir = false;
      try {
        isDir = statSync(holderDir).isDirectory();
      } catch {}
      if (isDir) {
        for (const name of readdirSync(holderDir)) {
          if (name.endsWith(".json")) pushFrom(join(holderDir, name));
        }
      }
    }
    const legacyFile = join(base, platform, `${holderSlug}.json`);
    if (existsSync(legacyFile)) pushFrom(legacyFile);
  }
  return out.sort((a, b) => a.at - b.at || a.platform.localeCompare(b.platform) || a.id.localeCompare(b.id));
}

export function foldSocialEntitiesFromHeld(
  held: readonly HeldRecord[],
  city: string,
  isCoordinator: (did: string) => boolean,
): readonly ResolvedSocialEntity[] {
  const versions: SocialEntityVersion[] = [];
  for (const rec of held) {
    if (rec.header.to !== city || rec.header.type !== SOCIAL_ENTITY_TYPE || !rec.body) continue;
    const entity = parseSocialEntity(rec.body as Readonly<Record<string, unknown>>);
    if (!entity) continue;
    versions.push({
      key: rec.header.key,
      by: rec.header.by,
      at: Number(rec.header.at),
      cid: rec.cid.toString(),
      pending: rec.pending === true,
      entity,
    });
  }
  return resolveSocialEntities(versions, isCoordinator);
}

export function foldSocialGrantsFromHeld(
  held: readonly HeldRecord[],
  city: string,
  isCoordinator: (did: string) => boolean,
): readonly SocialGrant[] {
  const latestByKey = new Map<string, { readonly at: number; readonly cid: string; readonly grant: SocialGrant }>();
  for (const rec of held) {
    if (rec.header.to !== city || rec.header.type !== SOCIAL_GRANT_TYPE || !rec.body) continue;
    const grant = parseSocialGrant(rec.body as Readonly<Record<string, unknown>>);
    if (!grant || grant.holder !== city) continue;
    if (!isCoordinator(rec.header.by)) continue;
    const at = Number(rec.header.at);
    const cid = rec.cid.toString();
    const prev = latestByKey.get(rec.header.key);
    if (!prev || at > prev.at || (at === prev.at && cid > prev.cid)) {
      latestByKey.set(rec.header.key, { at, cid, grant });
    }
  }
  return [...latestByKey.values()].map((v) => v.grant);
}

export function isEntitySocialGrantee(
  entity: Pick<ResolvedSocialEntity, "accounts">,
  grants: readonly SocialGrant[],
  did: string,
  hasRole: (role: SocialGrantRole) => boolean,
): boolean {
  for (const acct of entity.accounts) {
    for (const grant of grants) {
      if (grant.platform === acct.platform && grant.account === acct.account && isSocialGrantee(grant, did, hasRole)) {
        return true;
      }
    }
  }
  return false;
}

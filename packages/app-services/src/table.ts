// 「服务」's model (model.ts): the device's service table (ctx.services),
// variable store (ctx.env), and active social publishing accounts read into one
// snapshot, plus the actions the person takes on them.

import { cell } from "@pol/app-kit";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";
import type { SvcBridge, Variable } from "@pol/device";
import type { Context } from "cordis";
import type { ServiceRow, Services, ServicesModel, SocialAccountState, SocialAuthStart, SourceCard, SourceKey } from "./model.ts";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The services a source provides in svc.<name> (packages/device services.ts). */
const SVC = "svc.";

interface KeysLike {
  did(): string | undefined;
}

function bridgeOf(ctx: Context, platform: SocialPlatform): SvcBridge | undefined {
  return ctx.get(`svc.${platform}`) as SvcBridge | undefined;
}

export function servicesModel(ctx: Context): ServicesModel {
  let socialState: readonly SocialAccountState[] = [];

  const keyOf = (variable: Variable): SourceKey => {
    const value = variable.secret ? undefined : ctx.env.read(variable.name);
    return {
      name: variable.name,
      secret: variable.secret,
      value,
      set: variable.secret || (value !== undefined && value !== ""),
      hosts: variable.hosts,
    };
  };

  const read = (): Services => {
    const rows: readonly ServiceRow[] = ctx.services.list();
    const bySource = new Map<string, { source: ServiceRow["sources"][number]; services: string[] }>();
    for (const row of rows) {
      for (const source of row.sources) {
        const card = bySource.get(source.id) ?? { source, services: [] };
        card.services.push(row.name);
        bySource.set(source.id, card);
      }
    }
    const variables = ctx.env.list();
    const cards: SourceCard[] = [...bySource.values()].map(({ source, services }) => ({
      source,
      services,
      keys: variables.filter((v) => v.plugins.includes(source.id)).map(keyOf),
    }));
    const loose = variables.filter((v) => !v.plugins.some((p) => bySource.has(p))).map(keyOf);
    const hasSocial = rows.some((r) => (SOCIAL_PLATFORMS as readonly string[]).includes(r.name) && r.active !== undefined);
    return hasSocial ? { rows, cards, loose, social: socialState } : { rows, cards, loose };
  };

  const table = cell(read());
  let live = true;
  ctx.effect(
    () => () => {
      live = false;
    },
    "services.table",
  );

  const again = (): void => {
    if (!live) return;
    const was = table.getSnapshot();
    const now = read();
    const rows = same(now.rows, was.rows) ? was.rows : now.rows;
    const cards = same(now.cards, was.cards) ? was.cards : now.cards;
    const loose = same(now.loose, was.loose) ? was.loose : now.loose;
    const social = same(now.social, was.social) ? was.social : now.social;
    if (rows !== was.rows || cards !== was.cards || loose !== was.loose || social !== was.social) {
      table.set(social !== undefined ? { rows, cards, loose, social } : { rows, cards, loose });
    }
  };

  const refreshSocial = async (): Promise<void> => {
    if (!live) return;
    const did = (ctx.get("keys") as KeysLike | undefined)?.did();
    const next: SocialAccountState[] = [];
    for (const platform of SOCIAL_PLATFORMS) {
      const bridge = bridgeOf(ctx, platform);
      if (!bridge) continue;
      if (!did) {
        next.push({ platform, on: false, broken: false, authKind: platform === "bsky" ? "password" : "oauth", queued: 0 });
        continue;
      }
      try {
        const res = await bridge.call("state", {});
        const acc =
          res.account && typeof res.account === "object" && !Array.isArray(res.account)
            ? (res.account as Record<string, unknown>)
            : undefined;
        next.push({
          platform,
          on: res.on === true,
          broken: res.broken === true,
          authKind: typeof res.authKind === "string" ? res.authKind : "password",
          queued: typeof res.queued === "number" ? res.queued : Number(res.queued ?? 0),
          ...(acc && typeof acc.id === "string" && typeof acc.handle === "string"
            ? {
                account: {
                  id: acc.id,
                  handle: acc.handle,
                  name: typeof acc.name === "string" ? acc.name : acc.handle,
                  ...(typeof acc.avatar === "string" ? { avatar: acc.avatar } : {}),
                },
              }
            : {}),
        });
      } catch {
        next.push({ platform, on: false, broken: false, authKind: "password", queued: 0 });
      }
    }
    socialState = next;
    again();
  };

  const settled = (): Promise<void> =>
    ctx.services.settled().then(
      () => {
        again();
        return refreshSocial();
      },
      () => {
        again();
        return refreshSocial();
      },
    );

  ctx.on("internal/service", (name) => {
    if (name.startsWith(SVC)) void settled();
  });
  void settled();

  return {
    sources: {
      services: {
        getSnapshot: table.getSnapshot,
        subscribe(listener) {
          const off = table.subscribe(listener);
          again();
          void refreshSocial();
          return off;
        },
      },
    },
    choose: async (service, source) => {
      ctx.services.choose(service, source);
      await settled();
    },
    setKey: async (name, value) => {
      const held = ctx.env.list().find((v) => v.name === name);
      ctx.env.set(name, value, held ? { secret: held.secret, hosts: held.hosts } : {});
      again();
    },
    deleteKey: async (name) => {
      ctx.env.delete(name);
      again();
    },
    importEnv: async (text) => {
      const taken = ctx.env.import(text).length;
      await settled();
      return taken;
    },
    socialAuth: async (platform, redirectUri) => {
      const bridge = bridgeOf(ctx, platform);
      if (!bridge) throw new Error("此平台服务尚未启用");
      const res = await bridge.call("auth", redirectUri ? { redirectUri } : {});
      const out: SocialAuthStart = {
        kind: typeof res.kind === "string" ? res.kind : "password",
        ...(typeof res.url === "string" ? { url: res.url } : {}),
        ...(typeof res.state === "string" ? { state: res.state } : {}),
        ...(typeof res.publicKey === "string" ? { publicKey: res.publicKey } : {}),
      };
      return out;
    },
    socialLogin: async (platform, input) => {
      const bridge = bridgeOf(ctx, platform);
      if (!bridge) throw new Error("此平台服务尚未启用");
      await bridge.call("login", {
        kind: input.kind,
        ...(input.handle ? { handle: input.handle } : {}),
        ...(input.secret ? { secret: input.secret } : {}),
        ...(input.pds ? { pds: input.pds } : {}),
        ...(input.fid ? { fid: input.fid } : {}),
        ...(input.state ? { state: input.state } : {}),
      });
      await refreshSocial();
    },
    socialLogout: async (platform) => {
      const bridge = bridgeOf(ctx, platform);
      if (!bridge) throw new Error("此平台服务尚未启用");
      await bridge.call("logout", {});
      await refreshSocial();
    },
  };
}

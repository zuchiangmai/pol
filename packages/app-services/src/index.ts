// 「服务」(zumind 0128, 0129): the device's service table and variable store,
// as a section of 设置. It belongs to the boot group, so it runs with its real
// ctx (zumind 0132). Its view came with pol (packages/ui/src/views/services)
// and fills V0.2's place hall.section; this plugin hands it an `api`
// (@pol/app-kit/views/services) with ctx.slots.show.
//
// Each service an app needs, with who provides it; each source on its own
// card with the API keys it may use. A key belongs to the source that may use
// it: a source's id is the plugin that offers it (or "city"), and a variable
// names the plugins that may use it. A key no source may use yet is listed on
// its own, until the source that uses it comes.
import type { ServiceRow, ServicesApi, SourceCard, SourceKey } from "@pol/app-kit/views/services";
import type { Variable } from "@pol/device";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };

export const name = "app-services";
export const about = {
  title: "服务",
  summary: "每种服务用哪个来源，和各来源要的密钥",
  version: pkg.version,
  home: "/settings/hall/services",
};
export const inject = ["slots", "services", "env"];

export function apply(ctx: Context): void {
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  // The table settles after a choice or a source coming or going; the view hears of it then.
  const settle = (): void => void ctx.services.settled().then(changed, changed);

  // A variable is in the store only once it has a value; a secret's value is never read back, only that it is there.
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

  const list = (): ServiceRow[] => ctx.services.list();

  const cards = (): SourceCard[] => {
    const bySource = new Map<string, { source: ServiceRow["sources"][number]; services: string[] }>();
    for (const row of list()) {
      for (const source of row.sources) {
        const card = bySource.get(source.id) ?? { source, services: [] };
        card.services.push(row.name);
        bySource.set(source.id, card);
      }
    }
    const variables = ctx.env.list();
    return [...bySource.values()].map(({ source, services }) => ({
      source,
      services,
      keys: variables.filter((v) => v.plugins.includes(source.id)).map(keyOf),
    }));
  };

  const loose = (): SourceKey[] => {
    const sources = new Set(cards().map((c) => c.source.id));
    return ctx.env
      .list()
      .filter((v) => !v.plugins.some((p) => sources.has(p)))
      .map(keyOf);
  };

  const api: ServicesApi = {
    list,
    choose: (service, source) => {
      ctx.services.choose(service, source);
      settle();
    },
    cards,
    loose,
    setKey: (key, value) => {
      const held = ctx.env.list().find((v) => v.name === key);
      ctx.env.set(key, value, held ? { secret: held.secret, hosts: held.hosts } : {});
      changed();
    },
    importEnv: (text) => {
      const taken = ctx.env.import(text).length;
      settle();
      return taken;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  ctx.slots.show("services.section", api);
  settle();
}

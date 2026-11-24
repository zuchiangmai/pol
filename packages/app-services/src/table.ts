// 「服务」's model (model.ts): the device's service table (ctx.services) and
// variable store (ctx.env), read into one snapshot, and the three things the
// person does with them. Both are held in memory on this device: nothing here
// waits for the network.
//
// The table is read again after each of the person's choices has settled,
// when a service comes or goes (a source that came or went, ctx.services
// providing or retracting svc.<name>), and as a component starts listening:
// a source offered beside the one in use, and a key granted to a plugin as
// it is installed, say nothing when they happen, and the section shows them
// the next time it is opened. Each read keeps the parts that did not change.

import { cell } from "@pol/app-kit";
import type { Variable } from "@pol/device";
import type { Context } from "cordis";
import type { ServiceRow, Services, ServicesModel, SourceCard, SourceKey } from "./model.ts";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The services a source provides in svc.<name> (packages/device services.ts). */
const SVC = "svc.";

export function servicesModel(ctx: Context): ServicesModel {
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

  // A source's id is the plugin that offers it (or "city"), and a variable names the plugins that may use it.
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
    return { rows, cards, loose };
  };

  const table = cell(read());
  // Once the plugin is gone, nothing is read: a change that settles after it went is no one's.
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
    if (rows !== was.rows || cards !== was.cards || loose !== was.loose) table.set({ rows, cards, loose });
  };
  // A change to the table takes effect in turn (ctx.services settled); the table is read once it has, or once it
  // failed to (a source that would not start says so in its own row).
  const settled = (): Promise<void> => ctx.services.settled().then(again, again);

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
  };
}

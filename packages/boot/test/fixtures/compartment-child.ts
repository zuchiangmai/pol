import { Context, Service } from "cordis";
import { type AppFacing, appSurface, createWorkerPlugin, loadInCompartment } from "../../src/sandbox/index.ts";

class Parrot extends Service implements AppFacing {
  readonly [appSurface] = ["say"];
  readonly heard: string[] = [];
  constructor(ctx: Context) {
    super(ctx, "parrot");
  }
  say(text: string): void {
    this.heard.push(`${this.ctx.fiber.name}: ${text}`);
  }
}

async function probeWorker(source: string): Promise<string> {
  const root = new Context();
  try {
    await root.plugin(createWorkerPlugin("probe", source, { timeoutMs: 500 }));
    return "loaded";
  } catch (err) {
    return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  } finally {
    await root.fiber.dispose();
  }
}

function probeFirstParty(source: string): string {
  try {
    loadInCompartment("probe", source);
    return "loaded";
  } catch (err) {
    return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }
}

const results: Record<string, string | boolean> = {
  unfrozenRealm: Object.isFrozen(Object.prototype) === false,
  fetch: await probeWorker(`(require) => { fetch("https://example.com"); return { apply() {} }; }`),
  indexedDB: await probeWorker(`(require) => { indexedDB.open("keys"); return { apply() {} }; }`),
  globalThisFetch: await probeWorker(`(require) => { globalThis.fetch("https://example.com"); return { apply() {} }; }`),
  importing: probeFirstParty(`(require) => { require("node:fs"); return { apply() {} }; }`),
  clock: probeFirstParty(`(require) => { if (Number.isNaN(Date.now())) throw new Error("no clock"); return { apply() {} }; }`),
};

const root = new Context();
await root.plugin(Parrot);
const app = loadInCompartment(
  "minutes",
  `(require) => ({
    inject: ["parrot"],
    apply(ctx) {
      let effectThis = "unset";
      ctx.effect(function() { effectThis = String(this); });
      let internalBlocked = "no";
      try { ctx.on("internal/service", () => {}); } catch (e) { internalBlocked = e.name; }
      const proto = String(Reflect.getPrototypeOf(ctx.parrot));
      const desc = String(Reflect.getOwnPropertyDescriptor(ctx.parrot, "ctx"));
      ctx.parrot.say("hi from a compartment | " + [effectThis, internalBlocked, proto, desc].join(","));
    },
  })`,
);
await root.plugin(app);
results.app = (root.get("parrot") as Parrot | undefined)?.heard.join("; ") ?? "no parrot";
await root.fiber.dispose();

console.log(JSON.stringify(results));

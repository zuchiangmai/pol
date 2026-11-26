// Run by compartment.test.ts in its own process: lockdown() freezes the
// intrinsics of the whole process, which must not happen inside the test
// runner. Prints one JSON line: what each probe did.

import "ses";
import { Context, Service } from "cordis";
import { type AppFacing, appSurface, loadInCompartment } from "../../src/sandbox/index.ts";

lockdown();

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

/** Loads one bundle; the outcome is "loaded" or the error message. */
function probe(source: string): string {
  try {
    loadInCompartment("probe", source);
    return "loaded";
  } catch (err) {
    return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }
}

const results: Record<string, string> = {
  fetch: probe(`(require) => { fetch("https://example.com"); return { apply() {} }; }`),
  indexedDB: probe(`(require) => { indexedDB.open("keys"); return { apply() {} }; }`),
  globalThisFetch: probe(`(require) => { globalThis.fetch("https://example.com"); return { apply() {} }; }`),
  prototype: probe(`(require) => { Array.prototype.push = () => 0; return { apply() {} }; }`),
  importing: probe(`(require) => { require("node:fs"); return { apply() {} }; }`),
  clock: probe(`(require) => { if (Number.isNaN(Date.now())) throw new Error("no clock"); return { apply() {} }; }`),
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

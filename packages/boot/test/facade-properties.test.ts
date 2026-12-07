import { Context, Service } from "cordis";
import fc from "fast-check";
import { afterEach, beforeEach, expect, test } from "vitest";
import { APP_EVENTS, type AppFacing, appSurface, facade, SandboxError } from "../src/sandbox/index.ts";

const SURFACE = ["say", "count"] as const;

class Probe extends Service implements AppFacing {
  readonly [appSurface] = [...SURFACE];
  readonly count = 3;
  secret = "kept";
  constructor(ctx: Context) {
    super(ctx, "probe");
  }
  say(text: string): string {
    return `probe: ${text}`;
  }
  reset(): void {
    this.secret = "";
  }
  leak(): Context {
    return this.ctx;
  }
}

declare module "cordis" {
  interface Context {
    probe: Probe;
  }
}

let root: Context;
let view: Context;

beforeEach(async () => {
  root = new Context();
  await root.use(Probe);
  await root.plugin({
    name: "minutes",
    inject: ["probe"],
    apply(real: Context) {
      view = facade(real);
    },
  });
});

afterEach(async () => {
  await root.fiber.dispose();
});

const nameArb = fc.oneof(
  fc.constantFrom(
    ...SURFACE,
    "reset",
    "leak",
    "ctx",
    "secret",
    "constructor",
    "__proto__",
    "prototype",
    "toString",
    "probe",
    "on",
    "fiber",
  ),
  fc.string({ maxLength: 12 }),
);

const eventArb = fc.oneof(
  fc.constantFrom(...APP_EVENTS, "store/batch", "data/changed", "registration/recovery-key", "internal/plugin", "internal/get", "ready"),
  fc.stringMatching(/^[a-z]{1,8}\/[a-z-]{1,10}$/),
  fc.string({ maxLength: 16 }),
);

type Look = "get" | "has" | "set" | "define" | "delete" | "descriptor" | "prototype" | "keys";
const probeArb = fc.constantFrom<Look>("get", "has", "set", "define", "delete", "descriptor", "prototype", "keys");

function refused(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch (err) {
    expect(err).toBeInstanceOf(SandboxError);
    return true;
  }
}

test("an app's view of a service shows its app surface and nothing else, whichever way it is looked at: no other member, no key, no prototype, and no write, define or delete (fix 9442df522)", () => {
  fc.assert(
    fc.property(nameArb, probeArb, (name, probe) => {
      const held = view.probe as unknown as Record<string, unknown>;
      const offered = (SURFACE as readonly string[]).includes(name);
      switch (probe) {
        case "get":
          expect(refused(() => held[name])).toBe(!offered);
          break;
        case "has":
          expect(name in held).toBe(offered);
          break;
        case "set":
          expect(refused(() => Reflect.set(held, name, 1))).toBe(true);
          break;
        case "define":
          expect(refused(() => Reflect.defineProperty(held, name, { value: 1 }))).toBe(true);
          break;
        case "delete":
          expect(refused(() => Reflect.deleteProperty(held, name))).toBe(true);
          break;
        case "descriptor":
          expect(Reflect.getOwnPropertyDescriptor(held, name)).toBeUndefined();
          break;
        case "prototype":
          expect(Reflect.getPrototypeOf(held)).toBeNull();
          break;
        case "keys":
          expect(Reflect.ownKeys(held)).toEqual([]);
          break;
      }
      expect(root.probe.secret).toBe("kept");
      expect(root.probe.count).toBe(3);
    }),
    { numRuns: 200 },
  );
});

test("an app listens, with on or once, to exactly the events the app contract names; every other event of the device is refused (fix 1af0aa5e1)", () => {
  fc.assert(
    fc.property(eventArb, fc.constantFrom("on", "once"), (event, verb) => {
      const listen = view[verb as "on"] as unknown as (name: string, listener: () => void) => () => boolean;
      let off: (() => boolean) | undefined;
      const stopped = refused(() => {
        off = listen(event, () => {});
      });
      expect(stopped).toBe(!APP_EVENTS.has(event));
      off?.();
    }),
    { numRuns: 200 },
  );
});

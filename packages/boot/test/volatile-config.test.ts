import { type Context, createVolatile, deepEqual, type Fiber, isVolatile, type Volatile, volatileEntries } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ConfigIssue, type Field, field, fields } from "../src/config.ts";
import { type App, boot, type ModuleTable, type Patch, type Profile, REQUIRED } from "../src/index.ts";

interface DemoCfg {
  title: Volatile<string>;
  optional: Volatile<string | undefined>;
  group: Volatile<{ list: string[] }>;
  nested: {
    count: Volatile<number>;
    mode: string;
  };
  fixed: string;
}

const DemoConfig = fields<DemoCfg>({
  title: field.volatile(field.string("hello")),
  optional: field.volatile(field.optional(field.string())),
  group: field.volatile(
    fields({
      list: field.strings(["a"]),
    }),
  ),
  nested: fields({
    count: field.volatile(field.integer(0, 100, 1)),
    mode: field.string("fast"),
  }),
  fixed: field.string("stable"),
});

const bootedApps: App[] = [];
const roots: Context[] = [];

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected defined value");
  return value;
}

async function bootTestApp(extraModules: ModuleTable, extraPatches: readonly Patch[]): Promise<App> {
  const profile: Profile = {
    name: "volatile-test",
    kind: "device",
    layers: [
      {
        source: "base",
        patches: [...REQUIRED.device.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })), ...extraPatches],
      },
    ],
  };
  const modules: ModuleTable = {
    ...Object.fromEntries(REQUIRED.device.map((id) => [`mod-${id}`, async () => ({ name: id, apply() {} })])),
    ...extraModules,
  };
  const app = await boot(profile, [], { modules });
  bootedApps.push(app);
  return app;
}

afterEach(async () => {
  while (bootedApps.length > 0) {
    const app = bootedApps.pop();
    await app?.dispose();
  }
  while (roots.length > 0) {
    const ctx = roots.pop();
    await ctx?.fiber.dispose();
  }
});

describe("Volatile configuration (DSH P8 on @cordisjs/spec + @pol/boot/config)", () => {
  test.each(["schemastery", "other"])("respects the schema vendor when PolLoader updates %s metadata", async (vendor) => {
    type Config = { title: Volatile<string>; fixed: string };
    const mounted: Config[] = [];
    const notify = vi.fn();
    const Config = {
      type: "object",
      dict: { title: { type: "string", meta: { volatile: true } }, fixed: { type: "string" } },
      "~standard": {
        version: 1 as const,
        vendor,
        validate(input: unknown) {
          if (
            !input ||
            typeof input !== "object" ||
            !("title" in input) ||
            !("fixed" in input) ||
            typeof input.title !== "string" ||
            typeof input.fixed !== "string"
          ) {
            return { issues: [{ message: "expected title and fixed" }] };
          }
          return { value: { title: createVolatile(input.title), fixed: input.fixed } };
        },
      },
    };
    const app = await bootTestApp(
      {
        "mod-live": async () => ({
          name: "live",
          Config,
          apply(owner: Context, config: Config) {
            mounted.push(config);
            owner.on("loader/volatile-update", notify);
          },
        }),
      },
      [{ op: "insert", row: { id: "live", name: "mod-live", config: { title: "before", fixed: "one" } } }],
    );
    const first = must(mounted[0]);
    const ref = first.title;
    await app.loader.update("live", { config: { title: "after", fixed: "one" } });
    await app.loader.resolve("live").settle();
    const recognized = vendor === "schemastery";
    expect(mounted).toHaveLength(recognized ? 1 : 2);
    expect(notify).toHaveBeenCalledTimes(recognized ? 1 : 0);
    expect(ref.get()).toBe(recognized ? "after" : "before");
    if (recognized) {
      expect(app.loader.resolve("live").innerFiber?.effectiveConfig).toBe(first);
      expect(first.title).toBe(ref);
      expect(notify).toHaveBeenCalledWith([["title"]]);
    }
    await app.loader.update("live", { config: { title: "new", fixed: "two" } });
    await app.loader.resolve("live").settle();
    expect(mounted).toHaveLength(recognized ? 2 : 3);
    expect(must(mounted.at(-1)).fixed).toBe("two");
    expect(must(mounted.at(-1)).title).not.toBe(ref);
    expect(ref.get()).toBe(recognized ? "after" : "before");
  });

  test("1. volatile-only change updates references in place without remounting, bypasses internal/update, and emits loader/volatile-update (including root volatile & nested Group)", async () => {
    const seenConfigs: DemoCfg[] = [];
    const observed: Array<{ paths: string[][]; title: string; count: number }> = [];
    const internalUpdateSpy = vi.fn();
    const cleanupSpy = vi.fn();

    const app = await bootTestApp(
      {
        "mod-demo": async () => ({
          name: "demo",
          Config: DemoConfig,
          apply(owner: Context, cfg: DemoCfg) {
            seenConfigs.push(cfg);
            owner.effect(() => cleanupSpy, "demo-cleanup");
            owner.on("internal/update", internalUpdateSpy);
            owner.on("loader/volatile-update", (paths) => {
              observed.push({
                paths,
                title: cfg.title.get(),
                count: cfg.nested.count.get(),
              });
            });
          },
        }),
        "mod-root-vol": async () => ({
          name: "root-vol",
          Config: field.volatile(fields({ label: field.string("v1") })),
          apply(owner: Context) {
            owner.on("loader/volatile-update", (paths) => {
              observed.push({ paths, title: "root", count: paths.length });
            });
          },
        }),
      },
      [
        { op: "insert", row: { id: "demo", name: "mod-demo", config: {} } },
        {
          op: "insert",
          row: {
            id: "sub",
            name: "group",
            group: true,
            config: [{ id: "root-vol", name: "mod-root-vol", config: { label: "v1" } }],
          },
        },
      ],
    );

    const demoFiber = app.loader.resolve("demo").innerFiber as Fiber;
    const initial = must(seenConfigs[0]);
    const titleRef = initial.title;
    expect(titleRef.get()).toBe("hello");
    expect(initial.optional.get()).toBeUndefined();
    expect(initial.nested.count.get()).toBe(1);

    await app.loader.update("demo", { config: { title: "hello" } });
    expect(observed).toEqual([]);
    expect(seenConfigs).toHaveLength(1);

    await app.loader.update("demo", {
      config: { title: "updated", nested: { count: 42 } },
    });
    expect(seenConfigs).toHaveLength(1);
    expect(cleanupSpy).not.toHaveBeenCalled();
    expect(internalUpdateSpy).not.toHaveBeenCalled();
    expect(demoFiber.effectiveConfig).toBe(initial);
    expect(initial.title).toBe(titleRef);
    expect(titleRef.get()).toBe("updated");
    expect(initial.nested.count.get()).toBe(42);
    expect(observed).toEqual([{ paths: [["title"], ["nested", "count"]], title: "updated", count: 42 }]);

    await app.loader.update("demo", {
      config: { title: "updated", nested: { count: 42 }, optional: "present" },
    });
    expect(initial.optional.get()).toBe("present");
    await app.loader.update("demo", {
      config: { title: "updated", nested: { count: 42 } },
    });
    expect(initial.optional.get()).toBeUndefined();
    expect(seenConfigs).toHaveLength(1);

    const subFiber = app.loader.resolve("sub").innerFiber as Fiber;
    const subUid = subFiber.uid;
    const rootVolFiber = app.loader.resolve("root-vol").innerFiber as Fiber;
    const rootVolRef = rootVolFiber.effectiveConfig as Volatile<{ label: string }>;
    expect(rootVolRef.get()).toEqual({ label: "v1" });

    await app.loader.update("sub", {
      config: [{ id: "root-vol", name: "mod-root-vol", config: { label: "v2" } }],
    });
    await app.loader.await();
    expect(app.loader.resolve("sub").innerFiber?.uid).toBe(subUid);
    expect(rootVolFiber.effectiveConfig).toBe(rootVolRef);
    expect(rootVolRef.get()).toEqual({ label: "v2" });
    expect(observed.at(-1)).toEqual({ paths: [[]], title: "root", count: 1 });
  });

  test("2. ordinary field change triggers remount (or internal/update), disposes old effects, and replaces volatile references without mutating prior references", async () => {
    const seenConfigs: DemoCfg[] = [];
    const disposed = vi.fn();
    const volatileNotify = vi.fn();

    const app = await bootTestApp(
      {
        "mod-demo": async () => ({
          name: "demo",
          Config: DemoConfig,
          apply(owner: Context, cfg: DemoCfg) {
            seenConfigs.push(cfg);
            owner.effect(() => disposed, "demo-disposer");
            owner.on("loader/volatile-update", volatileNotify);
          },
        }),
      },
      [{ op: "insert", row: { id: "demo", name: "mod-demo", config: {} } }],
    );

    const firstCfg = must(seenConfigs[0]);
    expect(firstCfg.title.get()).toBe("hello");
    expect(firstCfg.fixed).toBe("stable");

    await app.loader.update("demo", {
      config: { title: "after-remount", fixed: "changed" },
    });
    await app.loader.resolve("demo").settle();

    expect(seenConfigs).toHaveLength(2);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(volatileNotify).not.toHaveBeenCalled();
    expect(firstCfg.title.get()).toBe("hello");

    const secondCfg = must(seenConfigs[1]);
    expect(secondCfg.fixed).toBe("changed");
    expect(secondCfg.title.get()).toBe("after-remount");
    expect(secondCfg.title).not.toBe(firstCfg.title);

    await app.loader.update("demo", {
      config: { title: "nested-remount", fixed: "changed", nested: { count: 5, mode: "slow" } },
    });
    await app.loader.resolve("demo").settle();
    expect(seenConfigs).toHaveLength(3);
    expect(secondCfg.title.get()).toBe("after-remount");
    expect(must(seenConfigs[2]).nested.mode).toBe("slow");
    expect(must(seenConfigs[2]).title.get()).toBe("nested-remount");
  });

  test("3. invalid candidate during volatile update logs warning and leaves running references and effectiveConfig untouched", async () => {
    const seenConfigs: DemoCfg[] = [];
    const volatileNotify = vi.fn();
    const disposed = vi.fn();

    const app = await bootTestApp(
      {
        "mod-demo": async () => ({
          name: "demo",
          Config: DemoConfig,
          apply(owner: Context, cfg: DemoCfg) {
            seenConfigs.push(cfg);
            owner.effect(() => disposed);
            owner.on("loader/volatile-update", volatileNotify);
          },
        }),
      },
      [{ op: "insert", row: { id: "demo", name: "mod-demo", config: { title: "clean" } } }],
    );

    const fiber = app.loader.resolve("demo").innerFiber as Fiber;
    const running = must(seenConfigs[0]);
    expect(running.title.get()).toBe("clean");
    expect(running.nested.count.get()).toBe(1);

    await app.loader.update("demo", {
      config: { title: "poisoned", nested: { count: -5 } },
    });

    expect(seenConfigs).toHaveLength(1);
    expect(disposed).not.toHaveBeenCalled();
    expect(volatileNotify).not.toHaveBeenCalled();
    expect(fiber.effectiveConfig).toBe(running);
    expect(running.title.get()).toBe("clean");
    expect(running.nested.count.get()).toBe(1);

    const warnings = app.ctx.logger.buffer.filter((m) => m.type === "warn");
    expect(warnings.length).toBeGreaterThan(0);
  });

  test("4. multiple instances isolate volatile references and events, snapshots are deeply frozen, and dependency reload creates fresh references", async () => {
    const rawInput = { group: { list: ["x"] } };
    const validated = DemoConfig(rawInput);
    rawInput.group.list.push("mutated-outside");
    expect(validated.group.get()).toEqual({ list: ["x"] });
    expect(Object.isFrozen(validated.group.get())).toBe(true);
    expect(Object.isFrozen(validated.group.get().list)).toBe(true);
    expect(Object.keys(validated.group)).toEqual(["get"]);
    expect(() => {
      (validated.group.get().list as string[]).push("boom");
    }).toThrow();

    const configsByInstance = new Map<string, DemoCfg>();
    const eventsByInstance = new Map<string, string[][][]>();

    const app = await bootTestApp(
      {
        "mod-demo": async () => ({
          name: "demo",
          Config: DemoConfig,
          apply(owner: Context, cfg: DemoCfg) {
            const tag = cfg.fixed;
            configsByInstance.set(tag, cfg);
            eventsByInstance.set(tag, []);
            owner.on("loader/volatile-update", (paths) => {
              eventsByInstance.get(tag)?.push(paths);
              if (tag === "inst-a" && cfg.title.get() === "throw-listener") {
                throw new Error("listener failure must be isolated");
              }
            });
          },
        }),
        "mod-dep-consumer": async () => ({
          name: "dep-consumer",
          inject: ["hotDep"],
          Config: DemoConfig,
          apply(_owner: Context, cfg: DemoCfg) {
            configsByInstance.set(`dep-${configsByInstance.size}`, cfg);
          },
        }),
      },
      [
        { op: "insert", row: { id: "a", name: "mod-demo", config: { fixed: "inst-a" } } },
        { op: "insert", row: { id: "b", name: "mod-demo", config: { fixed: "inst-b" } } },
        { op: "insert", row: { id: "dep-c", name: "mod-dep-consumer", config: { fixed: "dep" } } },
      ],
    );

    const cfgA = must(configsByInstance.get("inst-a"));
    const cfgB = must(configsByInstance.get("inst-b"));
    expect(cfgA.title).not.toBe(cfgB.title);
    expect(cfgA.title.get()).toBe("hello");
    expect(cfgB.title.get()).toBe("hello");

    await app.loader.update("a", {
      config: { fixed: "inst-a", title: "only-a", nested: { count: 9 } },
    });
    expect(cfgA.title.get()).toBe("only-a");
    expect(cfgA.nested.count.get()).toBe(9);
    expect(cfgB.title.get()).toBe("hello");
    expect(cfgB.nested.count.get()).toBe(1);
    expect(eventsByInstance.get("inst-a")).toEqual([[["title"], ["nested", "count"]]]);
    expect(eventsByInstance.get("inst-b")).toEqual([]);

    await expect(
      app.loader.update("a", {
        config: { fixed: "inst-a", title: "throw-listener", nested: { count: 9 } },
      }),
    ).resolves.toBeUndefined();
    expect(cfgA.title.get()).toBe("throw-listener");

    await app.loader.update("dep-c", { config: { fixed: "dep", title: "while-pending" } });
    const provider = app.ctx.use((owner) => {
      owner.provide("hotDep", {});
    });
    await provider;
    await app.loader.resolve("dep-c").settle();
    const firstDepCfg = must(configsByInstance.get("dep-2"));
    expect(firstDepCfg.title.get()).toBe("while-pending");

    await app.loader.update("dep-c", { config: { fixed: "dep", title: "live-before-drop" } });
    expect(firstDepCfg.title.get()).toBe("live-before-drop");
    await provider.dispose();
    const provider2 = app.ctx.use((owner) => {
      owner.provide("hotDep", {});
    });
    await provider2;
    await app.loader.resolve("dep-c").settle();
    const secondDepCfg = must(configsByInstance.get("dep-3"));
    expect(secondDepCfg.title.get()).toBe("live-before-drop");
    expect(secondDepCfg.title).not.toBe(firstDepCfg.title);
  });

  test("5. misplaced or duplicate volatile markers and unsupported runtime values are rejected with clear issues", () => {
    expect(() => field.volatile(field.volatile(field.string("x")))).toThrow(ConfigIssue);
    expect(() => field.volatile(field.volatile(field.string("x")))).toThrow(/already volatile/);

    expect(() =>
      field.volatile(
        fields({
          inner: field.volatile(field.string("x")),
        }),
      ),
    ).toThrow(/nested volatile/);

    expect(() => field.optional(field.volatile(field.string("x")))).toThrow(/field\.optional/);
    expect(() =>
      field.optional(
        fields({
          inner: field.volatile(field.string("x")),
        }),
      ),
    ).toThrow(/field\.optional/);

    expect(() => field.list(field.volatile(field.string("x")))).toThrow(/fixed object paths/);
    expect(() =>
      field.list(
        fields({
          inner: field.volatile(field.string("x")),
        }),
      ),
    ).toThrow(/fixed object paths/);

    const sneakyField: Field<unknown> = () => ({ hidden: createVolatile("nope") });
    const sneakySchema = fields({ box: sneakyField });
    const sneakyRes = sneakySchema["~standard"].validate({});
    expect("issues" in sneakyRes && sneakyRes.issues?.[0]?.path).toEqual(["box"]);

    const anyPass: Field<unknown> = (v) => v;
    const rawVolatileSchema = fields({
      nested: fields({
        payload: field.volatile(anyPass),
      }),
    });

    const dateRes = rawVolatileSchema["~standard"].validate({ nested: { payload: new Date(0) } });
    expect("issues" in dateRes && dateRes.issues?.[0]?.message).toMatch(/plain objects/);
    expect("issues" in dateRes && dateRes.issues?.[0]?.path).toEqual(["nested", "payload"]);

    const fnRes = rawVolatileSchema["~standard"].validate({ nested: { payload: () => {} } });
    expect("issues" in fnRes && fnRes.issues?.[0]?.message).toMatch(/functions/);
    expect("issues" in fnRes && fnRes.issues?.[0]?.path).toEqual(["nested", "payload"]);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const cycleRes = rawVolatileSchema["~standard"].validate({ nested: { payload: cyclic } });
    expect("issues" in cycleRes && cycleRes.issues?.[0]?.message).toMatch(/cycles/);
    expect("issues" in cycleRes && cycleRes.issues?.[0]?.path).toEqual(["nested", "payload"]);
  });

  test("volatile comparison & enumeration: reference equality, undefined vs null in arrays, URLs, sparse arrays, and cycle safety", async () => {
    const first = DemoConfig({ title: "a" });
    const second = DemoConfig({ title: "b" });
    expect(isVolatile(first.title)).toBe(true);
    expect(deepEqual(first, second, true)).toBe(true);
    expect(deepEqual(first, DemoConfig({ fixed: "other" }), true)).toBe(false);
    expect(deepEqual(first.title, "a", true)).toBe(false);
    expect(deepEqual("a", first.title, true)).toBe(false);
    expect(deepEqual([undefined], [null], true)).toBe(false);
    expect(deepEqual([undefined], [null], false)).toBe(true);
    expect(deepEqual(Array(1), [undefined], true)).toBe(true);
    expect(deepEqual([undefined], Array(1), true)).toBe(true);
    expect(deepEqual(Array(1), [null], true)).toBe(false);
    expect(deepEqual(new URL("https://EXAMPLE.com:443/"), new URL("https://example.com"), true)).toBe(true);
    expect(deepEqual(new URL("https://a.example"), new URL("https://b.example"), true)).toBe(false);
    expect(deepEqual(new URL("https://example.com"), {}, true)).toBe(false);

    const c1: Record<string, unknown> = {};
    c1.self = c1;
    const c2: Record<string, unknown> = {};
    c2.self = c2;
    expect(deepEqual(c1, c2, true)).toBe(false);

    const ref = createVolatile({ k: "v" });
    const shared = Object.assign(Object.create(null) as Record<string, unknown>, { live: ref });
    const container: Record<string, unknown> = { list: [shared, shared], url: new URL("https://example.com") };
    container.self = container;
    expect(volatileEntries(container)).toEqual([
      { path: ["list", "0", "live"], ref },
      { path: ["list", "1", "live"], ref },
    ]);

    const anyListSchema = fields({
      values: field.volatile(field.list((v: unknown) => v, [])),
    });
    const events = vi.fn();
    const app = await bootTestApp(
      {
        "mod-null-undef": async () => ({
          name: "null-undef",
          Config: anyListSchema,
          apply(owner: Context) {
            owner.on("loader/volatile-update", events);
          },
        }),
      },
      [],
    );
    await app.loader.create({ id: "nu", name: "mod-null-undef", config: { values: [undefined] } });
    await app.loader.await();
    const nuFiber = app.loader.resolve("nu").innerFiber as Fiber;
    await app.loader.update("nu", { config: { values: [null] } });
    expect((nuFiber.effectiveConfig as { values: Volatile<unknown[]> }).values.get()).toEqual([null]);
    expect(events).toHaveBeenCalledTimes(1);
    expect(events).toHaveBeenCalledWith([["values"]]);
  });
});

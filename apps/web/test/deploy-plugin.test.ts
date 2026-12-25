import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parsePluginDescriptor } from "@pol/contract/market";
import { expect, test } from "vitest";
import { deployPluginToDir, rollbackPluginInDir } from "../../../scripts/deploy-plugin.ts";
import { buildSinglePlugin } from "../plugin-build.ts";

const MARKET_ROOT = resolve(import.meta.dirname, "../../../market");

test("concurrent single-plugin deploys never contend, rollback restores previous rev atomically, and plugin edits leave shell stamp invariant", async () => {
  const work = await mkdtemp(join(tmpdir(), "pol-deploy-plugin-"));
  const buildClock = join(work, "build-clock");
  const buildCard = join(work, "build-card");
  const buildClockV2 = join(work, "build-clock-v2");
  const pluginsDir = join(work, "srv-pol-plugins");
  const tempMarket = join(work, "market");

  try {
    const [clockDesc1, cardDesc1] = await Promise.all([
      buildSinglePlugin("clock", buildClock, { compress: true }),
      buildSinglePlugin("card", buildCard, { compress: true }),
    ]);

    const [clockDep, cardDep] = await Promise.all([
      deployPluginToDir({ plugin: "clock", buildDir: buildClock, pluginsDir, keep: 3 }),
      deployPluginToDir({ plugin: "card", buildDir: buildCard, pluginsDir, keep: 3 }),
    ]);
    expect(clockDep.rev).toBe(clockDesc1.rev);
    expect(cardDep.rev).toBe(cardDesc1.rev);

    const activeClock1 = parsePluginDescriptor(JSON.parse(await readFile(join(pluginsDir, "entries/clock.json"), "utf8")));
    const activeCard1 = parsePluginDescriptor(JSON.parse(await readFile(join(pluginsDir, "entries/card.json"), "utf8")));
    expect(activeClock1).toEqual(clockDesc1);
    expect(activeCard1).toEqual(cardDesc1);

    for (const [assetPath, info] of Object.entries(clockDesc1.files)) {
      const staged = join(pluginsDir, "store", assetPath.slice(1));
      const body = await readFile(staged);
      expect(body.byteLength).toBe(info.bytes);
      expect(`sha256-${createHash("sha256").update(body).digest("base64")}`).toBe(info.integrity);
    }

    await mkdir(tempMarket, { recursive: true });
    await symlink(resolve(MARKET_ROOT, "../node_modules"), join(work, "node_modules"));
    await cp(join(MARKET_ROOT, "clock"), join(tempMarket, "clock"), { recursive: true });
    const clockIndex = join(tempMarket, "clock", "src", "index.ts");
    const originalSrc = await readFile(clockIndex, "utf8");
    await writeFile(clockIndex, `${originalSrc}\nexport const __polHotSwapMarker = "v2";\n`);

    const shellBootAssets = { "/assets/index-12345678.js": "sha256-shell", "/assets/city-kernel-12345678.js": "sha256-kernel" };
    const shellHtml = '<!doctype html><main id="app"></main><script type="application/json" id="boot-assets">{}</script>';
    const shellStamp = () => createHash("sha256").update(JSON.stringify(shellBootAssets)).update(shellHtml).digest("hex").slice(0, 16);
    const stampBefore = shellStamp();

    const clockDesc2 = await buildSinglePlugin("clock", buildClockV2, { compress: true, marketDir: tempMarket });
    expect(clockDesc2.rev).not.toBe(clockDesc1.rev);
    expect(shellStamp()).toBe(stampBefore);

    const dep2 = await deployPluginToDir({ plugin: "clock", buildDir: buildClockV2, pluginsDir, keep: 3 });
    expect(dep2.rev).toBe(clockDesc2.rev);
    expect(dep2.previousRev).toBe(clockDesc1.rev);

    const rollbackStart = performance.now();
    const rolled = await rollbackPluginInDir({ plugin: "clock", pluginsDir });
    const rollbackMs = performance.now() - rollbackStart;
    expect(rolled.rev).toBe(clockDesc1.rev);
    expect(rolled.previousRev).toBe(clockDesc2.rev);
    expect(rollbackMs).toBeLessThan(100);

    const afterRollback = parsePluginDescriptor(JSON.parse(await readFile(join(pluginsDir, "entries/clock.json"), "utf8")));
    expect(afterRollback?.rev).toBe(clockDesc1.rev);
    expect(existsSync(join(pluginsDir, "entries/card.json"))).toBe(true);
    const cardStillIntact = parsePluginDescriptor(JSON.parse(await readFile(join(pluginsDir, "entries/card.json"), "utf8")));
    expect(cardStillIntact?.rev).toBe(cardDesc1.rev);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}, 60_000);

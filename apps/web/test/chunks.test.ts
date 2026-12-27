import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, posix } from "node:path";
import { gzipSync } from "node:zlib";
import { pageModules } from "@pol/bundle-page/modules";
import { parseSync } from "vite";
import { afterAll, beforeAll, expect, test } from "vitest";
import web from "../package.json" with { type: "json" };
import { buildWeb, WEB, type WebBuild } from "./web-build.ts";

const out = mkdtempSync(join(tmpdir(), "pol-web-chunks-"));
let chunks: WebBuild["chunks"] = [];
let buildWarnings: WebBuild["warnings"] = [];

beforeAll(async () => {
  ({ chunks, warnings: buildWarnings } = await buildWeb(out));
}, 180_000);

afterAll(() => rmSync(out, { recursive: true, force: true }));

function awaitsAtTop(fileName: string, code: string): boolean {
  const scopes = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ClassBody"]);
  const visit = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(visit);
    if (node === null || typeof node !== "object") return false;
    const type = "type" in node ? node.type : undefined;
    if (typeof type === "string" && scopes.has(type)) return false;
    if (type === "AwaitExpression" || (type === "ForOfStatement" && "await" in node && node.await === true)) return true;
    return Object.values(node).some(visit);
  };
  return visit(parseSync(fileName, code).program.body);
}

function before(fileName: string): Set<string> {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const seen = new Set<string>();
  const next = [fileName];
  for (let name = next.pop(); name !== undefined; name = next.pop()) {
    for (const imported of byName.get(name)?.imports ?? []) {
      if (!seen.has(imported)) {
        seen.add(imported);
        next.push(imported);
      }
    }
  }
  return seen;
}

test("no chunk in the build waits at its top level", () => {
  const waiting = chunks.filter((chunk) => awaitsAtTop(chunk.fileName, chunk.code)).map((chunk) => chunk.fileName);
  expect(waiting).toEqual([]);
}, 30_000);

function bootFiles(): Set<string> {
  const sw = readFileSync(join(out, "sw.js"), "utf8");
  const match = /^self\.__POL_BOOT_ASSETS__ = (.+);$/m.exec(sw);
  return new Set(Object.keys(JSON.parse(match?.[1] ?? "{}")));
}

function startFiles(): Set<string> {
  const page = readFileSync(join(out, "index.html"), "utf8");
  const named = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1] ?? "");
  expect(named.length).toBeGreaterThan(0);
  return new Set([...named, ...named.flatMap((path) => [...before(path.slice(1))].map((name) => `/${name}`))]);
}

const listed = (): string[] => JSON.parse(readFileSync(join(out, "precache.json"), "utf8")) as string[];

test("every file the page loads at its start is kept when the service worker is installed", () => {
  const boot = bootFiles();
  const kept = new Set(listed());
  const notKept = [...startFiles()].filter((path) => !kept.has(path) || !boot.has(path));
  expect(notKept).toEqual([]);
});

test("the install keeps the start and the record store, not the heavy parts of apps", () => {
  const boot = bootFiles();
  const eager = listed().filter((path) => boot.has(path));
  const recordWorker = eager.find((path) => /^\/assets\/record-db\.worker-[\w-]+\.js$/.test(path));
  const auxWorker = eager.find((path) => /^\/assets\/opfs-aux\.worker-[\w-]+\.js$/.test(path));
  expect(recordWorker).toBeDefined();
  expect(auxWorker).toBeDefined();
  const workers = [recordWorker, auxWorker].filter((path): path is string => path !== undefined);
  const store = new Set([
    ...workers,
    ...workers.flatMap((worker) =>
      [...readFileSync(join(out, `.${worker}`), "utf8").matchAll(/["'`](\/assets\/[^"'`]+)["'`]/g)].map((m) => m[1]),
    ),
  ]);
  expect([...store].some((path) => path?.endsWith(".wasm"))).toBe(true);
  for (const path of store) expect(eager).toContain(path);
  const start = startFiles();
  const cityBoot = new Set(eager.filter((path) => /^\/assets\/city-[^/]+\.js$/.test(path)));
  expect(cityBoot.size).toBeGreaterThan(0);
  const code = eager.filter((path) => /\.(?:m?js|wasm|bin)$/.test(path));
  expect(code.filter((path) => !start.has(path) && !cityBoot.has(path) && !store.has(path))).toEqual([]);
  const html = readFileSync(join(out, "index.html"), "utf8");
  const preloadedCity = [...html.matchAll(/(?:src|href)="(\/assets\/city-[^"]+)"/g)].map((m) => m[1]);
  expect(preloadedCity).toEqual([]);
  const staticCityInBoot = [...start].filter((path) => /^\/assets\/city-(?:kernel|shell)-/.test(path));
  expect(staticCityInBoot).toEqual([]);
  const healthPage = chunks.find((chunk) => chunk.moduleIds.some((id) => id.endsWith("/market/health/src/client/page.tsx")));
  expect(healthPage).toBeDefined();
  const cityInHealthPage = [...before(healthPage?.fileName ?? "")].filter((name) => /^assets\/city-(?:kernel|shell)-/.test(name));
  expect(cityInHealthPage).toEqual([]);
  expect(eager.filter((path) => path.startsWith("/legal/"))).toEqual([]);
  const bytes = eager.reduce((sum, path) => sum + statSync(join(out, `.${path}`)).size, 0);
  expect(bytes).toBeLessThan(4_500_000);
});

test("the worker knows every file Health needs to open offline, and leaves out photo recognition", () => {
  const match = /^self\.__POL_HEALTH_ASSETS__ = (.+);$/m.exec(readFileSync(join(out, "sw.js"), "utf8"));
  const health = Object.keys(JSON.parse(match?.[1] ?? "{}"));
  const kept = new Set([...health, ...bootFiles()]);
  const holds = (end: string) => chunks.filter((c) => c.moduleIds.some((id) => id.endsWith(end))).map((c) => `/${c.fileName}`);
  for (const end of ["/market/health/src/client/page.tsx", "/market/health/src/client/wire.ts"]) {
    const files = holds(end);
    expect(files.length).toBeGreaterThan(0);
    for (const path of files) {
      expect(kept.has(path), path).toBe(true);
      for (const name of before(path.slice(1))) expect(kept.has(`/${name}`), name).toBe(true);
    }
  }
  expect(health.some((path) => /\/db\.worker-/.test(path))).toBe(true);
  expect(health.filter((path) => /\/(?:ort-|pdf-(?!worker)|loinc)|\.bcmap$/.test(path))).toEqual([]);
  expect(health.reduce((sum, path) => sum + statSync(join(out, `.${path}`)).size, 0)).toBeLessThan(6_500_000);
});

test("market code belongs to dsh, only standalone Health ships in the web bundle", () => {
  const market = chunks.flatMap((chunk) => chunk.moduleIds).filter((id) => /\/market\/(?!health)/.test(id));
  expect(market).toEqual([]);
  const { lazy, modules } = JSON.parse(readFileSync(join(out, "release-assets.json"), "utf8"));
  expect(
    modules["@pol-view/events"].filter((file: string) => /client\.(home|manage|new|edit)\./.test(file) && lazy.includes(file)),
  ).toHaveLength(4);
  expect(lazy.filter((path: string) => bootFiles().has(path))).toEqual([]);
});

test("page profile kernel and shell modules stay in eager boot chunks while market apps, heavy widgets and the home themes not picked by default and the computer's home stay deferred", () => {
  const boot = bootFiles();
  const bootPkg =
    /[\\/]packages[\\/](?:zu|boot|contract|device|pod|places|apps|views|names|near|bundle-base|bundle-device|bundle-device|ui|app-hall|app-identity|app-notes|app-workshop|garden|client[\\/](?:ui-theme|ui-layout|ui-city|ui-identity|ui-desk|ui-notes|ui-tree))[\\/]|[\\/]packages[\\/](?:app-log|app-passport|app-push|app-services|app-vault|upgrade)[\\/]src[\\/](?!client[\\/])|[\\/]packages[\\/](?:app-log|app-passport|app-push|app-services|app-vault|upgrade)[\\/]src[\\/]client[\\/](?:index\.ts|nav\.tsx)$/;
  const deskTheme =
    /[\\/]packages[\\/](?:client[\\/](?:ui-desk[\\/]src[\\/]client[\\/](?:agent|classic|now|now-feed|now-rules)\.(?:tsx?|css)|ui-widgets[\\/]|ui-identity[\\/]src[\\/]client[\\/](?:city|create|give|join|journey|key|login|receive|recover|routes|section)\.(?:tsx?|css)$)|bundle-page[\\/]src[\\/]preview-modules\.ts$)/;
  const workshop = /[\\/]packages[\\/]bundle-device[\\/]src[\\/]workshop[\\/]([^\\/]+)[\\/]([^\\/]+)[\\/]/;
  for (const chunk of chunks) {
    for (const id of chunk.moduleIds) {
      const entry = workshop.exec(id);
      if (entry) expect(chunk.fileName.startsWith(`assets/routes/workshop-${entry[1]}-${entry[2]}-`)).toBe(true);
    }
  }
  const leaked = chunks
    .filter(
      (chunk) =>
        !boot.has(`/${chunk.fileName}`) &&
        !chunk.fileName.startsWith("assets/ondemand/record-db") &&
        !chunk.fileName.startsWith("assets/ondemand/opfs-aux") &&
        chunk.moduleIds.some((id) => bootPkg.test(id) && !deskTheme.test(id) && !workshop.test(id)),
    )
    .map((chunk) => chunk.fileName);
  expect(leaked).toEqual([]);
  const widgetsChunks = chunks.filter((one) => one.moduleIds.some((id) => /[\\/]packages[\\/]client[\\/]ui-widgets[\\/]/.test(id)));
  expect(widgetsChunks.length).toBeGreaterThan(0);
  expect(widgetsChunks.every((one) => one.fileName.startsWith("assets/routes/"))).toBe(true);
  for (const home of ["agent.tsx", "classic.tsx", "now.tsx", "now-feed.ts", "now-rules.ts"]) {
    const chunk = chunks.find((one) => one.moduleIds.some((id) => deskTheme.test(id) && id.endsWith(home)));
    expect(chunk?.fileName).toMatch(/^assets\/routes\//);
  }

  const marketInBoot = chunks
    .filter(
      (chunk) =>
        boot.has(`/${chunk.fileName}`) &&
        chunk.moduleIds.some((id) =>
          /[\\/]market[\\/]|[\\/](?:@dicebear|react-day-picker)[\\/]|[\\/]packages[\\/](?:app-passport[\\/]src[\\/]client[\\/]booklet\.tsx|upgrade[\\/]src[\\/]client[\\/]guide\.tsx)/.test(
            id,
          ),
        ),
    )
    .map((chunk) => chunk.fileName);
  expect(marketInBoot).toEqual([]);

  const dshRenderer = chunks.find((chunk) =>
    chunk.moduleIds.some((id) => /[\\/](?:@deepseek-ai[\\/])?dsh-client-ui-renderer[\\/]/.test(id)),
  );
  const polRenderer = chunks.find((chunk) => chunk.moduleIds.some((id) => id.endsWith("/packages/ui/src/dsh.ts")));
  expect(dshRenderer).toBeDefined();
  expect(polRenderer).toBeDefined();
  expect(dshRenderer?.fileName).not.toBe(polRenderer?.fileName);
  expect(before(polRenderer?.fileName ?? "")).not.toContain(dshRenderer?.fileName);
  const staticallyImportingDsh = chunks
    .filter((chunk) => before(chunk.fileName).has(dshRenderer?.fileName ?? ""))
    .map((chunk) => chunk.fileName);
  expect(staticallyImportingDsh).toEqual([]);
});

test("chunks find one another through the page's import map, never by another chunk's hashed name", () => {
  const page = readFileSync(join(out, "index.html"), "utf8");
  const text = /<script type="importmap">([^<]*)<\/script>/.exec(page)?.[1];
  expect(text).toBeDefined();
  const map = (JSON.parse(text ?? "{}") as { imports: Record<string, string> }).imports;
  const at = page.indexOf('<script type="importmap">');
  expect(at).toBeLessThan(page.indexOf('<script type="module"'));
  expect(at).toBeLessThan(page.indexOf('rel="modulepreload"'));
  for (const file of Object.values(map)) expect(existsSync(join(out, `.${file}`))).toBe(true);
  const files = new Set(chunks.map((chunk) => `/${chunk.fileName}`));
  const names = new Set(chunks.map((chunk) => basename(chunk.fileName)));
  const named = chunks.flatMap((chunk) =>
    [...new Set(chunk.code.match(/[\w.-]+-[\w-]{8}\.js/g))]
      .filter((name) => names.has(name) && name !== basename(chunk.fileName))
      .map((name) => `${chunk.fileName} -> ${name}`),
  );
  expect(named).toEqual([]);
  const lost = chunks.flatMap((chunk) => {
    const specifiers = [...chunk.code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'`](\.{1,2}\/[^"'`]+\.js)["'`]/g)].map((m) => m[1] ?? "");
    return specifiers
      .map((specifier) => posix.join("/", posix.dirname(chunk.fileName), specifier))
      .filter((key) => !files.has(map[key] ?? ""))
      .map((key) => `${chunk.fileName} -> ${key}`);
  });
  expect(lost).toEqual([]);
}, 30_000);

test("the build ships no .mjs file, since hosts type .mjs unevenly and a browser refuses a module or worker served as octet-stream", () => {
  const mjs = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".mjs"));
  expect(mjs).toEqual([]);
});

test("the build externalizes the DeepFilterNet WASM model and emits a single shared PDF worker bundle", () => {
  const all = readdirSync(out, { recursive: true, encoding: "utf8" });
  const dfWasm = all.filter((name) => /df_bg.*\.wasm(?:\.gz)?$/.test(name));
  expect(dfWasm).toEqual([]);
  const pdfWorkers = all.filter((name) => /(?:^|\/)pdf(?:-parser)?\.worker-[^/]+\.js$/.test(name));
  expect(pdfWorkers.length).toBe(1);
});

test("built sw.js carries a deterministic release stamp so browser update checks detect every release", () => {
  const builtSw = readFileSync(join(out, "sw.js"), "utf8");
  expect(builtSw).toMatch(/^self\.__POL_RELEASE__ = "[0-9a-f]{16}";\n/);
});

test("build emits zero INEFFECTIVE_DYNAMIC_IMPORT warnings so lazy chunks stay cleanly separated", () => {
  const ineffective = buildWarnings
    .filter((w) => w.code === "INEFFECTIVE_DYNAMIC_IMPORT" || w.message.includes("INEFFECTIVE_DYNAMIC_IMPORT"))
    .map((w) => w.message);
  expect(ineffective).toEqual([]);
});

test("the shipped market release pins each entry to its static scripts, styles and nested assets", () => {
  const read = (path: string) => readFileSync(join(out, path), "utf8");
  const { release, modules, files, entries, external, rev, lazy } = JSON.parse(read("release-assets.json"));
  const version = JSON.parse(read("version.json"));
  expect(version.version).toBe(web.version);
  expect(release).toEqual({ version: web.version, commit: version.dirty ? "" : version.commit });
  expect(JSON.parse(read("precache.json"))).not.toContain("/release-assets.json");
  const expected = Object.keys(pageModules)
    .filter((key) => key.startsWith("@pol-market/") && !key.startsWith("@pol-market/health"))
    .map((key) => key.replace(/^@pol-market\/([^/]+)\/client$/, "@pol-view/$1"));
  expect(Object.keys(modules).sort()).toEqual(expected.sort());
  expect(read("index.html")).toContain(`"release":"${rev}"`);
  expect(external["@pol-view/events"]).toContain("react");
  expect(lazy.every((path: string) => files[path])).toBe(true);
  expect(Object.keys(entries).sort()).toEqual(expected.sort());
  expect(new Set(Object.values(entries)).size).toEqual(expected.length);
  const used = new Set<string>();
  for (const id of expected) {
    const paths: string[] = modules[id];
    expect(paths[0]).toBe(entries[id]);
    expect(paths[0]).toMatch(/^\/assets\/.+\.js$/);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) used.add(path);
  }
  const demos: string[] = modules["@pol-view/demos"];
  expect(demos[0]).not.toBe(modules["@pol-market/demos"][0]);
  expect(demos.some((path) => path.includes("/tag-input-") && path.endsWith(".js"))).toBe(true);
  expect(demos.some((path) => path.includes("/tag-input-") && path.endsWith(".css"))).toBe(true);
  expect(demos.some((path) => path.endsWith(".wasm") && path.includes("/sqlite3-"))).toBe(true);
  expect(demos.some((path) => path.endsWith(".bcmap"))).toBe(false);
  expect(new Set(Object.keys(files))).toEqual(used);
  const digests: Record<string, string> = {};
  for (const path of used) {
    const bytes = readFileSync(join(out, path));
    const integrity = `sha256-${createHash("sha256").update(bytes).digest("base64")}`;
    expect(files[path]).toEqual({ bytes: bytes.byteLength, integrity });
    digests[path] = integrity;
  }
  const sw = read("sw.js");
  const assignment = /^self\.__POL_MODULE_ASSETS__ = (.+);$/m.exec(sw)?.[1];
  expect(JSON.parse(assignment ?? "{}")).toEqual(digests);
});

test("the page and worker carry the same digests of the actual initial and city files and all recovery languages", () => {
  const html = readFileSync(join(out, "index.html"), "utf8");
  const read = (name: string) =>
    JSON.parse(new RegExp(`<script type="application/json" id="boot-${name}">([^<]+)</script>`).exec(html)?.[1] ?? "{}");
  expect(read("words")).toEqual(JSON.parse(readFileSync(join(WEB, "boot-words.json"), "utf8")));
  const manifest = read("assets");
  expect(manifest.build).toBe(JSON.parse(readFileSync(join(out, "version.json"), "utf8")).commit);
  const worker = readFileSync(join(out, "sw.js"), "utf8");
  expect(worker).toContain(`self.__POL_BOOT_ASSETS__ = ${JSON.stringify(manifest.files)}`);
  const paths = listed().filter(
    (p) =>
      /^\/assets\/[^/]+$/.test(p) &&
      /^(boot-|city-|index-|rolldown-runtime-|opfs-aux\.worker-|record-db\.worker-|sqlite3-)/.test(basename(p)),
  );
  expect(paths.some((p) => p.startsWith("/assets/city-shell-"))).toBe(true);
  expect(Object.keys(manifest.files).sort()).toEqual(paths.sort());
  for (const path of paths) {
    expect(manifest.files[path]).toBe(
      `sha256-${createHash("sha256")
        .update(readFileSync(join(out, `.${path}`)))
        .digest("base64")}`,
    );
  }
});

test("Chinese language packs emit one static l10n chunk each with zero opencc-js in browser bundles", () => {
  const l10nFiles = listed().filter((p) => p.startsWith("/assets/l10n/") && p.endsWith(".js"));
  for (const loc of ["zh-Hans", "zh-Hant", "zh-Hant-HK"]) {
    const matches = l10nFiles.filter((p) => new RegExp(`^/assets/l10n/${loc}-[\\w-]{8}\\.js$`).test(p));
    expect(matches, loc).toHaveLength(1);
    expect(statSync(join(out, `.${matches[0]}`)).size, loc).toBeGreaterThan(10_000);
  }
  const openccModules = chunks.flatMap((chunk) => chunk.moduleIds).filter((id) => /opencc/i.test(id));
  expect(openccModules).toEqual([]);
  const hansInBoot = chunks
    .filter((chunk) => bootFiles().has(`/${chunk.fileName}`))
    .flatMap((chunk) => chunk.moduleIds)
    .filter((id) => /[\\/]locale[\\/]l10n[\\/](?:hans|packs)[\\/]/.test(id));
  expect(hansInBoot).toEqual([]);
});

test("default production site build is environment-agnostic with zero hardcoded devplc or entry-baked plc directory URLs", () => {
  const html = readFileSync(join(out, "index.html"), "utf8");
  expect(html).not.toContain("devplc.zuzalu.ink");
  expect(html).not.toContain("plc.zuzalu.ink");
  expect(html).not.toContain('id="pol-config"');

  const entryChunks = chunks.filter((chunk) => chunk.isEntry);
  expect(entryChunks.length).toBeGreaterThan(0);
  for (const chunk of entryChunks) {
    expect(chunk.code, chunk.fileName).not.toContain("devplc.zuzalu.ink");
    expect(chunk.code, chunk.fileName).not.toContain("plc.zuzalu.ink");
  }

  const allFiles = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((name) => /\.(?:html|js|css|json)$/.test(name));
  const withDevPlc = allFiles.filter((name) => readFileSync(join(out, name), "utf8").includes("devplc.zuzalu.ink"));
  expect(withDevPlc).toEqual([]);
});

test("the upload page starts independently, keeps signed-in boot inert and fits its first-visit budget", () => {
  const html = readFileSync(join(out, "event-upload.html"), "utf8");
  const fallback = /<template id="city-entry">([\s\S]*?)<\/template>/.exec(html)?.[0] ?? "";
  expect(fallback).toContain('src="/assets/index-');
  const initial = html.replace(fallback, "");
  expect(initial).not.toContain('rel="modulepreload"');
  const links = [...initial.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1] ?? "");
  expect(links).toHaveLength(2);
  let bytes = gzipSync(html).length;
  for (const path of links) {
    expect(path).toMatch(/^\/assets\/routes\/upload-[\w-]+\.(?:css|js)$/);
    expect(bootFiles()).not.toContain(path);
    expect(listed()).toContain(path);
    bytes += statSync(join(out, `${path}.gz`)).size;
    if (path.endsWith(".js")) {
      const js = readFileSync(join(out, path), "utf8");
      expect(js).toContain("eventinbox");
      expect(js).toContain("选择文件");
      expect(js).not.toContain("record-db.worker");
      expect(js).not.toContain(".well-known/zu-recs");
    }
  }
  expect(bytes).toBeLessThan(500 * 1024);
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compose } from "@pol/boot";
import { CITY_CARD_TYPE } from "@pol/contract/city";
import { appId, DEFAULT_TYPE } from "@pol/contract/market";
import { profiles } from "@pol/profiles";
import {
  bodyCid,
  cityState,
  createGenesis,
  decode,
  encode,
  type GovernanceRecord,
  hasRole,
  isValueMap,
  orderChain,
  parseRoleBody,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CITY_AND_WORKSHOP_ROUTES,
  isRootHealthy,
  navigateWindowRoute,
  readUiHealth,
  SHELL_ROUTES,
  type UiHealthElement,
  type UiHealthImage,
  type UiHealthState,
} from "./bombadil-ui-health.ts";
import { buildBombadilArgs, buildDevPatchLayer, buildFuzzCitySeed, MOBILE_VIEWPORT, parseFuzzUiArgs, seedFuzzCity } from "./fuzz-ui.ts";

interface MockImg {
  readonly srcAttr: string | null;
  readonly complete: boolean;
  readonly naturalWidth: number;
  readonly display?: string;
  readonly hidden?: boolean;
  readonly parentDisplay?: string;
  readonly parentHidden?: boolean;
}

interface MockDomConfig {
  readonly pathname?: string;
  readonly readyAttr?: string | null;
  readonly bootAttr?: string | null;
  readonly hasApp?: boolean;
  readonly appChildren?: number;
  readonly landingClasses?: readonly string[] | null;
  readonly fatalOverlay?: boolean;
  readonly bodyText?: string;
  readonly innerWidth?: number;
  readonly scrollWidth?: number;
  readonly images?: readonly MockImg[];
}

interface MockElementNode extends UiHealthElement<MockElementNode> {
  readonly display: string;
  readonly hiddenAttr: boolean;
  readonly parentElement: MockElementNode | null;
  hasAttribute(name: string): boolean;
}

interface MockImgNode extends MockElementNode, UiHealthImage<MockElementNode> {}

function makeMockState(config: MockDomConfig = {}): UiHealthState<MockElementNode, MockImgNode> {
  const imgs: MockImgNode[] = (config.images ?? []).map((item) => {
    const parentNode: MockElementNode | null =
      item.parentDisplay !== undefined || item.parentHidden !== undefined
        ? {
            display: item.parentDisplay ?? "block",
            hiddenAttr: item.parentHidden ?? false,
            parentElement: null,
            hasAttribute(name: string): boolean {
              return name === "hidden" && (item.parentHidden ?? false);
            },
          }
        : null;
    return {
      complete: item.complete,
      naturalWidth: item.naturalWidth,
      display: item.display ?? "inline",
      hiddenAttr: item.hidden ?? false,
      parentElement: parentNode,
      getAttribute(name: string): string | null {
        return name === "src" ? item.srcAttr : null;
      },
      hasAttribute(name: string): boolean {
        return name === "hidden" && (item.hidden ?? false);
      },
    };
  });

  const landingClasses = config.landingClasses === undefined ? ["gone"] : config.landingClasses;

  return {
    document: {
      documentElement: {
        scrollWidth: config.scrollWidth ?? 1024,
        getAttribute(name: string): string | null {
          if (name === "data-pol-ready") return config.readyAttr === undefined ? "1" : config.readyAttr;
          if (name === "data-pol-boot") return config.bootAttr ?? null;
          return null;
        },
      },
      body: {
        textContent: config.bodyText ?? "ZuChiangMai Main Commons",
      },
      getElementById(id: string) {
        if (id === "app") {
          if (config.hasApp === false) return null;
          return {
            childElementCount: config.appChildren ?? 1,
            classList: { contains: () => false },
          };
        }
        if (id === "landing") {
          if (landingClasses === null) return null;
          return {
            childElementCount: 0,
            classList: {
              contains: (cls: string) => landingClasses.includes(cls),
            },
          };
        }
        return null;
      },
      querySelector(selector: string) {
        if (selector.includes("vite-error-overlay")) {
          return config.fatalOverlay ? {} : null;
        }
        return null;
      },
      querySelectorAll(selector: "img") {
        return selector === "img" ? imgs : [];
      },
    },
    window: {
      innerWidth: config.innerWidth ?? 1024,
      location: { pathname: config.pathname ?? "/" },
      getComputedStyle(el: MockElementNode) {
        return { display: el.display };
      },
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fuzz-ui runner configuration", () => {
  it("parses default options, seed toggles, and mobile/custom viewport overrides cleanly", () => {
    const defaults = parseFuzzUiArgs([]);
    expect(defaults).toEqual({
      url: undefined,
      timeLimit: "30s",
      specFile: "scripts/bombadil-ui.ts",
      headless: true,
      exitOnViolation: true,
      seedCity: true,
      width: undefined,
      height: undefined,
      outputPath: undefined,
      extraArgs: [],
    });

    const mobileEmpty = parseFuzzUiArgs([
      "--url",
      "http://localhost:4102",
      "--time-limit",
      "10s",
      "--headed",
      "--keep-going",
      "--empty-city",
      "--mobile",
      "--output-path",
      "/tmp/trace.bin",
      "--",
      "--no-sandbox",
    ]);
    expect(mobileEmpty).toEqual({
      url: "http://localhost:4102",
      timeLimit: "10s",
      specFile: "scripts/bombadil-ui.ts",
      headless: false,
      exitOnViolation: false,
      seedCity: false,
      width: MOBILE_VIEWPORT.width,
      height: MOBILE_VIEWPORT.height,
      outputPath: "/tmp/trace.bin",
      extraArgs: ["--no-sandbox"],
    });

    const customDesktop = parseFuzzUiArgs(["--no-seed-city", "--seed-city", "--width", "1440", "--height", "900"]);
    expect(customDesktop.seedCity).toBe(true);
    expect(customDesktop.width).toBe(1440);
    expect(customDesktop.height).toBe(900);

    expect(() => parseFuzzUiArgs(["--width", "0"])).toThrow(/--width/);
    expect(() => parseFuzzUiArgs(["--height", "wide"])).toThrow(/--height/);
  });

  it("composes a valid dev profile overlay without dangling row IDs", () => {
    const patch = buildDevPatchLayer("/tmp/pol-fuzz-test", {
      hostPort: 14100,
      dirPort: 14101,
      webPort: 14102,
    });
    const composed = compose([...profiles.dev.layers, patch]);
    expect(composed.warnings).toEqual([]);
    const byId = new Map(composed.rows.map((row) => [row.id, row.config]));
    expect(byId.get("http")).toMatchObject({ port: 14100, hostname: "127.0.0.1" });
    expect(byId.get("devdir")).toMatchObject({
      port: 14101,
      hostname: "127.0.0.1",
      file: "/tmp/pol-fuzz-test/directory.jsonl",
    });
    expect(byId.get("did")).toMatchObject({
      data: "/tmp/pol-fuzz-test",
      directory: "http://127.0.0.1:14101",
      dev: true,
    });
    expect(byId.get("records")).toMatchObject({ data: "/tmp/pol-fuzz-test" });
    expect(byId.get("auth")).toMatchObject({ loginPage: "http://localhost:14102/login" });
    expect(byId.get("cities")).toMatchObject({
      keyFile: "/tmp/pol-fuzz-test/city.json",
      endpoint: "http://localhost:14102",
      admit: "open",
    });
  });

  it("builds bombadil browser test arguments with optional viewport flags and resolved specification path", () => {
    const desktop = parseFuzzUiArgs(["--time-limit", "15s", "--output-path", "/tmp/pol.bin"]);
    expect(buildBombadilArgs("/repo/pol", "http://localhost:4102", desktop)).toEqual([
      "browser",
      "test",
      "--headless",
      "--exit-on-violation",
      "--time-limit",
      "15s",
      "--output-path",
      "/tmp/pol.bin",
      "--output-path-overwrite",
      "--instrument-javascript",
      "inline",
      "http://localhost:4102",
      resolve("/repo/pol", "scripts/bombadil-ui.ts"),
    ]);

    const mobile = parseFuzzUiArgs(["--mobile", "--time-limit", "20s"]);
    expect(buildBombadilArgs("/repo/pol", "http://localhost:4102", mobile)).toEqual([
      "browser",
      "test",
      "--headless",
      "--exit-on-violation",
      "--time-limit",
      "20s",
      "--width",
      "390",
      "--height",
      "844",
      "--instrument-javascript",
      "inline",
      "http://localhost:4102",
      resolve("/repo/pol", "scripts/bombadil-ui.ts"),
    ]);
  });
});

describe("fuzz-ui city seed record builder", () => {
  it("mints verified multi-role governance records and populated workshop content without sockets", async () => {
    const citySecretBytes = randomSecretKey();
    const citySigner = secretKeySigner(citySecretBytes);
    const { did: cityDid } = await createGenesis({
      rotation: rotationKey("p256", randomRotationSecret("p256")),
      zuKeys: [citySigner.pub],
    });

    const fixedNow = Date.UTC(2026, 11, 9, 9, 30, 0);
    const plan = await buildFuzzCitySeed({
      cityDid,
      citySecret: toHex(citySecretBytes),
      now: fixedNow,
    });

    expect(plan.coordinator.did).not.toBe(plan.resident.did);
    expect(plan.coordinator.did).not.toBe(cityDid);

    const knownKeys = new Map<string, string>([
      [cityDid, citySigner.pub],
      [plan.coordinator.did, plan.coordinator.pub],
      [plan.resident.did, plan.resident.pub],
    ]);
    const timestamps = new Map<string, number | bigint>();

    for (const item of [...plan.governance, ...plan.content]) {
      const verdict = await verifyRecord(item.header, {
        isKeyOf: (by, pub) => knownKeys.get(by) === pub,
        atOf: (cid) => timestamps.get(cid.toString()),
      });
      expect(verdict).toEqual({ ok: true, cid: item.cid });
      expect(item.header.body?.toString()).toBe(bodyCid(item.body).toString());
      timestamps.set(item.cid.toString(), item.header.at);
    }

    const govRecords: GovernanceRecord[] = plan.governance.map((item) => ({
      cid: item.cid,
      header: item.header,
      body: parseRoleBody(item.body),
    }));
    const ordered = orderChain(govRecords);
    expect(ordered.forks).toEqual([]);
    expect(ordered.chain).toHaveLength(6);

    const state = cityState(cityDid, ordered.chain);
    expect(state.residents.has(plan.coordinator.did)).toBe(true);
    expect(state.residents.has(plan.resident.did)).toBe(true);
    expect(hasRole(state, plan.coordinator.did, "coordinator")).toBe(true);
    expect(hasRole(state, plan.coordinator.did, "curator")).toBe(true);
    expect(hasRole(state, plan.resident.did, "coordinator")).toBe(false);

    const contentTypes = new Set(plan.content.map((item) => item.header.type));
    expect(contentTypes).toEqual(
      new Set([
        CITY_CARD_TYPE,
        DEFAULT_TYPE,
        "garden/name",
        "site/card",
        "site/page",
        "notice/post",
        "space/item",
        "space/hold",
        "ev/event",
        "ev/review",
        "ev/join",
        "arc/item",
        "plaza/show",
      ]),
    );
    const defaultBulletin = plan.content.find((item) => item.header.type === DEFAULT_TYPE);
    expect(defaultBulletin?.body).toEqual({ app: appId("pol", "bulletin"), ok: true });
  });

  it("submits directory operations and delivers CBOR seed records chaining after an existing governance head", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "pol-fuzz-seed-test-"));
    try {
      const citySecretBytes = randomSecretKey();
      const citySigner = secretKeySigner(citySecretBytes);
      const { did: cityDid } = await createGenesis({
        rotation: rotationKey("p256", randomRotationSecret("p256")),
        zuKeys: [citySigner.pub],
      });
      const cityKeyFile = join(tempDir, "city.json");
      writeFileSync(cityKeyFile, JSON.stringify({ did: cityDid, secret: toHex(citySecretBytes) }));

      const genesisBody: ValueMap = { who: cityDid, kind: "resident", ok: true };
      const existingHeader = await signRecord(
        {
          by: cityDid,
          to: cityDid,
          type: ROLE_TYPE,
          key: "existing-head",
          at: 1_700_000_000_000,
          body: bodyCid(genesisBody),
        },
        citySigner,
      );
      const existingCid = recordCid(existingHeader);

      const directoryPosts: string[] = [];
      let deliveredCount = 0;
      let firstDeliveredPrev: string[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith("http://127.0.0.1:14101/")) {
          directoryPosts.push(url);
          return new Response("", { status: 200 });
        }
        if (url.startsWith("http://127.0.0.1:14100/.well-known/zu-recs") && (!init?.method || init.method === "GET")) {
          const body = encode({ recs: [existingHeader], blocks: { [bodyCid(genesisBody).toString()]: genesisBody } });
          return new Response(body.slice(), { status: 200, headers: { "content-type": "application/cbor" } });
        }
        if (url === "http://127.0.0.1:14100/.well-known/zu-recs" && init?.method === "POST") {
          const rawBody = init.body;
          const bytes =
            rawBody instanceof Uint8Array ? rawBody : rawBody instanceof ArrayBuffer ? new Uint8Array(rawBody) : new Uint8Array();
          const decoded = decode(bytes);
          const stat: ValueMap = {};
          if (isValueMap(decoded) && Array.isArray(decoded.recs)) {
            deliveredCount = decoded.recs.length;
            const first = decoded.recs[0];
            if (isValueMap(first) && Array.isArray(first.prev)) {
              firstDeliveredPrev = first.prev.map(String);
            }
            for (const rec of decoded.recs) {
              if (isValueMap(rec)) {
                const cid = bodyCid(rec);
                stat[cid.toString()] = "ok";
              }
            }
          }
          return new Response(encode({ stat }).slice(), { status: 200, headers: { "content-type": "application/cbor" } });
        }
        return new Response("not found", { status: 404 });
      });

      const result = await seedFuzzCity({
        hostOrigin: "http://127.0.0.1:14100/",
        dirOrigin: "http://127.0.0.1:14101/",
        cityDid,
        cityKeyFile,
        now: 1_700_000_010_000,
      });

      expect(result.operations).toBe(2);
      expect(directoryPosts).toEqual([`http://127.0.0.1:14101/${result.coordinatorDid}`, `http://127.0.0.1:14101/${result.residentDid}`]);
      expect(deliveredCount).toBe(result.records);
      expect(firstDeliveredPrev).toEqual([existingCid.toString()]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("bombadil-ui health invariants and route actions", () => {
  it("pinpoints horizontal overflow, rendered broken images, and [object Object] leaks independently", () => {
    const clean = readUiHealth(
      makeMockState({
        innerWidth: 390,
        scrollWidth: 392,
        images: [
          { srcAttr: "/logo.png", complete: true, naturalWidth: 64 },
          { srcAttr: "", complete: true, naturalWidth: 0 },
          { srcAttr: "/loading.png", complete: false, naturalWidth: 0 },
          { srcAttr: "/hidden-self.png", complete: true, naturalWidth: 0, display: "none" },
          { srcAttr: "/hidden-attr.png", complete: true, naturalWidth: 0, hidden: true },
          { srcAttr: "/hidden-parent.png", complete: true, naturalWidth: 0, parentDisplay: "none" },
        ],
      }),
    );
    expect(clean.ready).toBe(true);
    expect(isRootHealthy(clean)).toBe(true);
    expect(clean.horizontalOverflow).toBe(false);
    expect(clean.brokenImageCount).toBe(0);
    expect(clean.leaksObjectString).toBe(false);

    const overflow = readUiHealth(makeMockState({ innerWidth: 390, scrollWidth: 393 }));
    expect(overflow.horizontalOverflow).toBe(true);
    expect(isRootHealthy(overflow)).toBe(true);

    const brokenImage = readUiHealth(
      makeMockState({
        images: [{ srcAttr: "/broken-avatar.webp", complete: true, naturalWidth: 0 }],
      }),
    );
    expect(brokenImage.brokenImageCount).toBe(1);
    expect(brokenImage.horizontalOverflow).toBe(false);

    const objectLeak = readUiHealth(makeMockState({ bodyText: "Hosted by [object Object]" }));
    expect(objectLeak.leaksObjectString).toBe(true);
    expect(isRootHealthy(objectLeak)).toBe(true);

    const secretLeak = readUiHealth(makeMockState({ bodyText: "AGE-SECRET-KEY-1leak" }));
    expect(isRootHealthy(secretLeak)).toBe(false);
  });

  it("explores city, workshop, and shell routes via history.pushState + popstate", () => {
    const allRoutes = [...CITY_AND_WORKSHOP_ROUTES, ...SHELL_ROUTES];
    expect(allRoutes.map((route) => route.name)).toEqual([
      "openDesk",
      "openBulletin",
      "openEvents",
      "openPlaza",
      "openSpaces",
      "openWho",
      "openRecover",
      "openVault",
    ]);

    const visited: string[] = [];
    const dispatched: string[] = [];
    const fakeWindow = {
      history: {
        pushState(_data: unknown, _unused: string, url?: string | URL | null) {
          visited.push(String(url ?? ""));
        },
      },
      dispatchEvent(event: Event) {
        dispatched.push(event.type);
        return true;
      },
    };

    for (const route of allRoutes) {
      navigateWindowRoute(fakeWindow, route.path);
    }

    expect(visited).toEqual(["/", "/bulletin", "/events", "/plaza", "/spaces", "/who", "/recover", "/settings/vault"]);
    expect(dispatched).toEqual(Array(8).fill("popstate"));
  });
});

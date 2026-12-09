import { isAbsolute, join } from "node:path";
import { compose } from "@pol/boot";
import { profiles } from "@pol/profiles";
import fc from "fast-check";
import { expect, test } from "vitest";
import { buildBombadilArgs, buildDevPatchLayer, type FuzzUiOptions, MOBILE_VIEWPORT, parseFuzzUiArgs } from "./fuzz-ui.ts";

const portArb = fc.integer({ min: 1024, max: 65535 });
const viewportArb = fc.integer({ min: 240, max: 3840 });
const pathArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,7}(\/[a-z][a-z0-9.-]{0,7}){0,2}$/);
const originArb = portArb.map((port) => `http://localhost:${port}`);

const dimensionsArb = fc.oneof(
  fc.constant({ width: MOBILE_VIEWPORT.width, height: MOBILE_VIEWPORT.height }),
  fc.record({
    width: fc.option(viewportArb, { nil: undefined }),
    height: fc.option(viewportArb, { nil: undefined }),
  }),
);

const optionsArb: fc.Arbitrary<FuzzUiOptions> = fc
  .tuple(
    fc.record({
      url: fc.option(originArb, { nil: undefined }),
      timeLimit: fc.integer({ min: 1, max: 900 }).map((seconds) => `${seconds}s`),
      specFile: fc.oneof(
        pathArb,
        pathArb.map((path) => `/${path}`),
      ),
      headless: fc.boolean(),
      exitOnViolation: fc.boolean(),
      seedCity: fc.boolean(),
      outputPath: fc.option(
        pathArb.map((path) => `/${path}`),
        { nil: undefined },
      ),
      extraArgs: fc.array(
        fc.oneof(
          fc.constantFrom(
            "--url",
            "--headed",
            "--keep-going",
            "--time-limit",
            "--spec",
            "--seed-city",
            "--empty-city",
            "--no-seed-city",
            "--mobile",
            "--width",
            "--height",
            "--",
            "--no-sandbox",
          ),
          pathArb,
        ),
        { maxLength: 4 },
      ),
    }),
    dimensionsArb,
  )
  .map(([base, dims]) => ({
    ...base,
    width: dims.width,
    height: dims.height,
  }));

function written(options: FuzzUiOptions, emptyAlias: "--empty-city" | "--no-seed-city", useMobileShorthand: boolean): string[][] {
  const isMobileDims = options.width === MOBILE_VIEWPORT.width && options.height === MOBILE_VIEWPORT.height;
  const viewportFlags =
    isMobileDims && useMobileShorthand
      ? [["--mobile"]]
      : [
          ...(options.width === undefined ? [] : [["--width", String(options.width)]]),
          ...(options.height === undefined ? [] : [["--height", String(options.height)]]),
        ];

  return [
    ...(options.url === undefined ? [] : [["--url", options.url]]),
    ["--time-limit", options.timeLimit],
    ["--spec", options.specFile],
    [options.headless ? "--headless" : "--headed"],
    [options.exitOnViolation ? "--exit-on-violation" : "--keep-going"],
    [options.seedCity ? "--seed-city" : emptyAlias],
    ...viewportFlags,
    ...(options.outputPath === undefined ? [] : [["--output-path", options.outputPath]]),
  ];
}

test("the runner's options read back as written in any order, what follows -- goes to bombadil untouched, and the command always ends with the page to open and the spec's full path (fix 46515065a)", () => {
  fc.assert(
    fc.property(
      fc
        .tuple(optionsArb, fc.constantFrom("--empty-city" as const, "--no-seed-city" as const), fc.boolean())
        .chain(([options, emptyAlias, useMobileShorthand]) => {
          const chunks = written(options, emptyAlias, useMobileShorthand);
          return fc.tuple(fc.constant(options), fc.shuffledSubarray(chunks, { minLength: chunks.length }));
        }),
      originArb,
      pathArb.map((path) => `/${path}`),
      ([options, flags], origin, root) => {
        const read = parseFuzzUiArgs([...flags.flat(), "--", ...options.extraArgs]);
        expect(read).toEqual(options);
        const args = buildBombadilArgs(root, origin, read);
        expect(args.slice(0, 2)).toEqual(["browser", "test"]);
        const spec = args.at(-1) ?? "";
        expect(args.at(-2)).toBe(origin);
        expect(isAbsolute(spec)).toBe(true);
        expect(spec).toBe(isAbsolute(options.specFile) ? options.specFile : join(root, options.specFile));
        const own = args.slice(2, args.length - 2 - options.extraArgs.length);
        expect(args.slice(2 + own.length, -2)).toEqual(options.extraArgs);
        expect(own.includes("--headless")).toBe(options.headless);
        expect(own.includes("--exit-on-violation")).toBe(options.exitOnViolation);
        expect(own[own.indexOf("--time-limit") + 1]).toBe(options.timeLimit);
        expect(own.includes("--width")).toBe(options.width !== undefined);
        if (options.width !== undefined) expect(own[own.indexOf("--width") + 1]).toBe(String(options.width));
        expect(own.includes("--height")).toBe(options.height !== undefined);
        if (options.height !== undefined) expect(own[own.indexOf("--height") + 1]).toBe(String(options.height));
        expect(own.includes("--output-path-overwrite")).toBe(options.outputPath !== undefined);
        if (options.outputPath !== undefined) expect(own[own.indexOf("--output-path") + 1]).toBe(options.outputPath);
      },
    ),
    { numRuns: 200 },
  );
});

test("whatever three ports the runner is given, its overlay fits the dev profile with nothing left dangling, and the host, the directory and the page name one another's ports and keep their files in the run's own directory (fix 46515065a)", () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(portArb, { minLength: 3, maxLength: 3 }),
      pathArb.map((path) => `/${path}`),
      ([hostPort = 0, dirPort = 0, webPort = 0], data) => {
        const composed = compose([...profiles.dev.layers, buildDevPatchLayer(data, { hostPort, dirPort, webPort })]);
        expect(composed.warnings).toEqual([]);
        const config = new Map(composed.rows.map((row) => [row.id, row.config]));
        expect(config.get("http")).toMatchObject({ port: hostPort, hostname: "127.0.0.1" });
        expect(config.get("devdir")).toMatchObject({ port: dirPort, hostname: "127.0.0.1", file: join(data, "directory.jsonl") });
        expect(config.get("did")).toMatchObject({ data, directory: `http://127.0.0.1:${dirPort}`, dev: true });
        expect(config.get("records")).toMatchObject({ data });
        expect(config.get("auth")).toMatchObject({ loginPage: `http://localhost:${webPort}/login` });
        expect(config.get("cities")).toMatchObject({
          keyFile: join(data, "city.json"),
          endpoint: `http://localhost:${webPort}`,
          create: true,
        });
      },
    ),
    { numRuns: 100 },
  );
});

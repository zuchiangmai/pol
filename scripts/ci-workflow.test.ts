import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";

interface Job {
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly "continue-on-error"?: boolean;
  readonly steps: readonly {
    readonly name: string;
    readonly run?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly "continue-on-error"?: boolean;
  }[];
}

type Result = "success" | "failure" | "cancelled" | "skipped";

const ROOT = join(import.meta.dirname, "..");
const { jobs } = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { readonly jobs: Readonly<Record<string, Job>> };

const ran = { already: "skipped", plan: "success", gates: "success", web: "success", tests: "success" } as const;
const known = { already: "success", plan: "skipped", gates: "skipped", web: "skipped", tests: "skipped" } as const;

function passes(
  event: "pull_request" | "push",
  results: Readonly<Record<keyof typeof ran, Result>>,
  verified = "",
  hasTests = "true",
): boolean {
  const env = {
    PATH: process.env.PATH,
    EVENT: event,
    ALREADY: results.already,
    PLAN: results.plan,
    GATES: results.gates,
    WEB: results.web,
    TESTS: results.tests,
    VERIFIED: verified,
    HAS_TESTS: hasTests,
  };
  return spawnSync("bash", ["-e", "-c", jobs.verify?.steps[0]?.run ?? "exit 0"], { env }).status === 0;
}

test("Verify passes only when the plan, the gates, the web build and the tests all passed", () => {
  expect(passes("pull_request", ran)).toBe(true);
  expect(passes("push", { ...ran, already: "success" }, "false")).toBe(true);
  expect(passes("pull_request", { ...ran, tests: "skipped" }, "", "false")).toBe(true);
  for (const job of ["plan", "gates", "web", "tests"] as const) {
    for (const result of ["failure", "cancelled", "skipped"] as const) {
      expect(passes("pull_request", { ...ran, [job]: result }), `${job} ${result}`).toBe(false);
      expect(passes("push", { ...ran, already: "success", [job]: result }, "false"), `${job} ${result} on main`).toBe(false);
    }
  }
});

test("Verify passes on main without them only when the pull request had passed", () => {
  expect(passes("push", known, "true")).toBe(true);
  expect(passes("push", known, "false")).toBe(false);
  expect(passes("push", { ...known, already: "failure" }, "true")).toBe(false);
  expect(passes("push", { ...known, web: "failure" }, "true")).toBe(false);
});

test("Verify waits for every job that checks the code, and not for the preview archive", () => {
  const { verify, preview, ...checks } = jobs;
  expect(verify?.needs).toEqual(Object.keys(checks));
  expect(verify?.if).toBe("always()");
  expect(preview?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
  expect(preview?.needs).toBeUndefined();
  expect(checks.web?.if).toBe(checks.gates?.if);
  for (const job of Object.keys(checks)) {
    expect(verify?.steps[0]?.env?.[job.toUpperCase()]).toBe(`\${{ needs.${job}.result }}`);
  }
});

test("a web page that does not build fails its job", () => {
  const { web } = jobs;
  expect(web?.steps.at(-1)?.run).toMatch(/^npx vite build apps\/web /);
  for (const part of [web, ...(web?.steps ?? [])]) expect(part?.["continue-on-error"]).toBeUndefined();
});

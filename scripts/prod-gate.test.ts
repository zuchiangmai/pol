import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";
import {
  findReleaseRunId,
  formatOutputs,
  formatPlanSummary,
  type GateDeps,
  type GateInput,
  mainPassed,
  planProduction,
} from "./prod-gate.ts";

const ROOT = join(import.meta.dirname, "..");

const LIVE = "1111111111111111111111111111111111111111";
const PREVIEW = "2222222222222222222222222222222222222222";
const NEWER_MAIN = "3333333333333333333333333333333333333333";
const BRANCH_ONLY = "4444444444444444444444444444444444444444";

const ORDER = [LIVE, PREVIEW, NEWER_MAIN];

function deps(overrides: Partial<GateDeps> = {}): GateDeps {
  return {
    resolveRef(ref) {
      if (ref === "v0.3.23") return PREVIEW;
      if (ref === "v0.3.22") return LIVE;
      if ([LIVE, PREVIEW, NEWER_MAIN, BRANCH_ONLY].includes(ref)) return ref;
      return null;
    },
    onMain: (commit) => ORDER.includes(commit),
    contains: (newer, older) => {
      const a = ORDER.indexOf(older);
      const b = ORDER.indexOf(newer);
      return a !== -1 && b !== -1 && a <= b;
    },
    subject: (commit) => `commit ${commit.slice(0, 8)}`,
    verifyPassed: async (commit) => commit !== BRANCH_ONLY,
    siteVersion: async (origin) => {
      if (origin === "https://polis.exe.xyz") return PREVIEW;
      if (origin === "https://zuchiangmai.com") return LIVE;
      return null;
    },
    releaseRunId: async () => 42001,
    ...overrides,
  };
}

function input(overrides: Partial<GateInput> = {}): GateInput {
  return {
    action: "deploy",
    ref: "",
    skipPreviewCheck: false,
    previewOrigin: "https://polis.exe.xyz",
    prodOrigin: "https://zuchiangmai.com",
    ...overrides,
  };
}

test("deploy with empty ref defaults to the verified commit currently live on preview", async () => {
  const plan = await planProduction(input(), deps());
  expect(plan).toEqual({
    action: "deploy",
    mode: "deploy",
    commit: PREVIEW,
    shortSha: PREVIEW.slice(0, 12),
    subject: `commit ${PREVIEW.slice(0, 8)}`,
    previewCommit: PREVIEW,
    liveCommit: LIVE,
    previewChecked: true,
    ciRunId: 42001,
  });
});

test("deploy with a tag resolves and validates main ancestry, CI Verify, and preview ancestry", async () => {
  const plan = await planProduction(input({ ref: "v0.3.23" }), deps());
  expect(plan.commit).toBe(PREVIEW);
  expect(plan.mode).toBe("deploy");
  expect(plan.previewChecked).toBe(true);
});

test("deploy rejects commits outside origin/main even if CI Verify passed", async () => {
  await expect(planProduction(input({ ref: BRANCH_ONLY }), deps({ verifyPassed: async () => true }))).rejects.toThrow(
    "not reachable from origin/main",
  );
});

test("deploy rejects commits that have not passed CI Verify", async () => {
  await expect(planProduction(input({ ref: PREVIEW }), deps({ verifyPassed: async () => false }))).rejects.toThrow(
    "has not passed CI Verify",
  );
});

test("deploy rejects main commits not yet verified on preview unless skipPreviewCheck is true", async () => {
  await expect(planProduction(input({ ref: NEWER_MAIN }), deps())).rejects.toThrow("not yet verified on preview");

  const emergency = await planProduction(input({ ref: NEWER_MAIN, skipPreviewCheck: true }), deps());
  expect(emergency.commit).toBe(NEWER_MAIN);
  expect(emergency.previewChecked).toBe(false);
});

test("deploy rejects promoting a commit already live on production", async () => {
  await expect(planProduction(input({ ref: LIVE }), deps())).rejects.toThrow("already live");
});

test("deploy with empty ref fails clearly when preview /version.json cannot be read", async () => {
  await expect(planProduction(input(), deps({ siteVersion: async () => null }))).rejects.toThrow("Cannot read live commit from preview");
});

test("rollback with empty ref resolves to fast /srv/pol-previous switch", async () => {
  const plan = await planProduction(input({ action: "rollback", ref: "" }), deps());
  expect(plan.mode).toBe("previous");
  expect(plan.commit).toBe("");
  expect(plan.shortSha).toBe("");
});

test("rollback with explicit ref validates main ancestry and CI Verify", async () => {
  const plan = await planProduction(
    input({ action: "rollback", ref: "v0.3.22" }),
    deps({
      siteVersion: async (origin) => (origin === "https://zuchiangmai.com" ? PREVIEW : PREVIEW),
    }),
  );
  expect(plan.mode).toBe("commit");
  expect(plan.commit).toBe(LIVE);
  expect(plan.shortSha).toBe(LIVE.slice(0, 12));

  await expect(planProduction(input({ action: "rollback", ref: BRANCH_ONLY }), deps())).rejects.toThrow("not reachable from origin/main");
});

test("formatPlanSummary and formatOutputs render approval table and workflow outputs", async () => {
  const plan = await planProduction(input(), deps());
  const summary = formatPlanSummary(plan, "zuchiangmai/pol");
  expect(summary).toContain("## Production deploy plan");
  expect(summary).toContain(`https://github.com/zuchiangmai/pol/compare/${LIVE}...${PREVIEW}`);
  expect(summary).toContain("verified on preview");
  expect(summary).toContain("promote CI run `#42001`");

  const outputs = formatOutputs(plan);
  expect(outputs).toContain("action=deploy");
  expect(outputs).toContain("mode=deploy");
  expect(outputs).toContain(`commit=${PREVIEW}`);
  expect(outputs).toContain(`short_sha=${PREVIEW.slice(0, 12)}`);
  expect(outputs).toContain("ci_run_id=42001");

  const noArtifact = await planProduction(input(), deps({ releaseRunId: async () => null }));
  expect(noArtifact.ciRunId).toBeNull();
  expect(formatOutputs(noArtifact)).toContain("ci_run_id=");
  expect(formatPlanSummary(noArtifact)).toContain("build from source (artifact unavailable)");

  const lookupError = await planProduction(
    input(),
    deps({
      releaseRunId: async () => {
        throw new Error("GitHub 502");
      },
    }),
  );
  expect(lookupError.ciRunId).toBeNull();

  const rollback = await planProduction(input({ action: "rollback", ref: "" }), deps());
  expect(rollback.ciRunId).toBeNull();
  expect(formatOutputs(rollback)).toContain("ci_run_id=");
});

test("mainPassed needs Verify, and the preview archive wherever a commit has one", async () => {
  const passed = (checks: Readonly<Record<string, string | null>>): Promise<boolean> =>
    mainPassed(PREVIEW, async <T>(path: string): Promise<T> => {
      const url = new URL(path, "https://api.example");
      expect(url.pathname).toBe(`/commits/${PREVIEW}/check-runs`);
      const name = url.searchParams.get("check_name") ?? "";
      return { check_runs: name in checks ? [{ name, conclusion: checks[name] }] : [] } as T;
    });
  expect(await passed({ Verify: "success", "Preview archive": "success" })).toBe(true);
  expect(await passed({ Verify: "success" })).toBe(true);
  for (const conclusion of ["failure", "cancelled", "skipped", null]) {
    expect(await passed({ Verify: "success", "Preview archive": conclusion }), String(conclusion)).toBe(false);
  }
  expect(await passed({ Verify: "failure", "Preview archive": "success" })).toBe(false);
  expect(await passed({ "Preview archive": "success" })).toBe(false);
  await expect(
    mainPassed(PREVIEW, async () => {
      throw new Error("GitHub 502");
    }),
  ).rejects.toThrow("GitHub 502");
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, { name: string }> };
  expect(ci.jobs.preview?.name).toBe("Preview archive");
});

test("findReleaseRunId selects the successful main push CI run carrying a non-expired pol-release-<commit> artifact", async () => {
  const found = await findReleaseRunId(PREVIEW, async <T>(path: string): Promise<T> => {
    if (path.startsWith("/actions/workflows/ci.yml/runs")) {
      return {
        workflow_runs: [
          {
            id: 100,
            head_sha: PREVIEW,
            head_branch: "main",
            event: "pull_request",
            status: "completed",
            conclusion: "success",
            path: ".github/workflows/ci.yml",
          },
          {
            id: 101,
            head_sha: PREVIEW,
            head_branch: "main",
            event: "push",
            status: "completed",
            conclusion: "failure",
            path: ".github/workflows/ci.yml",
          },
          {
            id: 102,
            head_sha: PREVIEW,
            head_branch: "main",
            event: "push",
            status: "completed",
            conclusion: "success",
            path: ".github/workflows/ci.yml",
          },
          {
            id: 103,
            head_sha: PREVIEW,
            head_branch: "main",
            event: "push",
            status: "completed",
            conclusion: "success",
            path: ".github/workflows/ci.yml",
          },
        ],
      } as T;
    }
    if (path.startsWith("/actions/runs/102/artifacts")) {
      return { artifacts: [{ name: `pol-release-${PREVIEW}`, expired: true }] } as T;
    }
    if (path.startsWith("/actions/runs/103/artifacts")) {
      return { artifacts: [{ name: `pol-release-${PREVIEW}`, expired: false }] } as T;
    }
    throw new Error(`unexpected path ${path}`);
  });
  expect(found).toBe(103);

  const missing = await findReleaseRunId(PREVIEW, async () => {
    throw new Error("network down");
  });
  expect(missing).toBeNull();
  expect(await findReleaseRunId("not-a-sha", async () => ({}) as never)).toBeNull();
});

test("workflows, CODEOWNERS, and production nginx enforce environment isolation and /version.json", () => {
  const prodWorkflow = readFileSync(join(ROOT, ".github/workflows/deploy-production.yml"), "utf8");
  const prodParsed = parse(prodWorkflow) as {
    jobs?: Record<string, { environment?: { name?: string; url?: string } }>;
  };
  expect(prodParsed.jobs?.["refresh-agent-vm"]).toBeUndefined();
  expect(prodWorkflow).not.toContain("refresh-agent-vm:");
  expect(prodWorkflow).not.toContain("deploy/agent-vm/apply.sh");
  const planSection = prodWorkflow.slice(prodWorkflow.indexOf("  plan:"), prodWorkflow.indexOf("  deploy:"));
  const deploySection = prodWorkflow.slice(prodWorkflow.indexOf("  deploy:"));
  expect(planSection).not.toContain("secrets.");
  expect(planSection).not.toContain("name: production");
  expect(planSection).toContain("actions: read");
  expect(planSection).toMatch(/ci_run_id:\s*\$\{\{\s*steps\.gate\.outputs\.ci_run_id\s*\}\}/);
  expect(deploySection).toContain("name: production");
  expect(deploySection).toContain("url: https://zuchiangmai.com");
  expect(deploySection).toContain("actions: read");
  expect(deploySection).toContain("actions/download-artifact@v4");
  expect(deploySection).toMatch(/run-id:\s*\$\{\{\s*needs\.plan\.outputs\.ci_run_id\s*\}\}/);
  expect(deploySection).toMatch(/name:\s*pol-release-\$\{\{\s*needs\.plan\.outputs\.commit\s*\}\}/);
  expect(deploySection).toContain("continue-on-error: true");
  expect(deploySection).toContain("--site-dir");
  expect(deploySection).toContain("--auto-rollback");

  const ciWorkflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const ciParsed = parse(ciWorkflow) as {
    jobs?: { preview?: { steps?: { name?: string; with?: { name?: string; "retention-days"?: number } }[] } };
  };
  const uploadReleaseStep = ciParsed.jobs?.preview?.steps?.find((s) => s.name === "Upload the release");
  expect(uploadReleaseStep?.with?.["retention-days"]).toBe(7);

  const buildSh = readFileSync(join(ROOT, "deploy/polis.exe.xyz/build.sh"), "utf8");
  expect(buildSh).not.toContain("VITE_DIRECTORY");
  expect(buildSh).not.toContain("VITE_CITY");
  expect(buildSh).not.toContain("devplc.zuzalu.ink");
  expect(deploySection).toContain("path: ~/.npm");
  expect(deploySection).toContain("pol-npm-v1-");
  expect(deploySection).toContain(
    "test -f /srv/pol-releases/$SHORT_SHA/.complete || (test -f /srv/pol-releases/$SHORT_SHA/deploy/zuchiangmai.com/layer.rendered.json && test -f /srv/pol-releases/$SHORT_SHA/site/index.html && test -d /srv/pol-releases/$SHORT_SHA/node_modules)",
  );
  expect(deploySection).not.toContain("deploy/agent-vm/apply.sh");

  const previewWorkflow = readFileSync(join(ROOT, ".github/workflows/deploy-preview.yml"), "utf8");
  expect(previewWorkflow).toContain("name: preview");
  expect(previewWorkflow).toContain("url: https://polis.exe.xyz");

  const agentVmWorkflow = readFileSync(join(ROOT, ".github/workflows/refresh-agent-vm.yml"), "utf8");
  const agentVmParsed = parse(agentVmWorkflow) as {
    on?: {
      workflow_dispatch?: {
        inputs?: {
          target?: { options?: string[] };
        };
      };
    };
    jobs?: Record<
      string,
      {
        needs?: string | string[];
        if?: string;
        concurrency?: { group?: string; "cancel-in-progress"?: boolean };
        environment?: { name?: string; url?: string };
      }
    >;
  };
  const agentOn = agentVmWorkflow.slice(0, agentVmWorkflow.indexOf("jobs:"));
  const agentPlan = agentVmWorkflow.slice(agentVmWorkflow.indexOf("  plan:"), agentVmWorkflow.indexOf("  refresh_preview:"));
  const agentPreview = agentVmWorkflow.slice(
    agentVmWorkflow.indexOf("  refresh_preview:"),
    agentVmWorkflow.indexOf("  refresh_production:"),
  );
  const agentProd = agentVmWorkflow.slice(agentVmWorkflow.indexOf("  refresh_production:"));
  expect(agentOn).not.toContain("release:");
  expect(agentOn).toContain("workflow_run:");
  expect(agentOn).toContain("workflow_dispatch:");
  expect(agentVmParsed.on?.workflow_dispatch?.inputs?.target?.options).toEqual(["preview", "production", "both"]);
  expect(agentPlan).not.toContain("secrets.");
  expect(agentPlan).not.toContain("github.event_name == 'release'");
  expect(agentPlan).toContain("github.event_name == 'workflow_run'");
  expect(agentPlan).toContain("github.event_name == 'workflow_dispatch'");
  expect(agentPlan).toContain('echo "target=both"');
  expect(agentVmParsed.jobs?.refresh_preview?.environment?.name).toBe("preview");
  expect(agentVmParsed.jobs?.refresh_preview?.concurrency?.["cancel-in-progress"]).toBe(false);
  expect(agentPreview).toContain("name: preview");
  expect(agentPreview).toContain("pol-agent-base-preview");
  expect(agentPreview).toContain("auto) args+=(--auto) ;;");
  expect(agentVmParsed.jobs?.refresh_production?.environment?.name).toBe("agent-vm-production");
  expect(agentVmParsed.jobs?.refresh_production?.concurrency?.["cancel-in-progress"]).toBe(false);
  expect(agentVmParsed.jobs?.refresh_production?.needs).toEqual(["plan", "refresh_preview"]);
  expect(agentVmParsed.jobs?.refresh_production?.if).toContain("needs.refresh_preview.result == 'success'");
  expect(agentVmParsed.jobs?.refresh_production?.if).toContain("needs.refresh_preview.result == 'skipped'");
  expect(agentProd).toContain("name: agent-vm-production");
  expect(agentProd).not.toContain("name: production");
  expect(agentProd).toContain("pol-agent-base");
  expect(agentProd).toContain("auto) args+=(--auto) ;;");

  const releaseCliWorkflow = readFileSync(join(ROOT, ".github/workflows/release-cli.yml"), "utf8");
  expect(releaseCliWorkflow).not.toContain("secrets.");
  expect(releaseCliWorkflow).not.toContain("reset.sh");
  expect(releaseCliWorkflow).toContain("release:");
  expect(releaseCliWorkflow).toContain("types: [published]");
  expect(releaseCliWorkflow).toContain("^v0\\.3\\.[0-9]+$");
  expect(releaseCliWorkflow).toContain("git merge-base --is-ancestor");
  expect(releaseCliWorkflow).toContain("pol-cli.tgz");
  expect(releaseCliWorkflow).toContain("pol-cli.tgz.sha256");
  expect(releaseCliWorkflow).toContain("demos --schema");
  expect(releaseCliWorkflow).toContain("gh release upload");

  for (const rel of [
    ".github/workflows/deploy-production.yml",
    ".github/workflows/release-cli.yml",
    ".github/workflows/refresh-agent-vm.yml",
  ]) {
    const parsed = parse(readFileSync(join(ROOT, rel), "utf8")) as {
      jobs?: Record<string, { steps?: { run?: string }[] }>;
    };
    for (const job of Object.values(parsed.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (typeof step.run === "string") {
          const sanitized = step.run.replace(/\$\{\{[^}]+\}\}/g, "placeholder");
          const syntax = spawnSync("bash", ["-n"], { input: sanitized, encoding: "utf8" });
          expect(syntax.status, `${rel}: ${syntax.stderr}`).toBe(0);
        }
      }
    }
  }

  const previewLayer = readFileSync(join(ROOT, "deploy/polis.exe.xyz/layer.json"), "utf8");
  const prodLayer = readFileSync(join(ROOT, "deploy/zuchiangmai.com/layer.json"), "utf8");
  expect(previewLayer).toContain('"exeBaseVm": "pol-agent-base-preview"');
  expect(prodLayer).not.toContain("pol-agent-base-preview");
  for (const source of [previewLayer, prodLayer]) {
    const { patches } = JSON.parse(source);
    for (const id of ["demos", "venue", "workflow"]) {
      expect(patches).toContainEqual({ op: "disabled", id, disabled: false });
    }
  }

  const codeowners = readFileSync(join(ROOT, ".github/CODEOWNERS"), "utf8");
  expect(codeowners).toContain("/.github/workflows/");
  expect(codeowners).toContain("/deploy/");
  expect(codeowners).toContain("/.github/CODEOWNERS");

  const prodLocations = readFileSync(join(ROOT, "deploy/zuchiangmai.com/locations.inc"), "utf8");
  expect(prodLocations).toContain("location = /version.json {");
  expect(prodLocations).toContain('add_header Cache-Control "no-cache" always;');
  for (const nginxPath of ["deploy/zuchiangmai.com/locations.inc", "deploy/polis.exe.xyz/nginx.conf"]) {
    const nginxText = readFileSync(join(ROOT, nginxPath), "utf8");
    for (const route of ["location = /sw.js {", "location = /precache.json {"]) {
      const start = nginxText.indexOf(route);
      expect(start, `${nginxPath} ${route}`).toBeGreaterThanOrEqual(0);
      const block = nginxText.slice(start, nginxText.indexOf("}", start) + 1);
      expect(block, `${nginxPath} ${route}`).toContain('add_header Cache-Control "no-cache, no-store, must-revalidate" always;');
      expect(block, `${nginxPath} ${route}`).toContain('add_header CDN-Cache-Control "no-store" always;');
    }
  }
});

test("production deploy.sh and rollback.sh pass bash syntax check and reject malformed target arguments", () => {
  for (const script of [
    "deploy/zuchiangmai.com/deploy.sh",
    "deploy/zuchiangmai.com/rollback.sh",
    "deploy/agent-vm/apply.sh",
    "deploy/agent-vm/provision.sh",
  ]) {
    const check = spawnSync("bash", ["-n", join(ROOT, script)], { encoding: "utf8" });
    expect(check.status, check.stderr).toBe(0);
  }

  const badCommit = spawnSync("bash", [join(ROOT, "deploy/zuchiangmai.com/deploy.sh"), "--commit", "not-a-sha"], { encoding: "utf8" });
  expect(badCommit.status).toBe(2);
  expect(badCommit.stderr).toContain("40-char lowercase hex");

  const badRelease = spawnSync("bash", [join(ROOT, "deploy/zuchiangmai.com/rollback.sh"), "--release", "../etc"], { encoding: "utf8" });
  expect(badRelease.status).toBe(2);
  expect(badRelease.stderr).toContain("12-char lowercase hex");

  const provision = readFileSync(join(ROOT, "deploy/agent-vm/provision.sh"), "utf8");
  for (const required of [
    "libreoffice-calc-nogui",
    "libheif-examples",
    "qpdf",
    "pillow-heif",
    "pandas",
    "tabulate",
    "xlrd",
    "reportlab",
    "apt-get clean",
    "--no-cache",
    "/opt/pol-agent/provision.sha256",
  ]) {
    expect(provision).toContain(required);
  }

  const applyScript = readFileSync(join(ROOT, "deploy/agent-vm/apply.sh"), "utf8");
  expect(applyScript).toContain("--auto) mode=auto;");
  expect(applyScript).toContain("/opt/pol-agent/provision.sha256");
  const badApplyFlag = spawnSync("bash", [join(ROOT, "deploy/agent-vm/apply.sh"), "--bogus-flag"], { encoding: "utf8" });
  expect(badApplyFlag.status).toBe(2);
  expect(badApplyFlag.stderr).toContain("--auto|--cli-only");
});

test("the agent image flushes writes on the VM before reporting a usable copy", () => {
  const source = readFileSync(join(ROOT, "deploy/agent-vm/apply.sh"), "utf8");
  const check = source.match(/^check_install\(\) \{.*?^\}/ms)?.[0];
  expect(check).toBeDefined();
  const probe = `
    set -euo pipefail
    VM=preview pi_env_version=1 cli_version=2
    exe() {
      [[ "$1" == "ssh preview "* && "$1" == *"pol-mcp-read --check && sync'" ]] || return 2
      printf 'pi-env 1\\npol 2\\n'
      return "$FLUSH"
    }
    ${check}
    check_install
  `;
  for (const status of [0, 1]) {
    const run = spawnSync("bash", ["-c", probe], { env: { FLUSH: String(status), PATH: process.env.PATH } });
    expect(run.status).toBe(status);
  }
});

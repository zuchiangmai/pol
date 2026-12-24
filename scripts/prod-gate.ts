import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { CHECK, WORKFLOW_FILE } from "./ci-verified.ts";
import { FULL_SHA, parse as parseVersion } from "./version.ts";

export type Action = "deploy" | "rollback";

export type Mode = "deploy" | "previous" | "commit";

export interface GateInput {
  readonly action: Action;
  readonly ref: string;
  readonly skipPreviewCheck: boolean;
  readonly previewOrigin: string;
  readonly prodOrigin: string;
}

export interface GateDeps {
  resolveRef(ref: string): string | null;
  onMain(commit: string): boolean;
  contains(newer: string, older: string): boolean;
  subject(commit: string): string;
  verifyPassed(commit: string): Promise<boolean>;
  siteVersion(origin: string): Promise<string | null>;
  releaseRunId(commit: string): Promise<number | null>;
}

export interface ProductionPlan {
  readonly action: Action;
  readonly mode: Mode;
  readonly commit: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly previewCommit: string | null;
  readonly liveCommit: string | null;
  readonly previewChecked: boolean;
  readonly ciRunId: number | null;
}

interface CiWorkflowRun {
  readonly id?: unknown;
  readonly head_sha?: unknown;
  readonly head_branch?: unknown;
  readonly event?: unknown;
  readonly status?: unknown;
  readonly conclusion?: unknown;
  readonly path?: unknown;
}

interface CiArtifact {
  readonly name?: unknown;
  readonly expired?: unknown;
}

interface CiCheck {
  readonly conclusion?: string | null;
  readonly name?: string;
}

const MAX_RELEASE_RUNS_TO_CHECK = 5;
const ARCHIVE = "Preview archive";

export async function mainPassed(commit: string, getJson: <T>(path: string) => Promise<T>): Promise<boolean> {
  const conclusionsOf = async (name: string): Promise<readonly (string | null | undefined)[]> => {
    const { check_runs = [] } = await getJson<{ check_runs?: readonly CiCheck[] }>(
      `/commits/${commit}/check-runs?check_name=${encodeURIComponent(name)}&per_page=100`,
    );
    return check_runs.filter((run) => run.name === name).map((run) => run.conclusion);
  };
  const [verify, archive] = await Promise.all([conclusionsOf(CHECK), conclusionsOf(ARCHIVE)]);
  return verify.includes("success") && archive.every((conclusion) => conclusion === "success");
}

export async function findReleaseRunId(commit: string, getJson: <T>(path: string) => Promise<T>): Promise<number | null> {
  if (!FULL_SHA.test(commit)) return null;
  let runs: readonly CiWorkflowRun[];
  try {
    const res = await getJson<{ workflow_runs?: readonly CiWorkflowRun[] }>(
      `/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${commit}&status=completed&per_page=10`,
    );
    runs = res.workflow_runs ?? [];
  } catch {
    return null;
  }
  const matching = runs
    .filter(
      (run): run is CiWorkflowRun & { readonly id: number } =>
        typeof run.id === "number" &&
        Number.isSafeInteger(run.id) &&
        run.id > 0 &&
        run.head_sha === commit &&
        (run.head_branch === undefined || run.head_branch === "main") &&
        run.event === "push" &&
        run.status === "completed" &&
        run.conclusion === "success" &&
        (run.path === undefined || run.path === WORKFLOW_FILE),
    )
    .slice(0, MAX_RELEASE_RUNS_TO_CHECK);

  const artifactName = `pol-release-${commit}`;
  for (const run of matching) {
    try {
      const { artifacts = [] } = await getJson<{ artifacts?: readonly CiArtifact[] }>(
        `/actions/runs/${run.id}/artifacts?name=${artifactName}&per_page=10`,
      );
      if (artifacts.some((a) => a.name === artifactName && a.expired === false)) {
        return run.id;
      }
    } catch {}
  }
  return null;
}

const DEFAULT_PREVIEW_ORIGIN = "https://polis.exe.xyz";
const DEFAULT_PROD_ORIGIN = "https://zuchiangmai.com";

export async function planProduction(input: GateInput, deps: GateDeps): Promise<ProductionPlan> {
  const ref = input.ref.trim();
  const [previewCommit, liveCommit] = await Promise.all([deps.siteVersion(input.previewOrigin), deps.siteVersion(input.prodOrigin)]);

  if (input.action === "rollback" && ref === "") {
    return {
      action: "rollback",
      mode: "previous",
      commit: "",
      shortSha: "",
      subject: "Switch /srv/pol back to /srv/pol-previous",
      previewCommit,
      liveCommit,
      previewChecked: false,
      ciRunId: null,
    };
  }

  let commit: string;
  if (input.action === "deploy" && ref === "") {
    if (previewCommit === null) {
      throw new Error(
        `Cannot read live commit from preview (${input.previewOrigin}/version.json); specify a verified main commit ref or verify preview first`,
      );
    }
    commit = previewCommit;
  } else {
    const resolved = deps.resolveRef(ref);
    if (resolved === null || !FULL_SHA.test(resolved)) {
      throw new Error(`Could not resolve "${ref}" to a commit in this repository`);
    }
    commit = resolved;
  }

  if (!deps.onMain(commit)) {
    throw new Error(`Commit ${commit} is not reachable from origin/main`);
  }

  if (!(await deps.verifyPassed(commit))) {
    throw new Error(`Commit ${commit} has not passed CI ${CHECK} with its release archive built`);
  }

  if (input.action === "deploy" && !input.skipPreviewCheck) {
    if (previewCommit === null) {
      throw new Error(
        `Cannot read live commit from preview (${input.previewOrigin}/version.json); wait for preview or enable skip_preview_check for emergencies`,
      );
    }
    if (!deps.contains(previewCommit, commit)) {
      throw new Error(
        `Commit ${commit} is not yet verified on preview (${input.previewOrigin} is at ${previewCommit}); wait for preview deploy or enable skip_preview_check`,
      );
    }
  }

  if (liveCommit !== null && liveCommit === commit) {
    throw new Error(`Commit ${commit} is already live on ${input.prodOrigin}`);
  }

  const ciRunId = input.action === "deploy" ? await deps.releaseRunId(commit).catch(() => null) : null;

  return {
    action: input.action,
    mode: input.action === "deploy" ? "deploy" : "commit",
    commit,
    shortSha: commit.slice(0, 12),
    subject: deps.subject(commit),
    previewCommit,
    liveCommit,
    previewChecked: input.action === "deploy" && !input.skipPreviewCheck,
    ciRunId,
  };
}

export function formatPlanSummary(plan: ProductionPlan, repo?: string): string {
  const short = (sha: string | null): string => (sha ? `\`${sha.slice(0, 12)}\`` : "_unknown_");
  const lines = [
    `## Production ${plan.action} plan`,
    "",
    "| Field | Value |",
    "|---|---|",
    `| Action | \`${plan.action}\` (\`${plan.mode}\`) |`,
    `| Target | ${plan.commit ? `\`${plan.shortSha}\` (\`${plan.commit}\`)` : "`/srv/pol-previous`"} |`,
    `| Subject | ${plan.subject.replace(/\|/g, "\\|")} |`,
    `| Current production | ${short(plan.liveCommit)} |`,
    `| Current preview | ${short(plan.previewCommit)} |`,
    `| Preview gate | ${plan.action === "deploy" ? (plan.previewChecked ? "verified on preview" : "skipped (emergency)") : "n/a (rollback)"} |`,
    ...(plan.action === "deploy"
      ? [
          `| Build artifact | ${plan.ciRunId !== null ? `promote CI run \`#${plan.ciRunId}\`` : "build from source (artifact unavailable)"} |`,
        ]
      : []),
  ];
  if (repo && plan.liveCommit && plan.commit && plan.liveCommit !== plan.commit) {
    lines.push(
      `| Diff | [Compare ${plan.liveCommit.slice(0, 12)}...${plan.shortSha}](https://github.com/${repo}/compare/${plan.liveCommit}...${plan.commit}) |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function formatOutputs(plan: ProductionPlan): string {
  return [
    `action=${plan.action}`,
    `mode=${plan.mode}`,
    `commit=${plan.commit}`,
    `short_sha=${plan.shortSha}`,
    `live_commit=${plan.liveCommit ?? ""}`,
    `preview_commit=${plan.previewCommit ?? ""}`,
    `ci_run_id=${plan.ciRunId === null ? "" : String(plan.ciRunId)}`,
  ].join("\n");
}

function git(...args: string[]): { status: number | null; stdout: string } {
  const result = spawnSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { status: result.status, stdout: result.stdout.trim() };
}

async function getGithubJson<T>(path: string): Promise<T> {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const res = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub GET ${path} returned ${res.status}`);
  return (await res.json()) as T;
}

function liveDeps(): GateDeps {
  return {
    resolveRef(ref) {
      if (ref === "" || ref.startsWith("-")) return null;
      const { status, stdout } = git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
      return status === 0 && FULL_SHA.test(stdout) ? stdout : null;
    },
    onMain(commit) {
      if (!FULL_SHA.test(commit)) return false;
      return git("merge-base", "--is-ancestor", commit, "origin/main").status === 0;
    },
    contains(newer, older) {
      if (!FULL_SHA.test(newer) || !FULL_SHA.test(older)) return false;
      return git("merge-base", "--is-ancestor", older, newer).status === 0;
    },
    subject(commit) {
      const { status, stdout } = git("log", "-1", "--format=%s", commit);
      return status === 0 && stdout !== "" ? stdout : commit;
    },
    async verifyPassed(commit) {
      const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
      if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) {
        throw new Error("Missing GitHub Actions API configuration");
      }
      return mainPassed(commit, getGithubJson);
    },
    async siteVersion(origin) {
      try {
        const res = await fetch(`${origin}/version.json`, {
          headers: { "cache-control": "no-cache" },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status !== 200) return null;
        const parsed = parseVersion(await res.text());
        return parsed ? parsed.commit : null;
      } catch {
        return null;
      }
    },
    async releaseRunId(commit) {
      const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
      if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) return null;
      return findReleaseRunId(commit, getGithubJson);
    },
  };
}

function parseAction(raw: string | undefined): Action {
  if (raw === "deploy" || raw === "rollback") return raw;
  throw new Error(`Invalid action "${raw ?? ""}"; expected "deploy" or "rollback"`);
}

if (import.meta.main) {
  const action = parseAction(process.env.PROD_ACTION ?? "deploy");
  const ref = process.env.PROD_REF ?? "";
  const skipPreviewCheck = process.env.PROD_SKIP_PREVIEW === "true";
  const previewOrigin = process.env.PREVIEW_ORIGIN || DEFAULT_PREVIEW_ORIGIN;
  const prodOrigin = process.env.PROD_ORIGIN || DEFAULT_PROD_ORIGIN;

  const plan = await planProduction({ action, ref, skipPreviewCheck, previewOrigin, prodOrigin }, liveDeps());
  const summary = formatPlanSummary(plan, process.env.GITHUB_REPOSITORY);
  console.log(summary);

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${formatOutputs(plan)}\n`);
  }
}

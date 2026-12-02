import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { CHECK } from "./ci-verified.ts";
import { FULL_SHA, parse as parseVersion } from "./version.ts";

/** Supported production workflow actions. */
export type Action = "deploy" | "rollback";

/** Execution strategy resolved by the production gate. */
export type Mode = "deploy" | "previous" | "commit";

/** Inputs supplied to the production deployment gate. */
export interface GateInput {
  readonly action: Action;
  readonly ref: string;
  readonly skipPreviewCheck: boolean;
  readonly previewOrigin: string;
  readonly prodOrigin: string;
}

/** External git, GitHub, and HTTP queries required by the production gate. */
export interface GateDeps {
  resolveRef(ref: string): string | null;
  onMain(commit: string): boolean;
  contains(newer: string, older: string): boolean;
  subject(commit: string): string;
  verifyPassed(commit: string): Promise<boolean>;
  siteVersion(origin: string): Promise<string | null>;
}

/** Validated deployment or rollback plan ready for approval and execution. */
export interface ProductionPlan {
  readonly action: Action;
  readonly mode: Mode;
  readonly commit: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly previewCommit: string | null;
  readonly liveCommit: string | null;
  readonly previewChecked: boolean;
}

const DEFAULT_PREVIEW_ORIGIN = "https://polis.exe.xyz";
const DEFAULT_PROD_ORIGIN = "https://zuchiangmai.com";

/** Validate inputs and resolve the target commit for production deployment or rollback. */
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
    throw new Error(`Commit ${commit} has not passed CI ${CHECK}`);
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

  return {
    action: input.action,
    mode: input.action === "deploy" ? "deploy" : "commit",
    commit,
    shortSha: commit.slice(0, 12),
    subject: deps.subject(commit),
    previewCommit,
    liveCommit,
    previewChecked: input.action === "deploy" && !input.skipPreviewCheck,
  };
}

/** Render a human-readable Markdown summary for the GitHub Actions approval view. */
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
  ];
  if (repo && plan.liveCommit && plan.commit && plan.liveCommit !== plan.commit) {
    lines.push(
      `| Diff | [Compare ${plan.liveCommit.slice(0, 12)}...${plan.shortSha}](https://github.com/${repo}/compare/${plan.liveCommit}...${plan.commit}) |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Format key-value pairs for GITHUB_OUTPUT. */
export function formatOutputs(plan: ProductionPlan): string {
  return [
    `action=${plan.action}`,
    `mode=${plan.mode}`,
    `commit=${plan.commit}`,
    `short_sha=${plan.shortSha}`,
    `live_commit=${plan.liveCommit ?? ""}`,
    `preview_commit=${plan.previewCommit ?? ""}`,
  ].join("\n");
}

function git(...args: string[]): { status: number | null; stdout: string } {
  const result = spawnSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { status: result.status, stdout: result.stdout.trim() };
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
      const res = await fetch(
        `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/commits/${commit}/check-runs?check_name=${CHECK}&per_page=100`,
        {
          headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!res.ok) throw new Error(`GitHub check-runs API returned ${res.status}`);
      const data = (await res.json()) as { check_runs?: readonly { name?: string; conclusion?: string | null }[] };
      return (data.check_runs ?? []).some((run) => run.name === CHECK && run.conclusion === "success");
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

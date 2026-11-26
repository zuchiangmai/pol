// Whether a commit pushed to main is, file for file, what its pull request's head was when that head passed Verify.
// CI asks before it verifies a push (.github/workflows/ci.yml): a squash merge of a pull request that was not behind
// main has the head's own tree, so the gates and the tests would run a second time on the same files. A commit pushed
// straight to main, or merged while its branch was behind, has no such head and is verified in full.
//
// Run by CI: node scripts/ci-verified.ts <commit>   prints `verified=true` or `verified=false` for $GITHUB_OUTPUT.
// It never fails the run: when it cannot tell, the answer is false and CI verifies.
import { spawnSync } from "node:child_process";

/** The check a pull request's head must have passed: the name of the job that sums up the others in ci.yml. */
export const CHECK = "Verify";

export interface Pull {
  readonly number: number;
  /** The head the pull request was merged at. */
  readonly head: string;
}

export interface Asked {
  /** The merged pull requests whose merge commit is this commit. */
  pulls(commit: string): Promise<readonly Pull[]>;
  /** Whether that head's `Verify` check ended in success. */
  passed(head: string): Promise<boolean>;
  /** The commit's tree, or nothing when the commit is not in this checkout and cannot be fetched. */
  tree(commit: string): string | undefined;
}

/** The pull request whose verified head has this commit's tree, if there is one. */
export async function verifiedOnPull(commit: string, asked: Asked): Promise<number | undefined> {
  const tree = asked.tree(commit);
  if (tree === undefined) return undefined;
  for (const pull of await asked.pulls(commit)) {
    if (asked.tree(pull.head) === tree && (await asked.passed(pull.head))) return pull.number;
  }
  return undefined;
}

const FULL_SHA = /^[0-9a-f]{40}$/;

async function api<T>(path: string): Promise<T> {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) throw new Error("Missing GitHub Actions API configuration");
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub GET ${path} returned ${response.status}`);
  return (await response.json()) as T;
}

function git(...args: string[]): string | undefined {
  const result = spawnSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

const github: Asked = {
  async pulls(commit) {
    const found = await api<{ number: number; merged_at: string | null; merge_commit_sha: string | null; head: { sha: string } }[]>(
      `/commits/${commit}/pulls`,
    );
    return found
      .filter((pull) => pull.merged_at !== null && pull.merge_commit_sha === commit && FULL_SHA.test(pull.head.sha))
      .map((pull) => ({ number: pull.number, head: pull.head.sha }));
  },
  async passed(head) {
    const { check_runs } = await api<{ check_runs: { name: string; conclusion: string | null }[] }>(
      `/commits/${head}/check-runs?check_name=${CHECK}&per_page=100`,
    );
    return check_runs.some((run) => run.name === CHECK && run.conclusion === "success");
  },
  tree(commit) {
    if (!FULL_SHA.test(commit)) return undefined;
    // A merged pull request's head is kept by GitHub and can be fetched by its SHA once its branch is gone.
    if (git("cat-file", "-e", `${commit}^{commit}`) === undefined) git("fetch", "--quiet", "--no-tags", "origin", commit);
    return git("rev-parse", "--verify", "--quiet", `${commit}^{tree}`);
  },
};

if (import.meta.main) {
  const [, , commit] = process.argv;
  let pull: number | undefined;
  try {
    if (!commit) throw new Error("Usage: node scripts/ci-verified.ts <commit>");
    pull = await verifiedOnPull(commit, github);
  } catch (err) {
    console.error(`Could not tell, so CI verifies: ${err instanceof Error ? err.message : String(err)}`);
  }
  console.error(pull === undefined ? "No verified pull request head has this tree." : `This tree passed ${CHECK} as the head of #${pull}.`);
  console.log(`verified=${pull !== undefined}`);
}

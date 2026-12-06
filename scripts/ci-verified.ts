import { spawnSync } from "node:child_process";

export const CHECK = "Verify";

export interface Pull {
  readonly number: number;
  readonly head: string;
}

export interface Asked {
  pulls(commit: string): Promise<readonly Pull[]>;
  passed(head: string): Promise<boolean>;
  tree(commit: string): string | undefined;
}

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

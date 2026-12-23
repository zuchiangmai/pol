import { spawnSync } from "node:child_process";
import { inflateRawSync } from "node:zlib";

export const CHECK = "Verify";
export const WORKFLOW_FILE = ".github/workflows/ci.yml";

const FULL_SHA = /^[0-9a-f]{40}$/;
const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_RUNS_TO_CHECK = 5;
const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

export interface Pull {
  readonly number: number;
  readonly head: string;
}

export interface ParsedManifest {
  readonly head: string;
  readonly tree: string;
}

export interface VerifiedRunManifest extends ParsedManifest {
  readonly runId?: number | undefined;
}

export interface VerifiedMatch {
  readonly pull: number;
  readonly runId?: number | undefined;
}

export interface Asked {
  pulls(commit: string): Promise<readonly Pull[]>;
  tree(commit: string): Promise<string | undefined> | string | undefined;
  verifiedManifests(head: string): Promise<readonly VerifiedRunManifest[]>;
}

export interface WorkflowRunItem {
  readonly id: number;
  readonly head_sha: string;
  readonly event: string;
  readonly status: string | null;
  readonly conclusion: string | null;
  readonly path?: string;
  readonly check_suite_id?: number;
}

export interface GithubClient {
  getJson<T>(path: string): Promise<T>;
  downloadArtifactZip(artifactId: number): Promise<Buffer | undefined>;
  gitTree?(commit: string): string | undefined;
}

export function extractZipEntry(zip: Buffer, entryName: string): Buffer | undefined {
  if (zip.length < 22) return undefined;
  const minEocd = Math.max(0, zip.length - 65_557);
  let eocd = -1;
  for (let i = zip.length - 22; i >= minEocd; i--) {
    if (zip.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return undefined;
  const entryCount = zip.readUInt16LE(eocd + 10);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  if (cdOffset > zip.length) return undefined;

  let offset = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== CD_SIG) return undefined;
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLen = zip.readUInt16LE(offset + 28);
    const extraLen = zip.readUInt16LE(offset + 30);
    const commentLen = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const nameEnd = offset + 46 + nameLen;
    if (nameEnd > zip.length) return undefined;
    const name = zip.toString("utf8", offset + 46, nameEnd).replace(/^\.?\//, "");
    offset = nameEnd + extraLen + commentLen;
    if (name !== entryName) continue;
    if (localOffset + 30 > zip.length || zip.readUInt32LE(localOffset) !== LFH_SIG) return undefined;
    const localNameLen = zip.readUInt16LE(localOffset + 26);
    const localExtraLen = zip.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zip.length) return undefined;
    const slice = zip.subarray(dataStart, dataEnd);
    if (method === 0) return slice.length <= MAX_ARTIFACT_BYTES ? Buffer.from(slice) : undefined;
    if (method === 8) {
      try {
        return inflateRawSync(slice, { maxOutputLength: MAX_ARTIFACT_BYTES });
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  return undefined;
}

export function parseVerifiedManifest(raw: string): ParsedManifest | undefined {
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; head?: unknown; tree?: unknown };
    if (parsed.version !== 1) return undefined;
    if (typeof parsed.head !== "string" || !FULL_SHA.test(parsed.head)) return undefined;
    if (typeof parsed.tree !== "string" || !FULL_SHA.test(parsed.tree)) return undefined;
    return { head: parsed.head, tree: parsed.tree };
  } catch {
    return undefined;
  }
}

export async function verifiedOnPull(commit: string, asked: Asked): Promise<VerifiedMatch | undefined> {
  const tree = await asked.tree(commit);
  if (tree === undefined) return undefined;
  for (const pull of await asked.pulls(commit)) {
    const manifests = await asked.verifiedManifests(pull.head);
    const hit = manifests.find((m) => m.head === pull.head && m.tree === tree);
    if (hit) return { pull: pull.number, ...(hit.runId !== undefined ? { runId: hit.runId } : {}) };
  }
  return undefined;
}

function apiConfig(): { readonly url: string; readonly repo: string; readonly token: string } {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) throw new Error("Missing GitHub Actions API configuration");
  return { url: GITHUB_API_URL, repo: GITHUB_REPOSITORY, token: GITHUB_TOKEN };
}

async function api<T>(path: string): Promise<T> {
  const { url, repo, token } = apiConfig();
  const response = await fetch(`${url}/repos/${repo}${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub GET ${path} returned ${response.status}`);
  return (await response.json()) as T;
}

async function downloadArtifactZip(artifactId: number): Promise<Buffer | undefined> {
  const { url, repo, token } = apiConfig();
  const initial = await fetch(`${url}/repos/${repo}/actions/artifacts/${artifactId}/zip`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  let target = initial;
  if (initial.status >= 300 && initial.status < 400) {
    const location = initial.headers.get("location");
    if (!location) return undefined;
    target = await fetch(location, { signal: AbortSignal.timeout(30_000) });
  }
  if (!target.ok) return undefined;
  const contentLength = Number(target.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_ARTIFACT_BYTES) return undefined;
  const bytes = Buffer.from(await target.arrayBuffer());
  return bytes.length <= MAX_ARTIFACT_BYTES ? bytes : undefined;
}

function git(...args: string[]): string | undefined {
  const result = spawnSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

export function createGithubAsked(client: GithubClient): Asked {
  return {
    async pulls(commit) {
      const found = await client.getJson<
        { number: number; merged_at: string | null; merge_commit_sha: string | null; head: { sha: string } }[]
      >(`/commits/${commit}/pulls`);
      return found
        .filter((pull) => pull.merged_at !== null && pull.merge_commit_sha === commit && FULL_SHA.test(pull.head.sha))
        .map((pull) => ({ number: pull.number, head: pull.head.sha }));
    },
    async tree(commit) {
      if (!FULL_SHA.test(commit)) return undefined;
      try {
        const data = await client.getJson<{ commit?: { tree?: { sha?: unknown } } }>(`/commits/${commit}`);
        const sha = data.commit?.tree?.sha;
        if (typeof sha === "string" && FULL_SHA.test(sha)) return sha;
      } catch {}
      const local = client.gitTree?.(commit);
      return local && FULL_SHA.test(local) ? local : undefined;
    },
    async verifiedManifests(head) {
      if (!FULL_SHA.test(head)) return [];
      const { workflow_runs } = await client.getJson<{ workflow_runs: WorkflowRunItem[] }>(
        `/actions/workflows/ci.yml/runs?head_sha=${head}&event=pull_request&status=completed&per_page=10`,
      );
      const passingRuns = workflow_runs
        .filter(
          (run) =>
            run.head_sha === head &&
            run.event === "pull_request" &&
            run.status === "completed" &&
            run.conclusion === "success" &&
            run.path === WORKFLOW_FILE &&
            typeof run.check_suite_id === "number",
        )
        .slice(0, MAX_RUNS_TO_CHECK);

      const manifests: VerifiedRunManifest[] = [];
      for (const run of passingRuns) {
        try {
          const { check_runs } = await client.getJson<{ check_runs: { name: string; conclusion: string | null }[] }>(
            `/check-suites/${run.check_suite_id}/check-runs?check_name=${CHECK}&per_page=100`,
          );
          if (!check_runs.some((c) => c.name === CHECK && c.conclusion === "success")) continue;
          const { artifacts } = await client.getJson<{ artifacts: { id: number; name: string; expired: boolean }[] }>(
            `/actions/runs/${run.id}/artifacts?per_page=100`,
          );
          const planName = `pol-test-plan-${run.id}`;
          const legacyName = `pol-test-digests-${run.id}`;
          const artifact =
            artifacts.find((a) => a.name === planName && !a.expired) ?? artifacts.find((a) => a.name === legacyName && !a.expired);
          if (!artifact) continue;
          const zip = await client.downloadArtifactZip(artifact.id);
          if (!zip) continue;
          const raw = extractZipEntry(zip, "test-digests.json") ?? extractZipEntry(zip, "plan/test-digests.json");
          if (!raw) continue;
          const manifest = parseVerifiedManifest(raw.toString("utf8"));
          if (manifest && manifest.head === head) manifests.push({ ...manifest, runId: run.id });
        } catch (err) {
          console.error(`Skipping run ${run.id} manifest check: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return manifests;
    },
  };
}

const github = createGithubAsked({
  getJson: api,
  downloadArtifactZip,
  gitTree: (commit) => git("rev-parse", "--verify", "--quiet", `${commit}^{tree}`),
});

if (import.meta.main) {
  const [, , commit] = process.argv;
  let match: VerifiedMatch | undefined;
  try {
    if (!commit) throw new Error("Usage: node scripts/ci-verified.ts <commit>");
    match = await verifiedOnPull(commit, github);
  } catch (err) {
    console.error(`Could not tell, so CI verifies: ${err instanceof Error ? err.message : String(err)}`);
  }
  console.error(
    match === undefined
      ? "No verified pull request has this tree."
      : `This tree passed ${CHECK} on #${match.pull}${match.runId !== undefined ? ` (run ${match.runId})` : ""}.`,
  );
  console.log(`verified=${match !== undefined}`);
  console.log(`verified_run_id=${match?.runId ?? ""}`);
}

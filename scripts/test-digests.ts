import {
  buildDigestManifestFromDigests,
  CACHE_SCHEMA,
  type DigestManifest,
  type ManifestMeta,
  validateManifestMeta,
} from "./test-cache.ts";
import { readRepo, TestInputs } from "./test-inputs.ts";

export function computeAllTestDigests(root: string): Map<string, string> {
  const inputs = new TestInputs(readRepo(root));
  return inputs.digests(`${CACHE_SCHEMA}\0${inputs.runner()}`);
}

export function buildDigestManifest(root: string, meta?: ManifestMeta): DigestManifest {
  validateManifestMeta(meta);
  return buildDigestManifestFromDigests(computeAllTestDigests(root), meta);
}

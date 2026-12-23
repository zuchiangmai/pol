import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { externalLockfileDigest, normalizeLockfileForDeps } from "./lockfile-digest.ts";

function buildSampleLockfile(overrides: {
  readonly healthVersion?: string;
  readonly webVersion?: string;
  readonly uiCityVersion?: string;
  readonly cordisVersion?: string;
  readonly linkVersion?: string;
  readonly healthDevDeps?: Readonly<Record<string, string>>;
  readonly healthDeps?: Readonly<Record<string, string>>;
  readonly healthPeerDeps?: Readonly<Record<string, string>>;
  readonly healthOptionalDeps?: Readonly<Record<string, string>>;
  readonly vitestVersion?: string;
  readonly vitestIntegrity?: string;
  readonly nestedExternalVersion?: string;
}): string {
  return JSON.stringify(
    {
      name: "pol",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": {
          name: "pol",
          workspaces: ["apps/*", "packages/*", "packages/client/*", "market/*", "vendor/*"],
          devDependencies: {
            vitest: "4.1.12",
          },
        },
        "apps/web": {
          name: "@pol/web",
          version: overrides.webVersion ?? "0.6.104",
          dependencies: {
            "@pol/zu": "*",
          },
        },
        "market/health": {
          name: "@pol-market/health",
          version: overrides.healthVersion ?? "0.1.48",
          ...(overrides.healthDeps ? { dependencies: overrides.healthDeps } : {}),
          devDependencies: overrides.healthDevDeps ?? {
            "@pol/app-kit": "*",
            react: "19.3.0",
          },
          ...(overrides.healthPeerDeps ? { peerDependencies: overrides.healthPeerDeps } : {}),
          ...(overrides.healthOptionalDeps ? { optionalDependencies: overrides.healthOptionalDeps } : {}),
        },
        "packages/client/ui-city": {
          name: "@pol/ui-city",
          version: overrides.uiCityVersion ?? "0.1.35",
        },
        "vendor/cordis": {
          name: "cordis",
          version: overrides.cordisVersion ?? "4.0.0-rc.15",
        },
        "node_modules/@pol-market/health": {
          resolved: "market/health",
          link: true,
          ...(overrides.linkVersion ? { version: overrides.linkVersion } : {}),
        },
        "node_modules/vitest": {
          version: overrides.vitestVersion ?? "4.1.12",
          resolved: "https://registry.npmjs.org/vitest/-/vitest-4.1.12.tgz",
          integrity: overrides.vitestIntegrity ?? "sha512-abc123",
        },
        "market/health/node_modules/fflate": {
          version: overrides.nestedExternalVersion ?? "0.8.3",
          resolved: "https://registry.npmjs.org/fflate/-/fflate-0.8.3.tgz",
          integrity: "sha512-nested",
        },
      },
    },
    null,
    2,
  );
}

describe("scripts/lockfile-digest", () => {
  it("produces an identical digest when only workspace self-versions change", () => {
    const before = buildSampleLockfile({ healthVersion: "0.1.48", webVersion: "0.6.104" });
    const after = buildSampleLockfile({
      healthVersion: "0.1.49",
      webVersion: "0.6.105",
      uiCityVersion: "0.1.36",
      cordisVersion: "4.0.0",
      linkVersion: "0.1.49",
    });

    expect(normalizeLockfileForDeps(after)).toBe(normalizeLockfileForDeps(before));
    const digest = externalLockfileDigest(before);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(externalLockfileDigest(after)).toBe(digest);
  });

  it("changes the digest when external dependencies or workspace dependency sections change", () => {
    const base = externalLockfileDigest(buildSampleLockfile({}));

    expect(externalLockfileDigest(buildSampleLockfile({ vitestVersion: "4.1.13" }))).not.toBe(base);
    expect(externalLockfileDigest(buildSampleLockfile({ vitestIntegrity: "sha512-different" }))).not.toBe(base);
    expect(externalLockfileDigest(buildSampleLockfile({ nestedExternalVersion: "0.8.4" }))).not.toBe(base);
    expect(
      externalLockfileDigest(
        buildSampleLockfile({
          healthDevDeps: {
            "@pol/app-kit": "*",
            "@pol/zu": "*",
            react: "19.3.0",
          },
        }),
      ),
    ).not.toBe(base);
    expect(externalLockfileDigest(buildSampleLockfile({ healthDeps: { fflate: "0.8.3" } }))).not.toBe(base);
    expect(externalLockfileDigest(buildSampleLockfile({ healthPeerDeps: { react: "^19.0.0" } }))).not.toBe(base);
    expect(externalLockfileDigest(buildSampleLockfile({ healthOptionalDeps: { fsevents: "^2.3.3" } }))).not.toBe(base);
  });

  it("falls back to raw sha256 on invalid or non-v3 JSON so corruption is never hidden", () => {
    const corruptA = "{corrupt-json-a";
    const corruptB = "{corrupt-json-b";
    expect(externalLockfileDigest(corruptA)).toBe(createHash("sha256").update(corruptA).digest("hex"));
    expect(externalLockfileDigest(corruptA)).not.toBe(externalLockfileDigest(corruptB));

    const missingPackagesA = '{"lockfileVersion":3}';
    const missingPackagesB = '{"lockfileVersion":2}';
    expect(externalLockfileDigest(missingPackagesA)).not.toBe(externalLockfileDigest(missingPackagesB));
  });

  it("prints the 64-char sha256 digest from CLI and handles the repository package-lock.json", () => {
    const repoRoot = join(import.meta.dirname, "..");
    const repoLock = readFileSync(join(repoRoot, "package-lock.json"), "utf8");
    const expected = externalLockfileDigest(repoLock);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);

    const tempDir = mkdtempSync(join(tmpdir(), "pol-lock-digest-"));
    try {
      const samplePath = join(tempDir, "package-lock.json");
      const sample = buildSampleLockfile({ healthVersion: "0.1.48" });
      writeFileSync(samplePath, sample);
      const cliOut = execFileSync(process.execPath, [join(import.meta.dirname, "lockfile-digest.ts"), samplePath], {
        encoding: "utf8",
      }).trim();
      expect(cliOut).toBe(externalLockfileDigest(sample));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

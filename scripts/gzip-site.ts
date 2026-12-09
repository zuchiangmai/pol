import { copyFileSync, existsSync, linkSync, readdirSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { constants, gzip } from "node:zlib";

export const COMPRESSED = /\.(?:js|mjs|css|json|webmanifest|svg|wasm)$/;

export interface GzipSiteResult {
  readonly linked: number;
  readonly compressed: number;
  readonly skipped: number;
}

const squeeze = promisify(gzip);

function isCrossLinkRefused(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return error.code === "EXDEV" || error.code === "EPERM" || error.code === "EACCES";
}

function linkOrCopy(source: string, target: string): void {
  try {
    linkSync(source, target);
  } catch (error) {
    if (!isCrossLinkRefused(error)) throw error;
    copyFileSync(source, target);
  }
}

function collectCompressibleFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const rel = relative(root, full);
    if (COMPRESSED.test(rel)) files.push(rel);
  }
  return files.sort();
}

function sameInode(a: string, b: string): boolean {
  if (!existsSync(a) || !existsSync(b)) return false;
  const statA = statSync(a);
  const statB = statSync(b);
  return statA.ino === statB.ino && statA.dev === statB.dev;
}

export async function gzipSite(siteDir: string, previousSiteDir?: string): Promise<GzipSiteResult> {
  const root = resolve(siteDir);
  const prevRoot = previousSiteDir !== undefined && existsSync(previousSiteDir) ? resolve(previousSiteDir) : undefined;
  const candidates = collectCompressibleFiles(root);

  let linked = 0;
  let compressed = 0;
  let skipped = 0;
  const pending: string[] = [];

  for (const rel of candidates) {
    const full = join(root, rel);
    const gz = `${full}.gz`;
    if (existsSync(gz)) {
      skipped += 1;
      continue;
    }
    if (prevRoot !== undefined) {
      const prevFile = join(prevRoot, rel);
      const prevGz = `${prevFile}.gz`;
      if (existsSync(prevGz) && sameInode(full, prevFile)) {
        linkOrCopy(prevGz, gz);
        linked += 1;
        continue;
      }
    }
    pending.push(full);
  }

  let cursor = 0;
  const workers = Math.min(pending.length, Math.max(4, availableParallelism()));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= pending.length) return;
        const file = pending[index];
        if (file === undefined) return;
        const body = await readFile(file);
        const packed = await squeeze(body, { level: constants.Z_BEST_COMPRESSION });
        if (packed.length < body.length) {
          await writeFile(`${file}.gz`, packed);
          compressed += 1;
        } else {
          skipped += 1;
        }
      }
    }),
  );

  return { linked, compressed, skipped };
}

if (import.meta.main) {
  const [, , site, previous] = process.argv;
  if (site === undefined) {
    console.error("usage: gzip-site.ts <site-dir> [previous-site-dir]");
    process.exit(2);
  }
  const result = await gzipSite(site, previous);
  console.log(`gzip-site: ${result.linked} linked, ${result.compressed} compressed, ${result.skipped} skipped`);
}

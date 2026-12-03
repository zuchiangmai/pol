import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { packLimit } from "../market/health/src/client/lib/ai/shared-limit.ts";

const OUT = join(import.meta.dirname, "../market/health/src/client/lib/ai/shared-limit-data.ts");

const write = (sealed: string) =>
  writeFileSync(
    OUT,
    `import type { LimitData } from "./shared-limit.ts";\n\nexport const LIMIT_DATA: LimitData | null = ${sealed};\n`,
  );

async function readKey(): Promise<string> {
  if (!process.stdin.isTTY) {
    let all = "";
    for await (const chunk of process.stdin) all += chunk;
    return all.trim();
  }
  process.stdout.write("Phala API key (not shown): ");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  const line = await new Promise<string>((done) => {
    let got = "";
    const on = (b: Buffer) => {
      for (const c of b.toString("utf8")) {
        if (c === "\u0003") process.exit(130);
        if (c === "\r" || c === "\n") {
          process.stdin.off("data", on);
          return done(got);
        }
        got = c === "\u007f" ? got.slice(0, -1) : got + c;
      }
    };
    process.stdin.on("data", on);
  });
  process.stdin.setRawMode(false);
  process.stdin.pause();
  process.stdout.write("\n");
  return line.trim();
}

if (process.argv.includes("--clear")) {
  write("null");
  console.log("no shared limit ships now");
} else {
  const key = await readKey();
  if (!/^sk-[\w-]{16,}$/.test(key)) {
    console.error("that does not look like a Phala API key (sk-...); nothing written");
    process.exit(1);
  }
  const s = await packLimit(key);
  write(`{\n  k: ${JSON.stringify(s.k)},\n  iv: ${JSON.stringify(s.iv)},\n  ct: ${JSON.stringify(s.ct)},\n}`);
  console.log(`sealed a ${key.length}-character key into ${OUT}`);
}

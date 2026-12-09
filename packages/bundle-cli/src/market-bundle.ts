import { readFileSync } from "node:fs";
import { MARKET_SHARED } from "@pol/app-kit/platform";
import { evaluateBundle } from "@pol/boot/sandbox";

export function loadCompiledMarketBundle(name: string, filePath: string): unknown {
  const code = readFileSync(filePath, "utf8");
  return evaluateBundle(name, code, { shared: MARKET_SHARED, print: () => {} });
}

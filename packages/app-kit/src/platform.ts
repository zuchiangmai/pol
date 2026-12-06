import * as contractRoot from "@pol/contract";
import {
  MARKET_SHARED as BASE_MARKET_SHARED,
  manifestOf as baseManifestOf,
  optionalOf as baseOptionalOf,
  type Manifest,
  manifestOfInWorker,
  optionalOfInWorker,
} from "@pol/contract/market";
import * as contractOutcome from "@pol/contract/outcome";
import * as appKitCommands from "./commands.ts";
import * as appKit from "./index.ts";
import * as appKitKinds from "./kinds/index.ts";
import * as appKitProjection from "./projection.ts";
import * as appKitSource from "./source.ts";
import * as appKitTable from "./table.ts";
import * as appKitTicket from "./ticket.ts";
import * as appKitTree from "./tree.ts";

export { manifestOfInWorker, optionalOfInWorker };

/** Full platform module table (`PLATFORM_MODULES`) injected into workshop dsh factories at runtime. */
export const PLATFORM_MODULES: Readonly<Record<string, unknown>> = Object.freeze({
  ...BASE_MARKET_SHARED,
  "@pol/contract": Object.freeze({ ...contractRoot }),
  "@pol/contract/outcome": Object.freeze({ ...contractOutcome }),
  "@pol/app-kit": Object.freeze({ ...appKit }),
  "@pol/app-kit/commands": Object.freeze({ ...appKitCommands }),
  "@pol/app-kit/kinds": Object.freeze({ ...appKitKinds }),
  "@pol/app-kit/projection": Object.freeze({ ...appKitProjection }),
  "@pol/app-kit/source": Object.freeze({ ...appKitSource }),
  "@pol/app-kit/table": Object.freeze({ ...appKitTable }),
  "@pol/app-kit/ticket": Object.freeze({ ...appKitTicket }),
  "@pol/app-kit/tree": Object.freeze({ ...appKitTree }),
});

/** Alias of `PLATFORM_MODULES` for workshop bundle evaluators. */
export const MARKET_SHARED: Readonly<Record<string, unknown>> = PLATFORM_MODULES;

/** Module specifiers externalized by `scripts/build-market.ts` and resolved via `PLATFORM_MODULES`. */
export const PLATFORM_SPECIFIERS: readonly string[] = Object.freeze(Object.keys(PLATFORM_MODULES));

/** Evaluates a workshop bundle with `PLATFORM_MODULES` and extracts its declared manifest. */
export function manifestOf(code: string): Manifest {
  return baseManifestOf(code, PLATFORM_MODULES);
}

/** Reads optional city services declared in a workshop bundle with `PLATFORM_MODULES`. */
export function optionalOf(code: string): readonly string[] {
  return baseOptionalOf(code, PLATFORM_MODULES);
}

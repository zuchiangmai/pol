// For 健康's own tests (kept on the owner's machine, not in git): an `os` that
// answers what 健康's view asks (types.ts), each member a test may give its own.
// Goes with this folder when 健康 is rewritten.

import type { ViewOs } from "./types.ts";

export function standInOs(over: Partial<ViewOs> = {}): ViewOs {
  return {
    me: () => ({ id: "did:zu:me", name: "me" }),
    toast: () => {},
    go: () => {},
    ...over,
  };
}

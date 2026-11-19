// The `os` 档案馆's V0.2 view files were typed against (sibian-os src/lib/os.d.ts, OsHandle): pol's ViewOs, with
// what V0.2's tidy asked of it besides. pol's shell signs no records, so a ViewOs has no `detach` (and tidy, finding
// none, hands nothing over); its keyNow knows no key yet.
import type { ViewOs } from "../../../os.ts";

export type OsHandle = Omit<ViewOs, "city"> & {
  readonly city: Omit<ViewOs["city"], "keyNow"> & { keyNow(kind: string, id?: string, maxAge?: number): Promise<{ on?: boolean } | null> };
  readonly card: () => unknown[];
  readonly detach?: (type: string, body: unknown) => Promise<unknown>;
};

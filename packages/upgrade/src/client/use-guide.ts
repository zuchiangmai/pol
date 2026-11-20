// The one place the guide follows its model (zumind 整理/2026-11-20-前端质量标准.md,
// rules 7 and 12): the snapshot is read here and handed down as props. Once the
// React layer gives views a source hook, this file is what changes.

import { useSyncExternalStore } from "react";
import type { GuideApi, GuideSnapshot } from "../guide.ts";

/**
 * The model's snapshot, drawn again whenever it changes. The upgrade itself goes on without the page: the shell has
 * the steps go on when the app starts, and they wake by themselves when the city is back in reach.
 */
export function useGuide(api: GuideApi): GuideSnapshot {
  return useSyncExternalStore(api.subscribe, api.getSnapshot);
}

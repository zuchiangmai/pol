import type { NamesSnapshot } from "@pol/ui/helpers";
import { hookOf } from "@pol/ui/testing";

export const testNames: NamesSnapshot = {
  of: (did, fallback) => fallback || did,
  handle: () => undefined,
  didOfHandle: () => undefined,
  known: () => [],
};

export const useTestNames = hookOf(testNames);

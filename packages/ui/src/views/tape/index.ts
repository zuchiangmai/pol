// 录制's view, V0.2's recorder.

import type { Views } from "../types.ts";

export const views: Views = {
  tape: { load: async () => (await import("./page.jsx")).TapePage },
};

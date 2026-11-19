// 档案馆's view, V0.2's archive.

import type { Views } from "../types.ts";

export const views: Views = {
  archive: { load: async () => (await import("./page.jsx")).ArchivePage },
};

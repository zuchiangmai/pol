// 播客's view, V0.2's page for the person's own show.

import type { Views } from "../types.ts";

export const views: Views = {
  podcast: { load: async () => (await import("./view.jsx")).PodcastPage },
};

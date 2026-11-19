// 大使馆's view, V0.2's embassy: the city's residents, invitations, offices and council. It leaves one place,
// embassy.today, for other apps to put a line into the coordinator's list for today.

import type { Views } from "../types.ts";

export const views: Views = {
  embassy: { places: ["embassy.today"], load: async () => (await import("./page.jsx")).EmbassyPage },
};

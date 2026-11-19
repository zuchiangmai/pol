// 大使馆's view, V0.2's embassy: the city's residents, invitations, offices and council. It leaves two places:
// embassy.today, for other apps to put a line into the coordinator's overview, and embassy.apps, where the workshop
// lists the city's apps (views/city-apps).

import type { Views } from "../types.ts";

export const views: Views = {
  embassy: { places: ["embassy.today", "embassy.apps"], load: async () => (await import("./page.jsx")).EmbassyPage },
};

// 园地's pages are its interface plugin's (market/garden/src/client): its page
// in `main`, and the visitor's page at /@name in the place shell.person. What
// is left here is the shell's sign that an app draws residents' pages: the
// shell draws that place only while a view that came with pol is shown into it
// (service.ts readers, which counts these views' entries), so 园地 shows
// "garden.read" and this entry, which draws nothing, stands in it. It goes
// when the shell asks the place itself whether anyone fills it.

import type { Views } from "../types.ts";

export const views: Views = {
  "garden.read": { slot: "shell.person", order: 0, load: async () => () => null },
};

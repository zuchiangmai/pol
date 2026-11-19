// 友人's view, V0.2's friends. A person's page leaves a place for other apps' views (friends.person).

import type { Views } from "../types.ts";

export const views: Views = {
  friends: { places: ["friends.person"], load: async () => (await import("./friends.tsx")).Friends },
};

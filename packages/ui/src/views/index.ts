// The views that came with pol, by the name an app shows one under
// (ctx.views.show). Each folder here is one app's: its index.ts names the
// app's views, so adding an app adds a folder and changes no other file.

import type { ViewEntry, Views } from "./types.ts";

const folders = import.meta.glob<{ readonly views: Views }>("./*/index.ts", { eager: true });

const all = new Map<string, ViewEntry>();
for (const [path, folder] of Object.entries(folders)) {
  for (const [name, entry] of Object.entries(folder.views)) {
    if (all.has(name)) throw new Error(`${path} names the view ${name}, which another folder names already`);
    all.set(name, entry);
  }
}

export const VIEWS: ReadonlyMap<string, ViewEntry> = all;

import { isModel } from "@pol/app-kit/source";
import type { Context } from "cordis";
import type { SearchName, WatchSearch } from "../model.ts";

const fields: Record<SearchName, readonly [string, ...string[]]> = {
  events: ["events", "world"],
  archive: ["archive", "blocks", "chans", "tapes"],
  who: ["board", "residents"],
  bulletin: ["board", "notices"],
  post: ["studio", "drafts", "posted"],
  demos: ["searchStatus", "revision"],
};

export function searchWatcher(ctx: Context): WatchSearch {
  return (name, notify) => {
    const service = `model.${name}`;
    const [key, ...keys] = fields[name];
    const binding = ctx.inject([service], (inner) => {
      const model = inner.get(service);
      if (!isModel(model)) return;
      const source = model.sources[key];
      if (!source) return;
      inner.effect(() => {
        let last: unknown[] | undefined;
        let busy = false;
        const read = () => {
          const snapshot = source.getSnapshot();
          if (!snapshot || typeof snapshot !== "object") return;
          const values = keys.map((k) => Reflect.get(snapshot, k));
          const changed = !last || values.some((v, i) => v !== last?.[i]);
          const syncing =
            ("syncing" in snapshot && snapshot.syncing === true) ||
            ("loadingTranscripts" in snapshot && snapshot.loadingTranscripts === true);
          if (!changed && busy === syncing) return;
          last = values;
          busy = syncing;
          notify(changed, syncing);
        };
        const off = source.subscribe(read);
        read();
        return off;
      }, "ui-city.search");
    });
    return () => {
      void binding.dispose();
    };
  };
}

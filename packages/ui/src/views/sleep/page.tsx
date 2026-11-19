// 睡眠's page: V0.2's view (view.jsx) given what V0.2's index.js gave it. The
// app (market/sleep) keeps the nights and the records; reading an export is
// the view's side, as in V0.2: a worker (import.worker.js) reads the file on
// this device, and the nights it finds are handed to the app with `keep`.
// V0.2's view links within itself by V0.2's paths (/sleep/city); such a link
// moves within the app here.

import type { SleepApi, SleepKind, SleepNight } from "@pol/app-kit/views/sleep";
import { type MouseEvent, type ReactNode, useEffect, useMemo } from "react";
import type { ViewOs } from "../../os.ts";
import { domain } from "../../v02/lib/i18n.js";
import type { ViewProps } from "../types.ts";
import { SleepView } from "./view.jsx";

const t = domain("sleep");

/** What V0.2's view was handed: the app's api, and the import that runs here. */
export interface SleepViewApi extends SleepApi {
  /** The import under way: how far it has read, 0 to 1. */
  job(): { readonly p: number } | null;
  importFile(file: File | undefined): void;
}

type Said = { readonly p: number } | { readonly err: string } | { readonly done: { readonly kind: SleepKind; readonly nights: SleepNight[] } };

interface Importer {
  readonly api: SleepViewApi;
  stop(): void;
}

/** V0.2's importFile (sibian-os src/apps/sleep/index.js), with the nights kept by the app. */
function importer(os: ViewOs, api: SleepApi): Importer {
  let job: { p: number } | null = null;
  let worker: Worker | undefined;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };

  function importFile(file: File | undefined): void {
    if (!file || job) return;
    job = { p: 0 };
    changed();
    const w = new Worker(new URL("./import.worker.js", import.meta.url), { type: "module" });
    worker = w;
    const end = (): void => {
      w.terminate();
      worker = undefined;
      job = null;
      changed();
    };
    w.onmessage = async ({ data }: MessageEvent<Said>) => {
      if ("p" in data) {
        job = { p: data.p };
        changed();
        return;
      }
      if ("err" in data) {
        end();
        os.toast(data.err === "nosleep" ? t("文件中没有睡眠数据") : data.err === "broken" ? t("文件已损坏，请重新导出") : t("无法识别此文件"), true);
        return;
      }
      let added = 0;
      try {
        added = await api.keep(data.done.kind, data.done.nights);
      } catch (e) {
        console.error(e);
        end();
        os.toast(t("存储空间不足"), true);
        return;
      }
      end();
      os.toast(added ? t("已导入 {n} 夜", { n: added }) : t("没有新数据"));
    };
    w.onerror = (e) => {
      console.error(e);
      end();
      os.toast(t("无法识别此文件"), true);
    };
    w.postMessage({ file });
  }

  return {
    api: {
      get me() {
        return api.me;
      },
      nights: () => api.nights(),
      loaded: () => api.loaded(),
      broken: () => api.broken(),
      meta: () => api.meta(),
      job: () => job,
      watch(listener) {
        listeners.add(listener);
        const off = api.watch(listener);
        return () => {
          listeners.delete(listener);
          off();
        };
      },
      feed: (city) => api.feed(city),
      keep: (kind, nights) => api.keep(kind, nights),
      wipe: () => api.wipe(),
      share: (span, day) => api.share(span, day),
      say: (share, text) => api.say(share, text),
      off: (item) => api.off(item),
      importFile,
    },
    stop: () => worker?.terminate(),
  };
}

/** A V0.2 link within the app (/sleep, /sleep/city, /sleep/s/…) moves within the app instead of loading a page. */
function within(os: ViewOs) {
  return (event: MouseEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest?.("a[href]");
    const href = link?.getAttribute("href") ?? "";
    if (!/^\/sleep(\/|$)/.test(href)) return;
    event.preventDefault();
    os.go(href.slice(1));
  };
}

export function SleepPage({ os, api, sub }: ViewProps<SleepApi>): ReactNode {
  const run = useMemo(() => importer(os, api), [os, api]);
  useEffect(() => () => run.stop(), [run]);
  const follow = useMemo(() => within(os), [os]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only passes on clicks on the view's own links
    // biome-ignore lint/a11y/useKeyWithClickEvents: links are followed by the keyboard as clicks
    <div style={{ display: "contents" }} onClick={follow}>
      <SleepView os={os} api={run.api} sub={sub} />
    </div>
  );
}

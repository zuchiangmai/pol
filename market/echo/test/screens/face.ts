// What 回声's page is handed in its tests, over the made-up data of data.ts:
// the model's source as the page reads it, the standard kit in 测试城, and the
// plugin's face with made-up actions that say what they were asked.

import { cell } from "@pol/app-kit";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { Echo, EchoPref } from "../../src/model.ts";
import * as data from "./data.ts";

/** What 回声 hands its page for `shape`, as the model's source holds it. */
export function echoOf(shape: data.Shape & { readonly elsewhere?: boolean } = {}): Echo {
  const s = data.echoOf(shape);
  const events = shape.elsewhere ? [...s.events, data.ELSEWHERE] : s.events;
  return {
    ...s,
    events,
    theatres: new Map([...s.theatres, ...(shape.elsewhere ? [[data.ELSEWHERE.id, data.theatreOf(data.ELSEWHERE, false)] as const] : [])]),
    details: new Map([...s.details].map(([id, d]) => [id, d.view])),
    service: s.service?.view ?? null,
  } as unknown as Echo;
}

/** The standard kit, as the page is given it in 测试城. */
export const kit = () =>
  standardKit({
    useApps: hookOf([{ id: "e", name: "echo", title: "回声", publisher: "pol", enabled: true }]),
    useName: ((did: string) => data.nameOf(did)) as ReturnType<typeof standardKit>["useName"],
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
  });

/** The plugin's face over `echo`: made-up actions that say what they were asked, a share card that is still being drawn. */
export function faceOf(echo: Echo, look: EchoPref["view"] = "wall", asked: unknown[][] = []) {
  const note =
    (name: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return answer;
    };
  return {
    useEcho: hookOf(cell(echo)),
    usePref: hookOf(cell<EchoPref>({ view: look, intro: false })),
    setPref: note("setPref"),
    setCat: note("setCat"),
    note: note("note"),
    keep: note("keep"),
    listen: note("listen"),
    stop: note("stop"),
    verdict: note("verdict"),
    suggest: note("suggest", []),
    addLink: note("addLink"),
    saveSettings: note("saveSettings"),
    shareCard: () => new Promise<string>(() => {}),
    keys: () => () => {},
  };
}

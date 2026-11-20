/* 睡眠的导入在这里跑：几百 MB 的导出边解压边读，不卡界面。文件只在这台设备上读，读出来的每一夜交回给页面，
   页面交给应用，应用加密了存在本机。规矩全在 lib/read.ts。
   收到 { file }；回 { p }（进度 0..1）、{ done: { kind, nights, samples } } 或者 { err: "unknown" | "broken" | "nosleep" } */

import type { Said } from "./importer.ts";
import { codeOf, readSleep } from "./lib/read.ts";

const say = (said: Said): void => postMessage(said);

addEventListener("message", (ev: MessageEvent<{ readonly file: Blob }>) => {
  let last = -1;
  const progress = (p: number): void => {
    const q = Math.floor(p * 100);
    if (q === last) return;
    last = q;
    say({ p: q / 100 });
  };
  readSleep(ev.data.file, progress).then(
    (done) => say({ done }),
    (e: unknown) => {
      console.error(e);
      say({ err: codeOf(e) ?? "unknown" });
    },
  );
});

/* 睡眠的导入在这里跑：几百 MB 的导出边解压边读，不卡界面。文件只在这台设备上读，读出来的每一夜交回给应用，
   应用加密了存进草稿区。规矩全在 lib/sleep-import.js。
   收到 { file }；回 { p }（进度 0..1）、{ done: { kind, nights, samples } } 或者 { err: "unknown" | "broken" | "nosleep" } */
import { readSleep } from "./lib/sleep-import.js";

self.onmessage = async (ev) => {
  let last = -1;
  const progress = (p) => { const q = Math.floor(p * 100); if (q !== last) { last = q; self.postMessage({ p: q / 100 }); } };
  try {
    self.postMessage({ done: await readSleep(ev.data.file, progress) });
  } catch (e) {
    console.error(e);
    self.postMessage({ err: e.code || "unknown" });
  }
};

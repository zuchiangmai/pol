// 录制's record type. A recording is one record, tape/take, and a few files
// (the audio, the transcript, its translations); the type is shared with
// 档案馆, which plays a take put into the archive, so it lives in @pol/app-kit
// (kinds/tape.ts). 录制 also writes
//   arc/item   a finished take put into the archive as a note; key: tape-<take key>.
// Standing is judged where records are read: a take counts only from a
// resident. A take the city keeps from V0.2 stands as V0.2 showed it.

export { type Take, Takes } from "@pol/app-kit";

/** A length of time as mm:ss; the minutes run past 59. */
export const mmss = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
};

/** Where a take is put in the archive. */
export const archiveKey = (takeKey: string): string => `tape-${takeKey}`;

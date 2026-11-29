export { type Take, Takes } from "@pol/app-kit";

/** A length of time as mm:ss; the minutes run past 59. */
export const mmss = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
};

/** Where a take is put in the archive. */
export const archiveKey = (takeKey: string): string => `tape-${takeKey}`;

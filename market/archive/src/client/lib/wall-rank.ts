/* Where each kind of cell stands on a wall: 档案馆's event and topic pages are one grid (decided 2026-11-26).
   Recordings and minutes take two cells and come before everything else; the rest follows in the order it was put in,
   newest first. lib/wall.ts sorts by this rank and keeps the order things were put in within one rank. */

/** What a cell is to the wall: the recording of the whole event, another recording, minutes, or anything else. */
export type WallRole = "whole" | "rec" | "minutes" | "plain";

/**
 * The rank of a role: a smaller number stands earlier on the wall. Cells of one rank keep the order they were put in.
 * The whole event's recording opens the wall, as the approved draft draws it; the minutes that tell what was said come
 * next; other recordings (one speaker, one part) after them; everything else last.
 */
const RANK: Readonly<Record<WallRole, number>> = { whole: 0, minutes: 1, rec: 2, plain: 3 };

export function wallRank(role: WallRole): number {
  return RANK[role];
}

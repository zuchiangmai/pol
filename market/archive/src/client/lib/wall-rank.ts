export type WallRole = "whole" | "rec" | "minutes" | "plain";

const RANK: Readonly<Record<WallRole, number>> = { whole: 0, minutes: 1, rec: 2, plain: 3 };

export function wallRank(role: WallRole): number {
  return RANK[role];
}

import { useEffect } from "react";
import { hushBells, startBells } from "../../room/bells.ts";

export function useChime(): () => void {
  useEffect(() => hushBells, []);
  return startBells;
}

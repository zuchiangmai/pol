/* 录制's page: V0.2's view (view.jsx), given the api V0.2's index.js gave it, made of what the app hands over
   (market/tape: the records) and what only the page can do (flows.js: the microphone, the recorder, Soniox). */
import { createElement, useEffect, useMemo } from "react";
import { flows } from "./flows.js";
import { TapeView } from "./view.jsx";

export function TapePage({ os, api, sub }) {
  const full = useMemo(() => flows(os, api), [os, api]);
  useEffect(() => () => full.close(), [full]);
  return createElement(TapeView, { os, api: full, sub });
}

/* 活动的视图：应用交来的 api（market/events）加上视图这一侧的纸（flows.js），交给 V0.2 的外壳（view.jsx）画。
   样式在这里挂上（V0.2 是 index.js 的 stylesheet） */
import { useMemo } from "react";
import { withFlows } from "./flows.js";
import { EventsView } from "./view.jsx";
import "./events.css";

export function EventsRoot({ os, api, sub, renderSlot }) {
  const full = useMemo(() => withFlows(os, api), [os, api]);
  return <EventsView os={os} api={full} sub={sub} renderSlot={renderSlot} />;
}

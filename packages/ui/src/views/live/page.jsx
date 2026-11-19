// What the shell draws for 现场: V0.2's LiveView and ReviewRow (view.jsx) given the api they were written
// against (flows.js adds the page's side to the app's room), and the two boxes V0.2 filled on the event page.
// A box another view leaves open is told the event by its owner, as V0.2's fills were: `sub`, else `id`.
import { createElement, useEffect, useMemo, useRef } from "react";
import { fillRecap, fillSays, follow, withFlows } from "./flows.js";
import { LiveView, ReviewRow } from "./view.jsx";
import "./live.css";

const useApi = (os, api) => useMemo(() => withFlows(os, api), [os, api]);
const eventOf = (props) => props.sub ?? props.id ?? "";

/** The app's own page; V0.2's links to /live/… inside it move within the app. */
export function LivePage(props) {
  const api = useApi(props.os, props.api);
  const box = useRef(null);
  useEffect(() => follow(props.os, box.current), [props.os]);
  return createElement("div", { ref: box, style: { display: "contents" } }, createElement(LiveView, { ...props, api }));
}

/** 策展's line for an event (curate.review). */
export function LiveReview(props) {
  const api = useApi(props.os, props.api);
  const box = useRef(null);
  useEffect(() => follow(props.os, box.current), [props.os]);
  return createElement("div", { ref: box, style: { display: "contents" } }, createElement(ReviewRow, { ...props, sub: eventOf(props), api }));
}

function Filled({ os, api, id, fill }) {
  const flows = useApi(os, api);
  const box = useRef(null);
  useEffect(() => (id ? fill(os, flows, box.current, id) : undefined), [os, flows, id]);
  return createElement("div", { ref: box });
}

/** The event page's 想法 (events.says): what the host writes before it starts. */
export const LiveSays = (props) => createElement(Filled, { os: props.os, api: props.api, id: eventOf(props), fill: fillSays });
/** The event page's 现场 (events.live): the recap once it has ended. */
export const LiveRecap = (props) => createElement(Filled, { os: props.os, api: props.api, id: eventOf(props), fill: fillRecap });

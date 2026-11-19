/* What Social Layer puts into other apps' pages, as V0.2's index.js handed each part to os.fill: the part from
   parts.jsx, given the host page's props and the api, here the app's (market/sola) with the sheets on top (flows.js). */
import { createElement as h } from "react";
import * as parts from "./parts.jsx";
import { useFlows } from "./flows.js";
import "./sola.css";
import "./auto.css";

const fill = (name) => {
  const C = parts[name];
  const Fill = (props) => h(C, { ...props, api: useFlows(props.os, props.api) });
  Fill.displayName = name;
  return Fill;
};

export const EventOut = fill("EventOut");
export const NewLine = fill("NewLine");
export const ReviewRows = fill("ReviewRows");
export const RowTag = fill("RowTag");
export const PlaceVenue = fill("PlaceVenue");
export const Section = fill("Section");
export const TodayRows = fill("TodayRows");

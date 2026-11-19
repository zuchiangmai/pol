/* 助手的整页。V0.2 用 os.view 给一个元素、自己往里画（flows.js 的 mountAide）；
   pol: this component gives it that element and takes it down when the page goes. */
import { createElement, useEffect, useRef } from "react";
import { mountAide } from "./flows.js";
import "./aide.css";

export function AidePage({ os, api }) {
  const box = useRef(null);
  useEffect(() => mountAide(box.current, os, api), [os, api]);
  return createElement("div", { ref: box, style: { display: "contents" } });
}

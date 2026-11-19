/* 在地传输的整页。V0.2 用 os.view 给一个元素、自己往里画（flows.js 的 mountLocal）；
   pol: this component gives it that element and takes it down when the page goes. */
import { createElement, useEffect, useRef } from "react";
import { mountLocal } from "./flows.js";
import "./local.css";

export function LocalPage({ os, api }) {
  const box = useRef(null);
  useEffect(() => mountLocal(box.current, os, api), [os, api]);
  return createElement("div", { ref: box, style: { display: "contents" } });
}

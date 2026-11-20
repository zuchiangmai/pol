/* What is left of V0.2's React helpers for its views: Raw, which the old 身份 section (views/identity) puts its
   ready-made SVG with. useTick, useFacts, Editable and later went once nothing called them. */
import { createElement } from "react";

/* 外面这层 span 不占布局（display: contents），里面的 SVG 照样吃得到 .sigil 之类的样式 */
export const Raw = ({ html, as = "span", ...rest }) => createElement(as, { style: { display: "contents" }, ...rest, dangerouslySetInnerHTML: { __html: html } });

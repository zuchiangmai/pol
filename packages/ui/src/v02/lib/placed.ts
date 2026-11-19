/* 这一块界面是放在别人页面里的一格（os.fill），还是应用自己的整页（os.view）。
   内核包应用的界面时写下（kernel/caps.js 的 live），lib/live.jsx 的 later 照它定代码没到的时候画什么：
   整页的等久了画「正在打开…」；放在别人页面里的一格不画，宿主的页面里不能冒出一块等待页和一个回桌面的键。 */
import { createContext } from "react";

export const Inline = createContext(false);

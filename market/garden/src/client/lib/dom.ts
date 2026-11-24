/* 编辑器在整页上听的几样（React 只管它画的那一格）：⌘Z 撤销、选中整块后的按键、选字（浮出工具条）、拖着选字越过一块、
   点别处收起菜单、引导跟着目标走。dsh 的组件不自己挂监听；这几样是编辑器离不开的页面事件，收在这里，组件经钩子用，
   挂上和撤下跟着组件。 */
import { type DependencyList, useEffect, useRef } from "react";

/** Calls `handler` for each `type` event on the document while the component is on the page. */
export function useDocument<K extends keyof DocumentEventMap>(
  type: K,
  handler: (event: DocumentEventMap[K]) => void,
  deps: DependencyList,
  capture = false,
): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const on = (event: DocumentEventMap[K]): void => latest.current(event);
    document.addEventListener(type, on, capture);
    return () => document.removeEventListener(type, on, capture);
  }, [type, capture, ...deps]);
}

/** Calls `handler` for each `type` event on `el` (one React does not give: beforeinput, as the browser sends it). */
export function useElement<K extends keyof HTMLElementEventMap>(
  el: { readonly current: HTMLElement | null },
  type: K,
  handler: (event: HTMLElementEventMap[K]) => void,
): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    const on = (event: HTMLElementEventMap[K]): void => latest.current(event);
    node.addEventListener(type, on);
    return () => node.removeEventListener(type, on);
  }, [el, type]);
}

/** Calls `measure` at every frame while `on`: what a target's place is when other content moves it. */
export function useFrames(on: boolean, measure: () => void, deps: DependencyList): void {
  const latest = useRef(measure);
  latest.current = measure;
  useEffect(() => {
    if (!on) return undefined;
    let frame = 0;
    const track = (): void => {
      latest.current();
      frame = requestAnimationFrame(track);
    };
    latest.current();
    frame = requestAnimationFrame(track);
    return () => cancelAnimationFrame(frame);
  }, [on, ...deps]);
}

/** Calls `measure` whenever the element's size changes. */
export function useResize(el: { readonly current: Element | null }, measure: () => void, deps: DependencyList): void {
  const latest = useRef(measure);
  latest.current = measure;
  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    latest.current();
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(node);
    return () => observer.disconnect();
  }, [el, ...deps]);
}

/** Calls `onChange` as `el` enters or leaves the viewport expanded by `rootMargin` (falls back to true without IntersectionObserver). */
export function useNear(el: { readonly current: Element | null }, rootMargin: string, onChange: (near: boolean) => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      latest.current(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const hit = entries.some((e) => e.isIntersecting);
        latest.current(hit);
      },
      { rootMargin },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [el, rootMargin]);
}

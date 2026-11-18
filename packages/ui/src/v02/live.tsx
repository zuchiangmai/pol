// From V0.2 (sibian-os src/lib/live.jsx): how its views follow what changes.

import { createElement, type ReactNode, useEffect, useState } from "react";
import type { ViewOs } from "./os.ts";

/**
 * Draws the view again when records of `patterns` change, the city changes,
 * or anything in `also` says so. Changes that come together make one redraw.
 */
export function useTick(
  os: ViewOs,
  patterns: readonly string[],
  { also = [] }: { also?: readonly ((changed: () => void) => () => void)[] } = {},
): number {
  const [tick, setTick] = useState(0);
  const key = patterns.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, `also` is read when the patterns change
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bump = (): void => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setTick((n) => n + 1);
      }, 16);
    };
    const stops = [os.onBatch(key === "" ? [] : key.split(" "), bump), os.city.on(bump), ...also.map((subscribe) => subscribe(bump))];
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [os, key]);
  return tick;
}

/** Markup the shell itself wrote (an icon), put in as it is. */
export function Raw({ html, as = "span" }: { html: string; as?: string }): ReactNode {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: the markup is a constant of this package, never a record's text
  return createElement(as, { style: { display: "contents" }, dangerouslySetInnerHTML: { __html: html } });
}

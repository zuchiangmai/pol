import { SpaceSchedulePanel as Panel } from "@pol/ui-kit/space-schedule";
import type { ComponentProps, ReactNode } from "react";
import { spaceRuleHint } from "./lib/space.ts";

/** The space's day as an event's form shows it: only the times taken, never what holds them, with the space's rule. */
export function SpaceSchedulePanel(props: Omit<ComponentProps<typeof Panel>, "anonymous" | "note">): ReactNode {
  return <Panel {...props} anonymous note={spaceRuleHint(props.t, props.space)} />;
}

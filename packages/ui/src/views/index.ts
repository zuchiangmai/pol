// The views that came with pol, by the name an app shows one under
// (ctx.slots.show). Each is V0.2's view of that app, given the app's own
// `api` and the few things a view asks of the shell (v02/os.ts).

import type { ReactNode } from "react";
import type { ViewOs } from "../v02/os.ts";
import { BulletinView } from "./bulletin.tsx";

/** A view is given the shell's `os`, the app's `api`, and `sub`: where in itself the app is. */
export type View = (props: { readonly os: ViewOs; readonly api: never; readonly sub?: string }) => ReactNode;

export const VIEWS: Readonly<Record<string, View>> = {
  bulletin: BulletinView as View,
};

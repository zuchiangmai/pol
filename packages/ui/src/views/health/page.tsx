// 健康's page: V0.2's view (view.tsx) given the shell's `os` and the app's
// `api` (market/health). Everything below the view stays on this device as in
// V0.2: the encrypted database and its worker, the lab-report reader, the
// imports and exports. The view is drawn again only when the os or the api is
// another one, so the database worker is not started twice.

import type { HealthApi } from "@pol/app-kit/views/health";
import type { ReactNode } from "react";
import type { ViewProps } from "../types.ts";
import "./health.css";
import { HealthView } from "./view.tsx";

export function HealthPage({ os, api, sub }: ViewProps<HealthApi>): ReactNode {
  return <HealthView os={os} api={api} sub={sub} />;
}

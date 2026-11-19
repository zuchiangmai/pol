// 健康服务台's page: V0.2's view (view.tsx) given the app's api. The app
// (market/health-desk) keeps the records and does the actions; scanning,
// sealing a submission to the person's key and the sheets are the page's
// side, as in V0.2.

import type { HealthDeskApi } from "@pol/app-kit/views/health-desk";
import type { ReactNode } from "react";
import type { ViewProps } from "../types.ts";
import "./desk.css";
import { DeskView } from "./view.tsx";

export function DeskPage({ os, api }: ViewProps<HealthDeskApi>): ReactNode {
  return <DeskView os={os} api={api} />;
}

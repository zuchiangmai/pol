/* 服务台连的后端（协议 4）：和健康同一个（@pol/app-kit/views/health-backend，按页面所在的网站选），开发构建也是它；
   本机联调可用 VITE_HEALTH_BACKEND 改。后端只回应它 CORS 名单里的来源。只在界面插件的 apply 里用（fetch 是浏览器的能力）。 */
import { HEALTH_BACKEND } from "@pol/app-kit/views/health-backend";
import type { Net } from "./desk.ts";

/** 后端地址（不带末尾斜线）；写坏的覆盖不算，用 PROD */
export function backendBase(env: Record<string, string | undefined> = import.meta.env): string {
  const raw = env.VITE_HEALTH_BACKEND?.trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (/^https?:$/.test(u.protocol)) return u.origin + u.pathname.replace(/\/+$/, "");
    } catch {
      /* 写坏的：用 PROD */
    }
  }
  return HEALTH_BACKEND;
}

export function backendNet(env: Record<string, string | undefined> = import.meta.env): Net {
  const base = backendBase(env);
  return { base, aud: new URL(base).host, fetch: (input, init) => fetch(input, init) };
}

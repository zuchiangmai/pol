/* 健康（用户版）的界面入口：第一次点开才 import（index.ts 里 later 载入）。
   这里才建真实的依赖（Worker、钥匙、收件循环）；界面本身在 app.tsx，依赖可以注入，所以能在 jsdom 里测。
   建依赖之前先看在什么环境里打开（env.ts）：在 App 内置的网页里就只显示「请在浏览器中打开」，不建依赖、不开库。 */
import type { HealthApi } from "@pol/app-kit/views/health";
import { useEffect, useMemo, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { HealthApp } from "./app.tsx";
import { createDeps, type Deps, type ViewOs } from "./deps.ts";
import { envOf } from "./env.ts";
import { InAppGate } from "./gate.tsx";

const t = domain("health");

const standalone = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) || (navigator as { standalone?: boolean }).standalone === true;

/** 复制：先用剪贴板接口，不行再用老办法（lib/ui.js） */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const { writeClip } = await import("../../v02/lib/ui.js");
    return !!(await writeClip(text));
  }
}

// pol: the app's api is handed in beside the os, and createDeps is made from both (deps.ts).
export function HealthView({ os, sub, api }: { os: Pick<ViewOs, "go" | "toast" | "me">; sub?: string; api: HealthApi }) {
  const env = useMemo(() => envOf(navigator.userAgent, { standalone: standalone(), search: location.search }), []);
  const [deps, setDeps] = useState<Deps | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is how 重试 asks for the wiring again
  useEffect(() => {
    if (env.kind === "inapp") return;
    /* 从我们自己的跳转链接进来的：把 via=escape 从地址栏拿掉，免得被复制到别处后跳过检查 */
    if (new URLSearchParams(location.search).has("via")) {
      const u = new URL(location.href);
      u.searchParams.delete("via");
      history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    }
    let live = true;
    setFailed(false);
    createDeps(os, api).then(
      (d) => live && setDeps(d),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [os, api, env, attempt]);
  if (env.kind === "inapp") return <InAppGate env={env} href={location.href} leave={(url) => location.assign(url)} copy={copyText} />;
  if (!deps)
    return (
      <div className="frame health">
        {failed ? (
          <div className="h-gate">
            <p className="h-note">{t("打开失败，请检查网络后重试")}</p>
            {/* 第一次失败先原地再试；再失败就整页刷新（有的浏览器会记住加载失败的模块） */}
            <Button onClick={() => (attempt ? location.reload() : setAttempt((n) => n + 1))}>{t("重试")}</Button>
          </div>
        ) : (
          <p className="h-note">{t("正在打开…")}</p>
        )}
      </div>
    );
  return <HealthApp os={deps.os} sub={sub ?? ""} deps={deps} />;
}

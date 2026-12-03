import { domain } from "@pol/locale/words";
import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { Deps } from "./deps.ts";
import { RowButton } from "./parts.tsx";

const t = domain("health");

/** The 更多 row for private AI: whether the person set a key, or the shared limit is in use. */
export function AiRow({ deps, dbReady }: { deps: Deps; dbReady: boolean }) {
  const [state, setState] = useState<"set" | "shared" | "unset" | null>(null);
  useEffect(() => {
    if (!dbReady) return;
    let live = true;
    void (async () => {
      const k = await deps.ai.key().catch(() => null);
      const shared = !k && (await deps.ai.hasShared().catch(() => false));
      if (live) setState(k ? "set" : shared ? "shared" : "unset");
    })();
    return () => {
      live = false;
    };
  }, [deps, dbReady]);
  const value = state === "set" ? t("已配置") : state === "shared" ? t("免费额度") : state === "unset" ? t("未配置") : undefined;
  return (
    <RowButton
      icon={<Sparkles />}
      label={t("报告识别与健康问答")}
      value={value}
      tone={state === "set" || state === "shared" ? "ok" : undefined}
      onClick={() => deps.shell.go("health/ai")}
    />
  );
}

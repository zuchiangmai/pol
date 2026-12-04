import { domain } from "@pol/locale/words";
import { MessageCircle } from "lucide-react";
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
  const value = state === "set" ? t("Set up") : state === "shared" ? t("Free quota") : state === "unset" ? t("Not set up") : undefined;
  return (
    <RowButton
      icon={<MessageCircle />}
      label={t("Report reading and health questions")}
      value={value}
      tone={state === "set" || state === "shared" ? "ok" : undefined}
      onClick={() => deps.shell.go("health/ai")}
    />
  );
}

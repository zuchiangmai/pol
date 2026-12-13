import type { EntryProps } from "@pol/ui";
import { type ReactNode, useEffect } from "react";
import { ClassicPage } from "./classic.tsx";
import type { DeskFace } from "./face.ts";

type AgentProps = EntryProps<"main", DeskFace, "desk.agent", "pol-shell">;

export function AgentPage(props: AgentProps): ReactNode {
  const { useApps, useCity, useMe, useLooks, usePanelInfo, activateApp, renderSlot } = props;
  const me = useMe((me) => me.did);
  const allowed = useCity((city) => city.loaded && city.closed === undefined && city.roles.includes("coordinator"));
  const installed = useApps((apps) => apps);
  const looks = useLooks((looks) => looks);
  const official = (name: string) => {
    const id = installed.find((app) => app.enabled && app.publisher === "pol" && app.name === name)?.id;
    return id && looks[id] && looks[id].error === undefined ? id : undefined;
  };
  const demos = official("demos");
  const events = official("events");
  const archive = official("archive");
  const apps = usePanelInfo((info) => new URLSearchParams(info.search).get("apps") === "1");
  const chat = Boolean(me && allowed && demos);
  useEffect(() => {
    if (!chat || apps || !demos) return;
    activateApp?.(demos);
    if (events) activateApp?.(events);
    if (archive) activateApp?.(archive);
  }, [activateApp, apps, archive, chat, demos, events]);
  if (!chat || apps) return <ClassicPage {...props} backToChat={chat} />;
  return renderSlot("desk.agent", { sub: "", home: true }, { entryKey: "demos", fallback: <ClassicPage {...props} /> });
}

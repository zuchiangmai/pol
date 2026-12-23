import type { DemosSnapshot } from "./model.ts";

function commandText(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:请(?:你)?|請(?:你)?|麻烦你|please\s+)\s*/iu, "")
    .replace(/[。.!！]$/u, "");
}

export function eventDraftRequest(message: string): boolean | undefined {
  const text = commandText(message);
  if (
    /^(?:(?:开启|開啟|打开|打開|启用|啟用|恢复|恢復)活[动動]自[动動]成稿|(?:enable|resume|start|turn on) automatic event drafts)$/iu.test(
      text,
    )
  )
    return true;
  if (/^(?:(?:暂停|暫停|停止|关闭|關閉|停用)活[动動]自[动動]成稿|(?:pause|disable|stop|turn off) automatic event drafts)$/iu.test(text))
    return false;
  return undefined;
}

export function privateWritingChat(snap: DemosSnapshot): boolean {
  const active = snap.active;
  return Boolean(
    snap.me &&
      snap.city &&
      snap.canManageCity &&
      !snap.cityClosed &&
      snap.scope === "self" &&
      snap.activeBot.scope === "self" &&
      (!active || (active.owner === snap.me && active.bot === snap.activeBot.id && active.scope === "self")),
  );
}

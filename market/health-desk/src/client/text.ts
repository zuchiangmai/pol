/* 错误码和几处共用的话。界面原文写简体（I18N.md）；t 是登记时 locale 给的那一个，由组件传进来。 */
import type { T } from "./face.ts";

/** 协议的错误码和本地码变成一句话；context 是同一个码在不同动作里的不同说法 */
export function failText(t: T, code: string, context = ""): string {
  switch (code) {
    case "network":
      return t("网络异常，请重试");
    case "server":
      return t("服务器回应异常");
    case "denied":
      return t("健康服务台更新后需要你重新允许签名，请在工坊的健康服务台页面授权");
    case "clock":
      return t("设备时间有误，请校正时间");
    case "auth":
      return t("无权限");
    case "unknown":
      return t("请顾客先在应用中打开身份码");
    case "slow":
      return t("操作过于频繁，请稍后重试");
    case "busy":
      if (context === "start") return t("已被占用或短码已用完");
      if (context === "room") return t("该房间已有人入住");
      return t("设备或房间已被占用");
    case "gone":
      if (context === "claim") return t("已被认领或已过期");
      return t("已结束或不存在");
    case "toobig":
      return t("结果过大，无法提交");
    case "qr":
      return t("此码无效");
    case "unconfigured":
      return t("未配置");
    default:
      return t("请求无效");
  }
}

/** 顾客的称呼：有备注用备注，没有是「顾客 ·· 后四码」 */
export const labelOf = (t: T, notes: Readonly<Record<string, string>>, uid: string): string =>
  notes[uid]?.trim() || t("顾客 ·· {tail}", { tail: uid.slice(-4) });

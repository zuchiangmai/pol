import { domain } from "@pol/locale/words";
import { failLabel } from "./ai-trust.tsx";
import type { AiFailCode } from "./lib/ai/protocol.ts";
import type { Failure } from "./ocr-flow.ts";

const t = domain("health");

const SAID: ReadonlySet<AiFailCode> = new Set(["auth", "quota", "rate", "shared", "network"]);

export const failText = (code: Failure, ai?: AiFailCode): string => {
  if (code === "ai_failed" && ai && SAID.has(ai)) return t("AI 识别没有完成，报告没有保存：{why}", { why: failLabel(ai) });
  switch (code) {
    case "cancelled":
      return "";
    case "dup":
      return t("这份化验单已经导入过");
    case "too_big":
      return t("文件太大，上限 40 MB");
    case "unsupported":
      return t("只支持图片和 PDF");
    case "unreadable":
      return t("无法读取这个文件");
    case "password":
      return t("此 PDF 设有密码，请移除密码后重新选择");
    case "load":
      return t("读取组件加载失败，请刷新页面后重试");
    case "empty":
      return t("没有识别到检验项目，请重拍，保持画面清晰、平整");
    case "unconfigured":
      return t("识别化验单需要先设置隐私 AI");
    case "save":
      return t("保存失败");
    case "ai_failed":
      return t("AI 识别没有完成，报告没有保存");
    default:
      return t("识别失败，请重试");
  }
};

/** Why the model could not name a saved report's rows, which then wait for the person on the review page. */
export const unnamedText = (ai: AiFailCode): string => t("AI 没能对应指标，请在核对页手动确认：{why}", { why: failLabel(ai) });

/* 上传网页那一份的提示词：交给 AI 工具的整段话，和能带着它打开的几样工具（V0.2 upload-prompt.ts）。 */
import type { T } from "../face.ts";

export const PROMPT_TOOLS = ["codex", "claude-desktop", "claude-terminal", "claude-web", "chatgpt", "gemini", "other"] as const;
export type PromptTool = (typeof PROMPT_TOOLS)[number];
export function promptTool(value: unknown): PromptTool {
  return PROMPT_TOOLS.find((tool) => tool === value) || "codex";
}

// Bound the encoded URI too: non-ASCII prompts grow substantially after encoding.
export const PROMPT_URL_MAX = 8000;
export function promptLaunch(tool: PromptTool, prompt: string): { url: string; copy: boolean } {
  const base = {
    codex: "codex://threads/new",
    "claude-desktop": "claude://code/new",
    "claude-terminal": "claude-cli://open",
    "claude-web": "https://claude.ai/new",
    chatgpt: "https://chatgpt.com/",
    gemini: "https://gemini.google.com/app",
    other: "",
  }[tool];
  if (tool === "gemini" || tool === "other") return { url: base, copy: true };
  const url = `${base}?${tool === "codex" ? "prompt" : "q"}=${encodeURIComponent(prompt)}`;
  return url.length > PROMPT_URL_MAX || (tool === "claude-terminal" && prompt.length > 5000)
    ? { url: base, copy: true }
    : { url, copy: false };
}

// Display, clipboard and prefill use the same complete text, without personal data.
export function uploadPrompt(t: T): string {
  return [
    t(
      "你是一位个人网站设计师和前端开发者。请与我协作，先讨论，不要立即写代码。只使用当前实际可访问的既往对话和我提供的资料，先总结事实与推断并邀请纠正。不编造履历、项目、赞誉或联系方式，不披露私人对话或未经同意公开的内容。",
    ),
    t(
      "每轮只问 2–3 个简短的必要问题，逐步了解用途、受众、可公开内容、风格与氛围、喜欢和不喜欢的设计，以及参考网站或截图。不确定风格时，给出 2–3 个具体方向供选择。根据真实资料组织简介、工作、项目、文章、经历和联系等栏目，无依据的栏目省略；避免通用简历、营销模板和装饰性卡片。",
    ),
    t("先总结页面结构和视觉方向，得到同意后再制作；根据反馈继续迭代，不擅自替用户决定尚未确认的内容。"),
    t(
      "交付实际文件，优先自包含的 index.html；否则交付根目录含 index.html 和全部资源的完整文件夹或 .zip 压缩包。使用框架时交付已构建的静态 dist 文件，不交付需要安装依赖的源码或启动服务的说明。文件和各级目录名仅用 ASCII 字母、数字、连字符、下划线和点，不含空格或中文，不以点开头；每段最多 100 个字符，含分隔符的完整路径最多 300 个字符。资源使用相对路径，不使用绝对路径、本机路径或固定域名。",
    ),
    t(
      "单个文件不超过 50 MiB，最多 2000 个文件；实际服务器的文件上限或剩余配额可能更低。支持静态 HTML、CSS、JavaScript、JSON、SVG，PNG/JPG/WebP/GIF/AVIF/ICO 图片，WOFF/WOFF2/TTF/OTF 字体，MP3/M4A/OGG/Opus/WAV 音频，MP4/WebM 视频和 PDF。不要交付 RAR、tar 等其他压缩包或 PHP、Python、Node 后端。",
    ),
    t(
      "页面在沙盒中运行：不使用 CDN、外部资源、外部 API、数据库、后端、登录、表单提交、cookies、localStorage、IndexedDB、service worker、浏览器扩展或本地文件系统。普通外部链接可以保留；联系方式使用文字或普通链接，不做无法工作的表单。使用 HTML、CSS 和直接加载的经典 JavaScript，避免相对 ESM、动态导入、动态资源路径和 fetch，以便上传前预览。优先单页和页内锚点，多页之间循环跳转的预览有限。",
    ),
    t(
      "交付前实际验证桌面和手机显示、无障碍、键盘操作、减少动态效果的偏好、链接、资源与运行时错误；未验证的部分如实说明。交付文件、文件夹或 .zip 压缩包，说明返回花园上传单个 HTML、整个文件夹或 .zip、检查预览后再确认发布，并列出尚未确认的事实。不要自动发布。",
    ),
    t("我的补充资料：我会在这段提示词后继续提供。"),
  ].join("\n\n");
}

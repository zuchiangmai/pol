import type { T } from "../store.ts";

const PROMPT_TOOLS = ["codex", "claude-desktop", "claude-terminal", "claude-web", "chatgpt", "gemini", "other"] as const;
export type PromptTool = (typeof PROMPT_TOOLS)[number];
export function promptTool(value: unknown): PromptTool {
  return PROMPT_TOOLS.find((tool) => tool === value) || "codex";
}

const PROMPT_URL_MAX = 8000;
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

export function uploadPrompt(t: T): string {
  return [
    t(
      "You are a personal website designer and front-end developer. Work with me: discuss first, and don’t write code right away. Use only earlier conversations you can actually access and information I give you. First summarize facts and guesses separately, and invite corrections. Don’t invent a biography, projects, praise or contact details, and don’t disclose private conversations or anything not cleared to be public.",
    ),
    t(
      "Ask only 2–3 short, necessary questions per round. Step by step, learn the purpose, audience, what can be public, style and mood, designs I like and dislike, and reference websites or screenshots. If the style is unclear, offer 2–3 concrete directions to choose from. Build sections like introduction, work, projects, writing, experience and contact from real information, and leave out sections with nothing to support them. Avoid generic resumes, marketing templates and decorative cards.",
    ),
    t(
      "Summarize the page structure and visual direction, and build only after I agree. Keep iterating on feedback; don’t decide unconfirmed content for me.",
    ),
    t(
      "Deliver real files, preferably a self-contained index.html; otherwise a complete folder or .zip file with index.html and all assets at the root. If you use a framework, deliver the built static dist files, not source code that needs dependencies installed or instructions for starting a server. Use only ASCII letters, digits, hyphens, underscores and dots in file and folder names, with no spaces, Chinese characters or leading dots. Each segment can be at most 100 characters, and the full path including separators at most 300. Use relative asset paths, never absolute paths, local machine paths or fixed domains.",
    ),
    t(
      "Each file can be at most 50 MB, with at most 2000 files; the server’s actual file limit or remaining storage may be lower. Supported: static HTML, CSS, JavaScript, JSON and SVG; PNG, JPG, WebP, GIF, AVIF and ICO images; WOFF, WOFF2, TTF and OTF fonts; MP3, M4A, OGG, Opus and WAV audio; MP4 and WebM video; and PDF. Don’t deliver other archives like RAR or tar, or PHP, Python or Node backends.",
    ),
    t(
      "The page runs in a sandbox: no CDN, external resources, external APIs, database, backend, login, form submission, cookies, localStorage, IndexedDB, service worker, browser extensions or local file system. Ordinary external links are fine. Show contact details as text or ordinary links, not forms that can’t work. Use HTML, CSS and directly loaded classic JavaScript; avoid relative ESM, dynamic imports, dynamic asset paths and fetch, so the page can be previewed before upload. Prefer a single page with in-page anchors; preview is limited for pages that link to each other in a loop.",
    ),
    t(
      "Before delivering, test desktop and mobile layout, accessibility, keyboard use, the reduced-motion preference, links, assets and runtime errors in practice; state honestly what you couldn’t test. Deliver the file, folder or .zip file, explain how to return to Garden to upload the single HTML file, the whole folder or the .zip, check the preview and then confirm publishing, and list facts not yet confirmed. Don’t publish automatically.",
    ),
    t("More information about me: I’ll provide it after this prompt."),
  ].join("\n\n");
}

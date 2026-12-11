/** Domain categories organizing capabilities and third-party providers across Embassy and Settings. */
export type ServiceCategory = "ai" | "voice" | "media" | "web" | "channels" | "infra";

/** Provider categories that hold external credentials or custom endpoints. */
export type ProviderCategory = "ai" | "voice" | "web" | "channels";

/** AI task slots modeled after Hermes main + auxiliary auto-chain routing. */
export type AiSlot = "main" | "fast" | "vision" | "writing" | "assistant" | "curation" | "operations";

/** Slots a coordinator may pin to a model. Unset slots follow Main (or the modality default). */
export const AI_DEDICATED_SLOTS = ["fast", "vision", "writing", "assistant", "curation", "operations"] as const;

/** One dedicated AI slot that is not Main. */
export type AiDedicatedSlot = (typeof AI_DEDICATED_SLOTS)[number];

/** Atomic sub-capabilities that composable AI profiles may request and Embassy may narrow. */
export type AiSubCapability = "records" | "blobs" | "vision" | "web" | "art" | "sandbox";

/** Ordered catalog of atomic sub-capabilities governed by capability profiles. */
export const AI_SUB_CAPABILITIES: readonly AiSubCapability[] = ["records", "blobs", "vision", "web", "art", "sandbox"];

/** Semantic city plugin domains readable via `query_plugin`. */
export type AiQueryablePlugin = "events" | "spaces" | "archive" | "bulletin" | "who" | "embassy" | "post" | "role" | "live";

/** Ordered catalog of semantic city plugin domains. */
export const AI_QUERYABLE_PLUGINS: readonly AiQueryablePlugin[] = [
  "events",
  "spaces",
  "archive",
  "bulletin",
  "who",
  "embassy",
  "post",
  "role",
  "live",
];

/** Minimum city standing required to invoke a capability profile on city-funded keys. */
export type AiAccessStanding = "resident" | "curator" | "coordinator";

/** Ordered standing levels from broadest to strictest. */
export const AI_ACCESS_STANDINGS: readonly AiAccessStanding[] = ["resident", "curator", "coordinator"];

/** Named composable AI capability profile identifiers. */
export type AiCapabilityProfileId = "writing" | "assistant" | "curation" | "operations";

/** Ordered capability profile identifiers. */
export const AI_CAPABILITY_PROFILE_IDS: readonly AiCapabilityProfileId[] = ["writing", "assistant", "curation", "operations"];

/** Built-in third-party provider identifiers managed in the unified provider vault. */
export type ProviderId =
  | "openrouter"
  | "deepseek"
  | "openai"
  | "anthropic"
  | "gemini"
  | "groq"
  | "zhipu"
  | "exe"
  | "soniox"
  | "elevenlabs"
  | "brave"
  | "tavily"
  | "exa"
  | "bocha"
  | "twitterapi"
  | "socialdata"
  | "justoneapi"
  | "tikhub"
  | "youtube"
  | "github"
  | "x"
  | "ins"
  | "fb"
  | "threads"
  | "neynar";

/** Built-in city capability identifiers surfaced in Embassy and Settings. */
export type CapabilityId = "ai" | "agent" | "stt" | "zutalk" | "art" | "echo" | "link" | "shot" | "geo" | "sola" | "social" | "live";

/** Metadata for one domain category. */
export interface CategoryMeta {
  readonly id: ServiceCategory;
  readonly title: string;
  readonly summary: string;
}

/** Ordered domain categories for capabilities and provider filtering. */
export const SERVICE_CATEGORIES: readonly CategoryMeta[] = [
  { id: "ai", title: "AI 与推理", summary: "多模型对话、结构化提取、翻译与视觉理解" },
  { id: "voice", title: "语音与音频", summary: "异步录音转写、实时多语字幕与语音合成" },
  { id: "media", title: "图像创作", summary: "活动纪念章与视觉配图生成" },
  { id: "web", title: "搜索与网页", summary: "联网搜索、多渠道社媒检索、链接卡片与网页截图" },
  { id: "channels", title: "社交与外部通道", summary: "社交平台发布凭据、组织账号与外部活动同步" },
  { id: "infra", title: "城邦实时设施", summary: "现场匿名盲签互动与本机内建实时服务" },
];

/** Provider filter categories shown in the third-party provider hub. */
export const PROVIDER_CATEGORIES: readonly CategoryMeta[] = SERVICE_CATEGORIES.filter(
  (c): c is CategoryMeta & { readonly id: ProviderCategory } => c.id === "ai" || c.id === "voice" || c.id === "web" || c.id === "channels",
);

/** Declarative credential field definition for a provider. */
export interface CredentialFieldMeta {
  readonly name: string;
  readonly label: string;
  readonly envName: string;
  readonly storeKey: string;
  readonly legacyKeys?: readonly string[];
  readonly optional?: boolean;
}

/** Protocol transport used when talking to a provider. */
export type ProviderTransport =
  | "openai-compatible"
  | "anthropic"
  | "gemini"
  | "soniox"
  | "whisper"
  | "elevenlabs"
  | "api-key"
  | "oauth-app";

/** Declarative entry in the unified provider registry. */
export interface ProviderMeta {
  readonly id: ProviderId;
  readonly label: string;
  readonly category: ProviderCategory;
  readonly transport: ProviderTransport;
  readonly summary: string;
  readonly defaultBase?: string;
  readonly models?: {
    readonly main?: readonly string[];
    readonly writing?: readonly string[];
    readonly fast?: readonly string[];
    readonly vision?: readonly string[];
    readonly art?: readonly string[];
    readonly stt?: readonly string[];
  };
  readonly fields: readonly CredentialFieldMeta[];
  readonly powers: readonly CapabilityId[];
  readonly probeSupported?: boolean;
}

function singleKeyField(
  id: string,
  envName: string,
  storeKey = id,
  legacyKeys: readonly string[] = [],
  label = "API Key",
): readonly CredentialFieldMeta[] {
  return [{ name: "key", label, envName, storeKey, ...(legacyKeys.length > 0 ? { legacyKeys } : {}) }];
}

/** Authoritative catalog of third-party providers across AI, voice, web discovery, and social OAuth apps. */
export const PROVIDER_CATALOG: readonly ProviderMeta[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    category: "ai",
    transport: "openai-compatible",
    summary: "多模型聚合网关，一把密钥同时支撑 AI 对话、视觉理解、纪念章生图与回声核验",
    defaultBase: "https://openrouter.ai/api/v1",
    models: {
      main: ["anthropic/claude-sonnet-4.6", "openai/gpt-5.4", "google/gemini-2.5-pro", "deepseek/deepseek-chat"],
      writing: ["anthropic/claude-opus-4.6", "anthropic/claude-sonnet-4.6", "openai/gpt-5.4", "google/gemini-2.5-pro"],
      fast: ["google/gemini-2.5-flash", "deepseek/deepseek-chat", "anthropic/claude-haiku-4.5"],
      vision: ["google/gemini-2.5-flash", "anthropic/claude-sonnet-4.6", "openai/gpt-5.4"],
      art: ["google/gemini-2.5-flash-image", "black-forest-labs/flux.2-pro"],
    },
    fields: singleKeyField("openrouter", "OPENROUTER_API_KEY", "openrouter"),
    powers: ["ai", "agent", "art", "echo", "zutalk"],
    probeSupported: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    category: "ai",
    transport: "openai-compatible",
    summary: "高性价比中英推理与快速批处理模型，支撑观点归纳、机翻补全、回声判定与 ZuTalk 翻译",
    defaultBase: "https://api.deepseek.com",
    models: {
      main: ["deepseek-chat", "deepseek-flash", "deepseek-reasoner"],
      writing: ["deepseek-reasoner", "deepseek-chat"],
      fast: ["deepseek-flash", "deepseek-chat"],
    },
    fields: singleKeyField("deepseek", "DEEPSEEK_API_KEY", "ai", ["deepseek", "echo.ai"]),
    powers: ["ai", "agent", "echo", "zutalk"],
    probeSupported: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    category: "ai",
    transport: "openai-compatible",
    summary: "官方 GPT 对话视觉模型、GPT-Image 生图与 Whisper 录音转写",
    defaultBase: "https://api.openai.com/v1",
    models: {
      main: ["gpt-5.4", "gpt-4.1", "o4-mini"],
      writing: ["gpt-5.4", "gpt-4.1"],
      fast: ["gpt-4.1-mini", "gpt-5.4-mini"],
      vision: ["gpt-5.4", "gpt-4.1"],
      art: ["gpt-image-1"],
      stt: ["gpt-4o-mini-transcribe", "whisper-1"],
    },
    fields: singleKeyField("openai", "OPENAI_API_KEY"),
    powers: ["ai", "agent", "art", "stt", "echo", "zutalk"],
    probeSupported: true,
  },
  {
    id: "anthropic",
    label: "Anthropic",
    category: "ai",
    transport: "anthropic",
    summary: "Claude 原生接口，适合深度文本总结、议题分析与多模态理解",
    defaultBase: "https://api.anthropic.com",
    models: {
      main: ["claude-sonnet-4-6", "claude-opus-4-6"],
      writing: ["claude-opus-4-6", "claude-sonnet-4-6"],
      fast: ["claude-haiku-4-5-20251001", "claude-sonnet-4-6"],
      vision: ["claude-sonnet-4-6", "claude-opus-4-6"],
    },
    fields: singleKeyField("anthropic", "ANTHROPIC_API_KEY"),
    powers: ["ai", "agent", "echo", "zutalk"],
    probeSupported: true,
  },
  {
    id: "gemini",
    label: "Google Gemini",
    category: "ai",
    transport: "openai-compatible",
    summary: "Gemini 长上下文、多模态视觉与低延迟批处理接口",
    defaultBase: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: {
      main: ["gemini-2.5-pro", "gemini-2.5-flash"],
      writing: ["gemini-2.5-pro", "gemini-2.5-flash"],
      fast: ["gemini-2.5-flash", "gemini-2.5-flash-lite"],
      vision: ["gemini-2.5-flash", "gemini-2.5-pro"],
    },
    fields: singleKeyField("gemini", "GEMINI_API_KEY"),
    powers: ["ai", "agent", "echo", "zutalk"],
    probeSupported: true,
  },
  {
    id: "groq",
    label: "Groq",
    category: "voice",
    transport: "openai-compatible",
    summary: "超低延迟 Whisper 录音转写与高速开源模型推理",
    defaultBase: "https://api.groq.com/openai/v1",
    models: {
      main: ["llama-3.3-70b-versatile"],
      fast: ["llama-3.1-8b-instant"],
      stt: ["whisper-large-v3-turbo", "whisper-large-v3"],
    },
    fields: singleKeyField("groq", "GROQ_API_KEY"),
    powers: ["stt", "ai", "agent"],
    probeSupported: true,
  },
  {
    id: "zhipu",
    label: "智谱 BigModel",
    category: "ai",
    transport: "openai-compatible",
    summary: "GLM 对话模型与搜狗微信/知乎网页检索源",
    defaultBase: "https://open.bigmodel.cn/api/paas/v4",
    models: {
      main: ["glm-4-plus", "glm-4-air"],
      fast: ["glm-4-flash", "glm-4-air"],
    },
    fields: singleKeyField("zhipu", "ZHIPU_API_KEY", "echo.zhipu", ["zhipu"]),
    powers: ["ai", "agent", "echo"],
    probeSupported: true,
  },
  {
    id: "exe",
    label: "exe.xyz",
    category: "ai",
    transport: "api-key",
    summary: "按会话拉起隔离云沙箱微虚拟机，支撑行政助手执行代码、文件处理与工作区存档点快照",
    defaultBase: "https://exe.dev",
    fields: singleKeyField("exe", "EXE_TOKEN", "exe", [], "API Token"),
    powers: ["agent"],
    probeSupported: true,
  },
  {
    id: "soniox",
    label: "Soniox",
    category: "voice",
    transport: "soniox",
    summary: "高精度多语种混合录音转写、说话人分离与 ZuTalk 实时字幕临时令牌签发",
    defaultBase: "https://api.soniox.com",
    models: {
      stt: ["stt-async-v5", "stt-async-v6"],
    },
    fields: singleKeyField("soniox", "SONIOX_API_KEY", "stt", ["soniox"]),
    powers: ["stt", "zutalk"],
    probeSupported: true,
  },
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    category: "voice",
    transport: "elevenlabs",
    summary: "多语种自然语音合成与播客配音储备凭据",
    defaultBase: "https://api.elevenlabs.io",
    fields: singleKeyField("elevenlabs", "ELEVENLABS_API_KEY"),
    powers: [],
    probeSupported: true,
  },
  {
    id: "brave",
    label: "Brave Search",
    category: "web",
    transport: "api-key",
    summary: "独立网页搜索索引，支撑回声海外网页提及与资讯检索",
    fields: singleKeyField("brave", "BRAVE_API_KEY", "echo.brave", ["brave"]),
    powers: ["echo"],
  },
  {
    id: "tavily",
    label: "Tavily",
    category: "web",
    transport: "api-key",
    summary: "面向 AI 的网页检索与正文摘要提取",
    fields: singleKeyField("tavily", "TAVILY_API_KEY", "echo.tavily", ["tavily"]),
    powers: ["echo"],
  },
  {
    id: "exa",
    label: "Exa",
    category: "web",
    transport: "api-key",
    summary: "语义化长文、博客与技术文章检索",
    fields: singleKeyField("exa", "EXA_API_KEY", "echo.exa", ["exa"]),
    powers: ["echo"],
  },
  {
    id: "bocha",
    label: "博查 Bocha",
    category: "web",
    transport: "api-key",
    summary: "中文全网与资讯时间窗网页检索",
    fields: singleKeyField("bocha", "BOCHA_API_KEY", "echo.bocha", ["bocha"]),
    powers: ["echo"],
  },
  {
    id: "twitterapi",
    label: "TwitterAPI.io",
    category: "web",
    transport: "api-key",
    summary: "X / Twitter 时间窗检索与推文互动快照首选源",
    fields: singleKeyField("twitterapi", "TWITTERAPI_KEY", "echo.twitterapi", ["twitterapi"]),
    powers: ["echo"],
  },
  {
    id: "socialdata",
    label: "SocialData",
    category: "web",
    transport: "api-key",
    summary: "X / Twitter 检索与推文互动备用源",
    fields: singleKeyField("socialdata", "SOCIALDATA_API_KEY", "echo.socialdata", ["socialdata"]),
    powers: ["echo"],
  },
  {
    id: "justoneapi",
    label: "JustOneAPI",
    category: "web",
    transport: "api-key",
    summary: "小红书、微信公众号、微博、B 站、抖音、知乎聚合检索源",
    fields: singleKeyField("justoneapi", "JUSTONEAPI_KEY", "echo.justoneapi", ["justoneapi"]),
    powers: ["echo"],
  },
  {
    id: "tikhub",
    label: "TikHub",
    category: "web",
    transport: "api-key",
    summary: "国内多社媒与 X 跨平台检索备用聚合源",
    fields: singleKeyField("tikhub", "TIKHUB_API_KEY", "echo.tikhub", ["tikhub"]),
    powers: ["echo"],
  },
  {
    id: "youtube",
    label: "YouTube Data",
    category: "web",
    transport: "api-key",
    summary: "YouTube 视频提及检索与播放互动快照",
    fields: singleKeyField("youtube", "YOUTUBE_API_KEY", "echo.youtube", ["youtube"]),
    powers: ["echo"],
  },
  {
    id: "github",
    label: "GitHub Token",
    category: "web",
    transport: "api-key",
    summary: "提升 GitHub 仓库、Issue 与讨论检索速率上限",
    defaultBase: "https://api.github.com",
    fields: singleKeyField("github", "GITHUB_TOKEN", "echo.github", ["github"], "Personal Access Token"),
    powers: ["echo"],
    probeSupported: true,
  },
  {
    id: "x",
    label: "X",
    category: "channels",
    transport: "oauth-app",
    summary: "居民与城邦绑定 X 账号、发连帖与定时排期所需的开发者应用凭据",
    fields: [
      { name: "clientId", label: "Client ID", envName: "X_CLIENT_ID", storeKey: "x.clientId" },
      { name: "clientSecret", label: "Client Secret", envName: "X_CLIENT_SECRET", storeKey: "x.clientSecret" },
    ],
    powers: ["social"],
  },
  {
    id: "ins",
    label: "Instagram",
    category: "channels",
    transport: "oauth-app",
    summary: "居民与城邦绑定 Instagram 专业号并发布图文所需的 Meta 应用凭据",
    fields: [
      { name: "configId", label: "统一登录配置编号 (Config ID)", envName: "INS_CONFIG_ID", storeKey: "ins.configId", optional: true },
      { name: "appId", label: "应用编号（留空复用 Facebook）", envName: "INS_APP_ID", storeKey: "ins.appId", optional: true },
      { name: "appSecret", label: "应用密钥（留空复用 Facebook）", envName: "INS_APP_SECRET", storeKey: "ins.appSecret", optional: true },
    ],
    powers: ["social"],
  },
  {
    id: "fb",
    label: "Facebook",
    category: "channels",
    transport: "oauth-app",
    summary: "居民与城邦绑定 Facebook 公共主页并发布帖子所需的 Meta 应用凭据",
    fields: [
      { name: "appId", label: "应用编号", envName: "FB_APP_ID", storeKey: "fb.appId" },
      { name: "appSecret", label: "应用密钥", envName: "FB_APP_SECRET", storeKey: "fb.appSecret" },
    ],
    powers: ["social"],
  },
  {
    id: "threads",
    label: "Threads",
    category: "channels",
    transport: "oauth-app",
    summary: "居民与城邦绑定 Threads 账号并发布帖子所需的 Threads 应用凭据",
    fields: [
      { name: "appId", label: "Threads 应用编号", envName: "THREADS_APP_ID", storeKey: "threads.appId" },
      { name: "appSecret", label: "Threads 应用密钥", envName: "THREADS_APP_SECRET", storeKey: "threads.appSecret" },
    ],
    powers: ["social"],
  },
  {
    id: "neynar",
    label: "Farcaster (Neynar)",
    category: "channels",
    transport: "api-key",
    summary: "一份 Neynar 密钥同时支撑 Farcaster 账号发帖与回声 Farcaster 频道检索",
    fields: singleKeyField("neynar", "NEYNAR_API_KEY", "farcaster.apiKey", ["neynar", "echo.neynar"], "Neynar API 密钥"),
    powers: ["social", "echo"],
  },
];

/** Fast lookup of provider metadata by id. */
export const PROVIDER_BY_ID: ReadonlyMap<string, ProviderMeta> = new Map(PROVIDER_CATALOG.map((p) => [p.id, p]));

/** Resolves a historical or store-level key name (such as `ai`, `stt`, `farcaster`, `echo.brave`) to its canonical provider id. */
export function canonicalProviderId(raw: string): string {
  const trimmed = raw.trim();
  if (PROVIDER_BY_ID.has(trimmed)) return trimmed;
  if (trimmed === "farcaster") return "neynar";
  for (const p of PROVIDER_CATALOG) {
    for (const f of p.fields) {
      if (f.storeKey === trimmed || f.legacyKeys?.includes(trimmed)) return p.id;
    }
  }
  if (trimmed.startsWith("echo.")) {
    const tail = trimmed.slice(5);
    if (tail === "ai") return "deepseek";
    if (PROVIDER_BY_ID.has(tail)) return tail;
  }
  return trimmed;
}

/** Declarative entry in the city capability catalog. */
export interface CapabilityMeta {
  readonly id: CapabilityId;
  readonly category: ServiceCategory;
  readonly title: string;
  readonly summary: string;
  readonly stopNotice: string;
  readonly providers: readonly ProviderId[];
  readonly keyless?: boolean;
  readonly switchable?: boolean;
  readonly consumers: readonly string[];
}

/** Authoritative catalog of city host capabilities grouped by domain. */
export const CAPABILITY_CATALOG: readonly CapabilityMeta[] = [
  {
    id: "ai",
    category: "ai",
    title: "AI",
    summary: "多模型语言推理、结构化提取、机翻补全与相关性核验",
    stopNotice: "观点归纳、机翻补全和回声的 AI 判定将停止",
    providers: ["openrouter", "deepseek", "openai", "anthropic", "gemini", "groq", "zhipu"],
    switchable: true,
    consumers: ["回声", "ZuTalk", "档案馆"],
  },
  {
    id: "agent",
    category: "ai",
    title: "云端行政助手",
    summary: "四类角色档位路由、多步记录检索、工作区存档点续做与可选 exe.xyz 隔离云沙箱",
    stopNotice: "行政助手与发布长文成稿的多步任务将停止",
    providers: ["openrouter", "deepseek", "openai", "anthropic", "gemini", "groq", "zhipu", "exe"],
    switchable: true,
    consumers: ["行政助手", "发布"],
  },
  {
    id: "stt",
    category: "voice",
    title: "语音转写",
    summary: "将活动录音与音频笔记异步转写为带时间戳与说话人的文字",
    stopNotice: "录音将不再转写为文字",
    providers: ["soniox", "openai", "groq"],
    switchable: true,
    consumers: ["档案馆", "播客"],
  },
  {
    id: "zutalk",
    category: "voice",
    title: "ZuTalk 实时字幕与额度",
    summary: "签发单次实时字幕流密钥，并执行社区录音转写、多语翻译与标题提炼",
    stopNotice: "居民在 ZuTalk 中将无法使用本城实时字幕与翻译额度",
    providers: ["soniox", "openrouter", "deepseek", "openai", "anthropic", "gemini"],
    switchable: true,
    consumers: ["ZuTalk"],
  },
  {
    id: "art",
    category: "media",
    title: "纪念章绘制",
    summary: "按提示词为城邦活动绘制纪念章与配图",
    stopNotice: "活动将无法绘制纪念章配图",
    providers: ["openrouter", "openai"],
    switchable: true,
    consumers: ["纪念章", "活动"],
  },
  {
    id: "echo",
    category: "web",
    title: "回声多渠道检索",
    summary: "跨公开社区、搜索引擎与海内外社交平台检索活动外部提及与互动快照",
    stopNotice: "回声将无法发起城外多渠道检索与链接快照抓取",
    providers: [
      "brave",
      "tavily",
      "exa",
      "bocha",
      "twitterapi",
      "socialdata",
      "justoneapi",
      "tikhub",
      "neynar",
      "youtube",
      "github",
      "zhipu",
    ],
    keyless: true,
    switchable: true,
    consumers: ["回声"],
  },
  {
    id: "link",
    category: "web",
    title: "链接预览",
    summary: "读取外部网页标题、摘要和题图（免密钥）",
    stopNotice: "外部链接将不再显示标题、摘要和题图",
    providers: [],
    keyless: true,
    switchable: true,
    consumers: ["布告栏", "档案馆", "发布"],
  },
  {
    id: "shot",
    category: "web",
    title: "网页截图",
    summary: "由主机浏览器为个人花园网站和外链生成预览截图（免密钥）",
    stopNotice: "个人网站和链接将不再生成预览截图",
    providers: [],
    keyless: true,
    switchable: true,
    consumers: ["花园"],
  },
  {
    id: "geo",
    category: "web",
    title: "地点提示",
    summary: "搜索活动地点与地理坐标（免密钥）",
    stopNotice: "填写活动地点时将不再提示地点与坐标",
    providers: [],
    keyless: true,
    switchable: true,
    consumers: ["活动", "策展"],
  },
  {
    id: "social",
    category: "channels",
    title: "社交发布",
    summary: "居民与城邦绑定 X、Instagram、Facebook、Threads、Bluesky、Farcaster 账号发帖与排期",
    stopNotice: "居民将无法发帖或排期，已排期的帖子到时不会发出",
    providers: ["x", "ins", "fb", "threads", "neynar"],
    keyless: true,
    switchable: true,
    consumers: ["发布"],
  },
  {
    id: "sola",
    category: "channels",
    title: "Social Layer",
    summary: "与 Social Layer 双向同步公开活动（免密钥）",
    stopNotice: "将不再从 Social Layer 同步活动",
    providers: [],
    keyless: true,
    switchable: true,
    consumers: ["Social Layer", "活动"],
  },
  {
    id: "live",
    category: "infra",
    title: "现场匿名通行",
    summary: "盲签签发本场活动通行证并匿名代转现场观点与点赞（免密钥）",
    stopNotice: "现场互动将无法签发匿名通行证",
    providers: [],
    keyless: true,
    switchable: true,
    consumers: ["现场"],
  },
];

/** Fast lookup of capability metadata by id. */
export const CAPABILITY_BY_ID: ReadonlyMap<string, CapabilityMeta> = new Map(CAPABILITY_CATALOG.map((c) => [c.id, c]));

/** One `(provider, model)` routing target. */
export interface ModelTarget {
  readonly provider: string;
  readonly model: string;
  readonly zdr?: boolean;
}

/** Custom OpenAI-compatible provider endpoint defined by a city coordinator or resident. */
export interface CustomProviderDef {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly models: readonly string[];
}

/** Coordinator-configurable Embassy policy for a composable AI capability profile. */
export interface AiCapabilityPolicy {
  readonly who?: AiAccessStanding;
  readonly think?: boolean;
  readonly capabilities?: readonly AiSubCapability[];
  readonly plugins?: readonly AiQueryablePlugin[];
}

/** Static development-time specification for a composable AI capability profile. */
export interface AiCapabilityProfileSpec {
  readonly id: AiCapabilityProfileId;
  readonly title: string;
  readonly slot: AiSlot;
  readonly defaultThink: boolean;
  readonly defaultWho: AiAccessStanding;
  readonly defaultUses: {
    readonly capabilities: readonly AiSubCapability[];
    readonly maxCapabilities: readonly AiSubCapability[];
    readonly plugins: readonly AiQueryablePlugin[];
    readonly maxPlugins: readonly AiQueryablePlugin[];
  };
  readonly budget: {
    readonly stepTokens: number;
    readonly maxTokensPerJob: number;
    readonly maxChars: number;
    readonly maxSteps: number;
    readonly inlineAttachmentBytes: number;
    readonly timeoutMs: number;
  };
}

/** Resolved runtime capability profile after intersecting Embassy policy with development ceilings. */
export interface ResolvedAiCapabilityProfile {
  readonly id: AiCapabilityProfileId;
  readonly title: string;
  readonly slot: AiSlot;
  readonly think: boolean;
  readonly who: AiAccessStanding;
  readonly capabilities: readonly AiSubCapability[];
  readonly plugins: readonly AiQueryablePlugin[];
  readonly chain: readonly ModelTarget[];
  readonly budget: AiCapabilityProfileSpec["budget"];
}

/** Declarative capability profile table defining sub-capability ceilings, plugin boundaries, and budgets. */
export const AI_CAPABILITY_PROFILES: Readonly<Record<AiCapabilityProfileId, AiCapabilityProfileSpec>> = {
  writing: {
    id: "writing",
    title: "Writing",
    slot: "writing",
    defaultThink: true,
    defaultWho: "resident",
    defaultUses: {
      capabilities: ["records", "blobs", "vision", "web"],
      maxCapabilities: ["records", "blobs", "vision", "web", "art", "sandbox"],
      plugins: ["events", "archive", "who", "post"],
      maxPlugins: ["events", "archive", "who", "post", "bulletin", "live"],
    },
    budget: {
      stepTokens: 16_384,
      maxTokensPerJob: 320_000,
      maxChars: 400_000,
      maxSteps: 24,
      inlineAttachmentBytes: 180_000,
      timeoutMs: 180_000,
    },
  },
  assistant: {
    id: "assistant",
    title: "Assistant",
    slot: "assistant",
    defaultThink: false,
    defaultWho: "resident",
    defaultUses: {
      capabilities: ["records", "blobs", "vision", "web", "art", "sandbox"],
      maxCapabilities: ["records", "blobs", "vision", "web", "art", "sandbox"],
      plugins: AI_QUERYABLE_PLUGINS,
      maxPlugins: AI_QUERYABLE_PLUGINS,
    },
    budget: {
      stepTokens: 8_000,
      maxTokensPerJob: 240_000,
      maxChars: 160_000,
      maxSteps: 36,
      inlineAttachmentBytes: 64_000,
      timeoutMs: 90_000,
    },
  },
  curation: {
    id: "curation",
    title: "Curation",
    slot: "curation",
    defaultThink: false,
    defaultWho: "resident",
    defaultUses: {
      capabilities: ["records", "blobs", "vision", "web"],
      maxCapabilities: ["records", "blobs", "vision", "web", "sandbox"],
      plugins: ["archive", "events", "who", "post"],
      maxPlugins: ["archive", "events", "who", "post", "bulletin"],
    },
    budget: {
      stepTokens: 8_000,
      maxTokensPerJob: 240_000,
      maxChars: 200_000,
      maxSteps: 24,
      inlineAttachmentBytes: 120_000,
      timeoutMs: 90_000,
    },
  },
  operations: {
    id: "operations",
    title: "Operations",
    slot: "operations",
    defaultThink: false,
    defaultWho: "curator",
    defaultUses: {
      capabilities: ["records", "blobs"],
      maxCapabilities: ["records", "blobs", "web", "sandbox"],
      plugins: ["events", "spaces", "bulletin", "who", "embassy", "role", "live"],
      maxPlugins: AI_QUERYABLE_PLUGINS,
    },
    budget: {
      stepTokens: 8_000,
      maxTokensPerJob: 200_000,
      maxChars: 160_000,
      maxSteps: 24,
      inlineAttachmentBytes: 64_000,
      timeoutMs: 90_000,
    },
  },
};

/** Non-secret capability routing table persisted separately from raw secrets (Hermes `config` vs `.env` split). */
export interface CityRoutes {
  readonly ai: {
    readonly main: ModelTarget;
    readonly fallbacks: readonly ModelTarget[];
    readonly fast?: ModelTarget;
    readonly vision?: ModelTarget;
    readonly writing?: ModelTarget;
    readonly assistant?: ModelTarget;
    readonly curation?: ModelTarget;
    readonly operations?: ModelTarget;
  };
  readonly art: ModelTarget;
  readonly stt: ModelTarget;
  readonly customProviders: readonly CustomProviderDef[];
  readonly profiles?: Readonly<Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>>>;
}

/** Default city routing configuration matching historical Pol defaults without implicit cross-provider failover. */
export function defaultCityRoutes(): CityRoutes {
  return {
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [],
    },
    art: { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    stt: { provider: "soniox", model: "stt-async-v5" },
    customProviders: [],
  };
}

const VISION_UNSUPPORTED_PROVIDERS: ReadonlySet<string> = new Set(["deepseek"]);

const AUTO_AI_ORDER: readonly ProviderId[] = ["openrouter", "deepseek", "openai", "anthropic", "gemini", "groq", "zhipu"];

function defaultModelForSlot(provider: string, slot: AiSlot, custom: readonly CustomProviderDef[]): string | undefined {
  if (provider.startsWith("custom:")) {
    const id = provider.slice(7);
    return custom.find((c) => c.id === id)?.models[0];
  }
  const meta = PROVIDER_BY_ID.get(provider);
  if (!meta?.models) return undefined;
  if (slot === "vision") return meta.models.vision?.[0];
  if (slot === "writing") return meta.models.writing?.[0] ?? meta.models.main?.[0];
  if (slot === "fast") return meta.models.fast?.[0] ?? meta.models.main?.[0];
  return meta.models.main?.[0];
}

function dedupeUsableTargets(candidates: readonly ModelTarget[], hasKey: (provider: string) => boolean): ModelTarget[] {
  const seen = new Set<string>();
  const out: ModelTarget[] = [];
  for (const item of candidates) {
    const provider = item.provider.trim();
    const model = item.model.trim();
    if (!provider || !model || !hasKey(provider)) continue;
    const sig = `${provider}\u0000${model}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(item);
  }
  return out;
}

/** The coordinator-pinned model for a dedicated slot, when one is saved. */
export function dedicatedAiTarget(routes: CityRoutes, slot: AiSlot): ModelTarget | undefined {
  switch (slot) {
    case "fast":
      return routes.ai.fast;
    case "vision":
      return routes.ai.vision;
    case "writing":
      return routes.ai.writing;
    case "assistant":
      return routes.ai.assistant;
    case "curation":
      return routes.ai.curation;
    case "operations":
      return routes.ai.operations;
    default:
      return undefined;
  }
}

/** Reads a slot name, keeping unknown values on Main. */
export function parseAiSlot(raw: string | undefined): AiSlot {
  switch (raw) {
    case "fast":
    case "vision":
    case "writing":
    case "assistant":
    case "curation":
    case "operations":
      return raw;
    default:
      return "main";
  }
}

/**
 * Resolves the ordered `(provider, model)` execution chain for `slot`:
 * explicit slot override -> main model (when compatible with the modality) -> explicitly configured fallbacks.
 * Only when none of those explicit targets has a configured key does it bootstrap from the first usable AI provider.
 */
export function resolveAiChain(
  routes: CityRoutes,
  slot: AiSlot,
  hasKey: (provider: string) => boolean,
  isConfigured: (provider: string) => boolean = hasKey,
): ModelTarget[] {
  const explicit: ModelTarget[] = [];
  const pinned = dedicatedAiTarget(routes, slot);
  if (pinned) explicit.push(pinned);
  if (slot !== "vision" || !VISION_UNSUPPORTED_PROVIDERS.has(routes.ai.main.provider)) {
    explicit.push(routes.ai.main);
  }
  for (const fb of routes.ai.fallbacks) {
    if (slot !== "vision" || !VISION_UNSUPPORTED_PROVIDERS.has(fb.provider)) {
      explicit.push(fb);
    }
  }

  const usableExplicit = dedupeUsableTargets(explicit, hasKey);
  if (usableExplicit.length > 0) return usableExplicit;
  if (explicit.some((item) => item.provider.trim() !== "" && item.model.trim() !== "" && isConfigured(item.provider.trim()))) {
    return [];
  }

  for (const pid of AUTO_AI_ORDER) {
    if (!hasKey(pid)) continue;
    const model = defaultModelForSlot(pid, slot, routes.customProviders);
    if (model) return [{ provider: pid, model, ...(pid === "openrouter" ? { zdr: true } : {}) }];
  }
  for (const custom of routes.customProviders) {
    const pid = `custom:${custom.id}`;
    const model = custom.models[0];
    if (model && slot !== "vision" && hasKey(pid)) return [{ provider: pid, model }];
  }
  return [];
}

/** Resolves the ordered execution chain for `art` image generation across configured providers. */
export function resolveArtChain(routes: CityRoutes, hasKey: (provider: string) => boolean): ModelTarget[] {
  const candidates: ModelTarget[] = [
    routes.art,
    { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    { provider: "openai", model: "gpt-image-1" },
  ];
  const seen = new Set<string>();
  const out: ModelTarget[] = [];
  for (const item of candidates) {
    if (!item.provider || !item.model || !hasKey(item.provider)) continue;
    const sig = `${item.provider}\u0000${item.model}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(item);
  }
  return out;
}

/** Resolves the ordered execution chain for `stt` speech-to-text across configured providers. */
export function resolveSttChain(routes: CityRoutes, hasKey: (provider: string) => boolean): ModelTarget[] {
  const candidates: ModelTarget[] = [
    routes.stt,
    { provider: "soniox", model: "stt-async-v5" },
    { provider: "groq", model: "whisper-large-v3-turbo" },
    { provider: "openai", model: "gpt-4o-mini-transcribe" },
  ];
  const seen = new Set<string>();
  const out: ModelTarget[] = [];
  for (const item of candidates) {
    if (!item.provider || !item.model || !hasKey(item.provider)) continue;
    const sig = `${item.provider}\u0000${item.model}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(item);
  }
  return out;
}

/** Type guard for known composable AI capability profile identifiers. */
export function isAiCapabilityProfileId(raw: unknown): raw is AiCapabilityProfileId {
  return typeof raw === "string" && (AI_CAPABILITY_PROFILE_IDS as readonly string[]).includes(raw);
}

/** Resolves an AI capability profile by intersecting Embassy policy with the profile's development ceilings. */
export function resolveAiCapabilityProfile(
  routes: CityRoutes,
  id: AiCapabilityProfileId,
  hasKey: (provider: string) => boolean,
  isConfigured: (provider: string) => boolean = hasKey,
): ResolvedAiCapabilityProfile {
  const spec = AI_CAPABILITY_PROFILES[id];
  const policy = routes.profiles?.[id];
  const maxCaps = new Set<AiSubCapability>(spec.defaultUses.maxCapabilities);
  const capabilities: readonly AiSubCapability[] = policy?.capabilities
    ? spec.defaultUses.maxCapabilities.filter((c) => policy.capabilities?.includes(c) && maxCaps.has(c))
    : spec.defaultUses.capabilities;
  const maxPlugins = new Set<AiQueryablePlugin>(spec.defaultUses.maxPlugins);
  const plugins: readonly AiQueryablePlugin[] = policy?.plugins
    ? spec.defaultUses.maxPlugins.filter((p) => policy.plugins?.includes(p) && maxPlugins.has(p))
    : spec.defaultUses.plugins;
  const who: AiAccessStanding =
    policy?.who && (AI_ACCESS_STANDINGS as readonly string[]).includes(policy.who) ? policy.who : spec.defaultWho;
  const think = typeof policy?.think === "boolean" ? policy.think : spec.defaultThink;
  return {
    id,
    title: spec.title,
    slot: spec.slot,
    think,
    who,
    capabilities,
    plugins,
    chain: resolveAiChain(routes, spec.slot, hasKey, isConfigured),
    budget: spec.budget,
  };
}

/** Monotonically narrows caller-requested sub-capabilities and plugins against the resolved Embassy profile. */
export function narrowAiCapabilityUses(
  resolved: Pick<ResolvedAiCapabilityProfile, "capabilities" | "plugins">,
  requestedUses?: readonly string[],
  requestedPlugins?: readonly string[],
): { readonly capabilities: readonly AiSubCapability[]; readonly plugins: readonly AiQueryablePlugin[] } {
  const capabilities =
    requestedUses === undefined
      ? resolved.capabilities
      : resolved.capabilities.filter((cap) => requestedUses.some((u) => u.trim().toLowerCase() === cap));
  const plugins =
    requestedPlugins === undefined
      ? resolved.plugins
      : resolved.plugins.filter((p) => requestedPlugins.some((req) => req.trim().toLowerCase() === p));
  return { capabilities, plugins };
}

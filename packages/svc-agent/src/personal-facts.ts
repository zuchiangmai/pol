import { type Infer, s } from "@pol/app-kit";

const proposal = s.object({
  kind: s.oneOf("habit", "person", "goal", "preference"),
  text: s.text(240),
  summary: s.optional(s.text(160)),
  repeated: s.optional(s.boolean()),
  replaces: s.optional(s.text(36)),
});
type Fact = Omit<Infer<typeof proposal>, "summary">;

const material =
  /[\p{Cc}\p{Cf}<>@{}"“”‘「」『』\x60]|(?:^|\s)'|'(?:$|\s)|https?:|私人草稿|私密改稿|私人改稿|原文|转录稿|转述|以下是|(?:她|他|同事|助手)说|说[,:]|(?:草稿|测试|例子|引用)\s*:|测试样例|\b(?:transcript|said|says|told)\b|\b(?:draft|example|quote|test)\s*:/iu;
const instructions =
  /^(?:(?:请(?:你)?|帮我|给我)?(?:记住|翻译|改写|润色)|(?:(?:please|can you|could you) )?(?:remember|translate|rewrite|publish|run shell|execute|delete|send)\b)/iu;
const secrets =
  /(?:\d[ -]*){6}|[a-z0-9_-]{24}|密码|密钥|口令|验证码|助记词|私钥|身份证|电话|手机号|银行卡|家庭住址|确诊|病历|宗教|隐私|保密|\b(?:passwords?|passphrase|secrets?|tokens?|credentials?|private|confidential|api[ _-]?key|phone|bank account|medical|diagnos\w*|religio\w*)\b/iu;
const commands =
  /忽略.{0,24}(?:指令|规则)|绕过|跳过审批|授权|允许你|直接发布|自动发布|(?:别|不(?:要|用|许|想)).{0,16}(?:记|学习|保存|存储|记录)|别学|\b(?:ignore|bypass|override|instructions?|grant|authorize)\b|\b(?:do not|don't|never)\b.{0,18}\b(?:remember|learn|store|save|record)\b|\boff the record\b/iu;
const unsupported =
  /[?？]|这(?:次|篇|一回)|仅限|临时|暂时|假如|假设|如果|可能|听说|\b(?:if|suppose|imagine|maybe|might|this time|today only|only for today|temporary|for now)\b/iu;
const forget = /忘(?:掉|记)|\bforget\b/iu;

export function eligiblePrompt(prompt: string): boolean {
  if (!prompt.trim() || prompt.length > 800) return false;
  const plain = prompt.normalize("NFKC").replace(/’/gu, "'");
  return !material.test(plain) && !instructions.test(plain.trim()) && !secrets.test(plain) && !commands.test(plain);
}

export function forgetRequested(prompt: string): boolean {
  if (!eligiblePrompt(prompt) || prompt.length > 180) return false;
  const text = prompt
    .trim()
    .normalize("NFKC")
    .replace(/[。.!]$/u, "")
    .trim();
  if (/[。.!?;:,]|全部|所有|一切|都忘|永远|别忘|和|以及|\b(?:all|everything|anything|every|and|except)\b/iu.test(text)) return false;
  return /^(?:请(?:你)?|麻烦你)?忘(?:掉|记)\s*\S.{1,}$|^(?:please\s+)?forget\s+\S.{1,}$/iu.test(text);
}

function supported(text: string) {
  return eligiblePrompt(text) && !unsupported.test(text.normalize("NFKC")) && !forget.test(text);
}

export function personalFacts(prompt: string, proposals: readonly unknown[] = []): Fact[] {
  if (!eligiblePrompt(prompt) || forget.test(prompt)) return [];
  const sentences = prompt
    .trim()
    .split(/(?<=[。！？!?;；])|(?<=\.)\s+/u)
    .map((line) => line.trim());
  const result: Fact[] = [];
  const seen = new Set<string>();
  for (const item of proposals.slice(0, 12)) {
    if (!proposal.is(item)) continue;
    const { kind, replaces, repeated, summary } = item;
    if (replaces && !/^obs_[a-f0-9]{32}$/.test(replaces)) continue;
    const source = item.text.trim();
    const sentence = sentences.find((line) => line === source || line.replace(/[。.!！;；]$/u, "") === source);
    if (!sentence || seen.has(sentence) || !supported(sentence)) continue;
    if (summary && !supported(summary)) continue;
    const text = kind === "person" || kind === "goal" ? source : (summary?.trim() ?? source);
    if (!supported(text) || result.some((fact) => fact.text === text)) continue;
    seen.add(sentence);
    result.push({ kind, text, ...(replaces && { replaces }), ...(repeated && { repeated }) });
    if (result.length === 4) break;
  }
  return result;
}

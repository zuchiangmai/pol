import { type ArchiveCatalog, type CityCreditScope, isCitySelfCredit } from "@pol/app-kit";

type Byline = NonNullable<ArchiveCatalog["byline"]>;
const labels = [
  ["撰文", "作者", "撰写", "文", "執筆", "著者", "撰稿", "写作", "文案"],
  ["绘图", "繪圖", "插画", "插畫", "绘制"],
  ["编辑", "編輯", "编校", "編校"],
  ["翻译", "翻譯", "译者", "譯者"],
  ["设计", "設計"],
  ["制作", "製作"],
  ["Production", "produced by", "producer"],
  ["Writing", "written by", "author", "authors", "by", "text by", "writer"],
  ["Illustration", "illustrated by", "illustrator", "illustrations by"],
  ["Editing", "edited by", "editor"],
  ["Translation", "translated by", "translator"],
  ["Design", "designed by", "designer"],
] as const;
const roles = new Map<string, string>();
for (const group of labels) for (const label of group) roles.set(label.toLowerCase(), group[0]);
const normalized = (s: string) => s.replace(/[ \t\u3000]+/gu, " ").trim();
const blocked =
  /^(?:unknown|anonymous|admin|system|null|none|佚名|未知|匿名|不详|未署名|管理员|本人|上传者|作者|zuchiangmai|zuzalu\s*chiang\s*mai|4\s*seas\s+community)$/iu;
export function cleanName(value: unknown, city?: CityCreditScope): string {
  if (typeof value !== "string" || value.length > 160 || /[\p{Cc}\p{Cf}<>@:/\\{}[\]=]|https?|\bwww\./iu.test(value)) return "";
  const name = normalized(value);
  if (name.length > 96 || !/[\p{L}]/u.test(name) || blocked.test(name)) return "";
  if (city && isCitySelfCredit({ name }, city)) return "";
  return name;
}
const citation = /^[ \t]*#{0,6}[ \t]*(?:references|bibliography|works cited|参考文献|参考资料|引用文献|資料來源)\s*[:：]?\s*$/imu;
const unsafe =
  /(?:ignore (?:all|previous)|instruction|system prompt|sample byline|example|citation|quoted|上传者|举例|示例|忽略|指令|请将|原作者|参考文献)/iu;
export function readByline(raw: unknown, text: string, city?: CityCreditScope): Byline {
  if (!Array.isArray(raw) || raw.length > 8) return [];
  const source = normalized(text.split(citation, 1)[0] ?? "");
  const found = new Map<string, { name: string; roleName: string; offset: number }>();
  for (const row of raw) {
    if (!row || typeof row !== "object" || typeof row.role !== "string" || typeof row.evidence !== "string" || row.evidence.length > 200)
      continue;
    const name = cleanName(row.name, city),
      role = normalized(row.role),
      proof = normalized(row.evidence);
    const roleName = roles.get(role.toLowerCase());
    if (!name || !roleName || !proof || unsafe.test(proof) || /[\r\n]/u.test(proof)) continue;
    const start = source.indexOf(proof);
    if (start < 0) continue;
    const at = proof.indexOf(name, role.length);
    if (at <= 0 || proof.slice(at + name.length).trim()) continue;
    const before = proof.slice(0, at);
    if (!before.toLowerCase().startsWith(role.toLowerCase()) || !/^(\s*[:：/／·|—–-]\s*|\s+)$/u.test(before.slice(role.length))) continue;
    const prefix =
      source
        .slice(Math.max(0, start - 80), start)
        .split("\n")
        .at(-1) ?? "";
    const after = source.slice(start + at + name.length);
    if (!/^(?:[ \t]*[#*•|｜–—-]*[ \t]*)$/u.test(prefix) && !/(?:\||｜|·|。|；|;)\s*$/u.test(prefix)) continue;
    if (unsafe.test(prefix) || !/^[ \t]*(?:$|[\r\n|｜·，,；;。]|[–—-]\s)/u.test(after)) continue;
    const key = JSON.stringify([name, roleName]);
    found.set(key, { name, roleName, offset: start });
  }
  return [...found.values()].sort((a, b) => a.offset - b.offset).map(({ name, roleName }) => ({ name, roleName }));
}

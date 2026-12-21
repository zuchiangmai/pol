const english = /^(?:please )?(?:ask|tell|instruct) /u;
const chinese = /^(?:[请請]你?(?:[帮幫]我)?|麻[烦煩]你?|[帮幫]我)? *(?:[让讓]|[请請]|麻[烦煩]|叫|委[托託]|安排|拜[托託]|找) */u;
const separator = /^(?:[,、] *(?:and\b|和|[与與])?|and\b|以及|和|[与與]|及|跟|&) */u;
const quoted = /[?@"“”‘’「」『』`]|(?:^| )'/u;
const indirect = /[举舉]例|例子|例如|比如|假[如设設]|如果|可能|也[许許]|是否|[吗嗎]$|不[要用必]|[暂暫]停|(?<!分)[别別]|取消|勿/u;
const englishIndirect = /\b(?:not|never|maybe|perhaps|if|whether|example|cancel|instead)\b|n't\b/u;
const qualifier = /^(?:(?:在?[后後][台臺]|稍[后後]|等下|先|[现現]在|分[别別]|一起|共同|各自|[帮幫](?:我|忙)|[来來]) *)+/u;
const action = /^(?:[写寫做查找看想回改读讀给給]|整理|起草|[总總][结結]|分析|[校核][对對]|[审審][核稿阅閱]|[检檢]查|翻[译譯]|研究|提供)/u;

function hasTask(rest: string, englishRequest: boolean) {
  if (/[让讓]|助手|\b(?:ask|tell|instruct)\b/u.test(rest)) return false;
  if (englishRequest) return /^to \p{L}/u.test(rest) && !/(?:\band |\bor |, )[^,.]*\bto /u.test(rest);
  const task = rest.replace(qualifier, "");
  return task === rest ? action.test(task) : /^\p{L}/u.test(task);
}

function normalize(text: string) {
  return text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function naturalDelegation(text: string, bots: readonly { id: string; name: string }[]): string[] {
  if (/[\r\n]/u.test(text.trim())) return [];
  const request = normalize(text).replace(/, *不[用必]等[。.!]?$/u, "");
  const ask = request.match(english);
  const prefix = ask ?? request.match(chinese);
  if (!prefix || quoted.test(request) || indirect.test(request) || englishIndirect.test(request)) return [];

  const names = new Map<string, string>();
  for (const bot of bots) {
    const name = normalize(bot.name);
    if (name) names.set(name, names.has(name) ? "" : bot.id);
  }
  const longestFirst = [...names.keys()].sort((a, b) => b.length - a.length);
  const ids: string[] = [];
  let rest = request.slice(prefix[0].length);
  while (ids.length < 3) {
    const name = longestFirst.find((candidate) => rest.startsWith(candidate));
    if (!name) return [];
    const id = names.get(name);
    if (!id || ids.includes(id)) return [];
    ids.push(id);
    const tail = rest.slice(name.length);
    if (ask && !/^[ ,&]/u.test(tail)) return [];
    rest = tail.trimStart();
    const next = rest.match(separator);
    if (!next) return hasTask(rest, Boolean(ask)) ? ids : [];
    rest = rest.slice(next[0].length);
  }
  return [];
}

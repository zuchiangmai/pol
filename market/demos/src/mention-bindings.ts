type MentionKind = "bot" | "all" | "group" | "routine" | "skill" | "app";

export interface Binding {
  readonly kind: MentionKind;
  readonly id: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

const begins = /[\s([{，。！？、；：「『【（“‘\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
export function mentionStart(prefix: string) {
  return (!prefix || begins.test(prefix)) && !/(?:https?:\/\/|www\.)\S*$/iu.test(prefix) && (prefix.match(/`+/g)?.length ?? 0) % 2 === 0;
}

const eastAsian = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ーｰ]/u;
export function endsName(name: string, tail: string): boolean {
  return !/^[\p{L}\p{N}_-]/u.test(tail) || (eastAsian.test(tail) && !eastAsian.test([...name].at(-1) ?? ""));
}

export function namedRecipients(text: string, members: readonly { id: string; name: string }[]) {
  const recipients = new Set<string>();
  const hasLiteralAll = members.some(({ name }) => name.trim().toLowerCase() === "all");
  for (const match of text.matchAll(/[@＠]/gu)) {
    const at = match.index;
    if (!mentionStart(text.slice(0, at))) continue;
    const tail = text.slice(at + 1);
    const names = members
      .filter(
        ({ name }) => name && tail.slice(0, name.length).toLowerCase() === name.toLowerCase() && endsName(name, tail.slice(name.length)),
      )
      .sort((a, b) => b.name.length - a.name.length);
    if (!names[0]) {
      if (!hasLiteralAll && members.length > 0 && tail.slice(0, 3).toLowerCase() === "all" && endsName("all", tail.slice(3))) {
        for (const member of members) recipients.add(member.id);
        continue;
      }
      if (!at) return;
      continue;
    }
    if (names[1]?.name.length === names[0].name.length) return;
    recipients.add(names[0].id);
  }
  return [...recipients];
}

export function collapseMentionRemoval(
  text: string,
  start: number,
  end: number,
  tokenEnd = end,
): { readonly draft: string; readonly cutEnd: number } {
  const trimTrailingSpace =
    end === tokenEnd && text[tokenEnd] === " " && (start === 0 || text[start - 1] === " " || tokenEnd + 1 === text.length);
  const cutEnd = trimTrailingSpace ? tokenEnd + 1 : end;
  return { draft: text.slice(0, start) + text.slice(cutEnd), cutEnd };
}

export function editedBindings(before: string, next: string, bindings: readonly Binding[] = [], caret = next.length): Binding[] {
  if (!bindings.length) return [];
  let left = 0;
  while (left < caret && left < before.length && before[left] === next[left]) left++;
  let right = before.length;
  const delta = next.length - before.length;
  while (right > left && right + delta > left && before[right - 1] === next[right + delta - 1]) right--;
  return bindings.flatMap((item) => {
    if (item.start < right && item.end > left) return [];
    const shift = item.start >= right ? delta : 0;
    const start = item.start + shift,
      end = item.end + shift;
    if (next.slice(start, end) !== `@${item.name}` || !mentionStart(next.slice(0, start)) || !endsName(item.name, next.slice(end)))
      return [];
    return [{ ...item, start, end }];
  });
}

export function withoutMention(text: string, item: Binding) {
  return (text.slice(0, item.start) + text.slice(item.end + (text[item.end] === " " ? 1 : 0))).trim();
}

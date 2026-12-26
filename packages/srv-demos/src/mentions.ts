const EVERYONE = "all";
const HANDWRITING = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
const BEGINS = new RegExp(String.raw`[\s([{，。！？、；：「『【（“‘${HANDWRITING}]$`, "u");
const EAST_ASIAN = new RegExp(`^[${HANDWRITING}ーｰ]`, "u");

function canStart(before: string): boolean {
  return (!before || BEGINS.test(before)) && !/(?:https?:\/\/|www\.)\S*$/iu.test(before) && (before.match(/`+/g)?.length ?? 0) % 2 === 0;
}

function endsName(name: string, after: string): boolean {
  return !/^[\p{L}\p{N}_-]/u.test(after) || EAST_ASIAN.test(after) || EAST_ASIAN.test([...name].at(-1) ?? "");
}

export function mentioned<T extends { readonly names: readonly string[] }>(text: string, members: readonly T[]): T[] {
  const said = text.toLowerCase();
  const known = members.flatMap((member) => member.names.map((name) => ({ name: name.trim().toLowerCase(), whom: [member] })));
  const named = new Set<T>();
  for (let at = said.indexOf("@"); at !== -1; at = said.indexOf("@", at + 1)) {
    if (!canStart(said.slice(0, at))) continue;
    const after = said.slice(at + 1);
    const fits = [...known, { name: EVERYONE, whom: members }].filter(
      ({ name }) => name !== "" && after.startsWith(name) && endsName(name, after.slice(name.length)),
    );
    const longest = Math.max(...fits.map(({ name }) => name.length));
    for (const { name, whom } of fits) if (name.length === longest) for (const member of whom) named.add(member);
  }
  return members.filter((member) => named.has(member));
}

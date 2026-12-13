import type { ArcBlock, Archive, Block } from "./model.ts";

export function manuscriptSources(blocks: Iterable<ArcBlock>) {
  const refs = new Map<string, { block: ArcBlock; lang: string }>();
  for (const block of blocks) {
    for (const a of block.articleCredits?.values() ?? []) refs.set(`${a.by}~${a.key}`, { block, lang: a.lang });
  }
  return refs;
}

export function visibleSources(archive: Pick<Archive, "blocks">, material: Block) {
  return material.from.flatMap((id, index) => {
    const block = archive.blocks.get(id);
    if (!block?.may.see || material.id === id) return [];
    const article = material.sourceArticles?.get(index);
    return [{ block, ref: article?.ref ?? block.ref, lang: article?.lang }];
  });
}

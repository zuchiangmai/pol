/* 我在哪些地方发过东西：加密索引（id/index，services/relay 封好发到 me:<账号>）里装的东西。
   每一项是一个标签（polis:<城>、ev:<活动>）和它发到过的服务器（中继入口 https://<服务器>/hub/）；
   另记「我的那一份」（me:，开户记录、名字、这份索引）放在哪几台。哪一台都不是中心：换到任何一个城的站点、
   用账号和恢复密钥进来，先在那台（和它认得的几台）找到这份索引，再照里面写的服务器把每个标签取回来。
   以前的索引只有标签（一组字符串），读的时候照样认，只是不知道在哪台。纯函数，Node 里测得了。 */
export const INDEXED = /^(polis|ev):[0-9a-f]{16}$/;
const HUB = /^https?:\/\/[^/\s?#]+\/(?:[^\s?#]*\/)?hub\/$/;

/* { tags: Map<标签, Set<服务器>>, me: Set<服务器> } */
export const emptyWhere = () => ({ tags: new Map(), me: new Set() });

/* 往里加一个标签和它在的几台（服务器可以不给：只知道发过，不知道在哪） */
export function addWhere(w, tag, hubs = []) {
  if (!INDEXED.test(tag)) return w;
  const s = w.tags.get(tag) || new Set();
  for (const h of hubs) if (HUB.test(h)) s.add(h);
  w.tags.set(tag, s);
  return w;
}

/* 封进去的样子读回来，并进 into。新的是 { v: 2, hubs: [服务器…], tags: { 标签: [第几台…] }, me: [第几台…] }
   （每台服务器只写一次，标签后面写它是第几台，索引小一些）；旧的是一组标签 */
export function readWhere(x, into = emptyWhere()) {
  if (Array.isArray(x)) for (const tag of x) addWhere(into, tag);
  else if (x && typeof x === "object") {
    const list = Array.isArray(x.hubs) ? x.hubs : [];
    const hubs = (refs) => (Array.isArray(refs) ? refs : []).map((r) => (Number.isInteger(r) ? list[r] : r)).filter((h) => typeof h === "string");
    for (const [tag, refs] of Object.entries(x.tags && typeof x.tags === "object" ? x.tags : {})) addWhere(into, tag, hubs(refs));
    for (const h of hubs(x.me)) if (HUB.test(h)) into.me.add(h);
  }
  return into;
}

export const mergeWhere = (...ws) => ws.reduce((out, w) => {
  for (const [tag, hubs] of w.tags) addWhere(out, tag, hubs);
  for (const h of w.me) out.me.add(h);
  return out;
}, emptyWhere());

/* 封进去的样子：排好序，同样的内容封出来一样 */
export function sealable(w) {
  const hubs = [...new Set([...[...w.tags.values()].flatMap((s) => [...s]), ...w.me])].sort(), at = new Map(hubs.map((h, i) => [h, i]));
  const refs = (s) => [...s].map((h) => at.get(h)).sort((a, b) => a - b);
  return { v: 2, hubs, tags: Object.fromEntries([...w.tags.keys()].sort().map((tag) => [tag, refs(w.tags.get(tag))])), me: refs(w.me) };
}

/* 这个标签发到这几台，索引里是不是已经都记着了（记着就不用再封一份新的） */
export const covers = (w, tag, hubs = []) => w.tags.has(tag) && hubs.every((h) => !HUB.test(h) || w.tags.get(tag).has(h));

export const hubsOf = (w, tag) => [...(w.tags.get(tag) || [])];

/* lib/live.jsx 的 useFacts 的核心，不碰 React，在 Node 里就能测（test/select.test.mjs）。
   一个从事实算出来的值：select(os) 只在要重算的时候算——
   - reads 这几类记录变了：os.onBatch 一批叫一次，os.versionOf 核对（facts-core.js 的按类型版本号），别的记录进来不重算；
   - 城的数据变了、换了城（os.city.on）、认识的人变了（os.circle.on）、also 里的订阅响了、every 到点了：这几样不全是记录，响了就重算，和 useTick 一样；
   - deps 变了（地址、选中的那一项）。
   16ms 内响的合成一次告诉 React（开机时中继一批批送来，只重画一回），和 useTick 一样。
   没重算时给回上一次的同一个盒子，界面就不重画；重算了换一个新盒子，界面重画（页面里还读名字、时间，和 useTick 一样），
   盒子里的值是选择器给的：选择器自己记着（memo）、给回同一个对象的，往下拿它当依赖的 useMemo 也不重算。
   subscribe、snapshot 就是 useSyncExternalStore 要的那两样 */
// @ts-check

/** @param {readonly unknown[]} a @param {readonly unknown[] | null} b */
const same = (a, b) => !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/** @typedef {{ versionOf(p: string[]): number, onBatch(p: string[], fn: () => void): () => void, city: { on(fn: () => void): () => void }, circle?: { on(fn: () => void): () => void } }} Watchable */

/** @param {Watchable} os @param {{ reads: string[], also?: ((fn: () => void) => () => void)[], every?: number }} opts */
export function selection(os, { reads, also = [], every = 0 }) {
  let stamp = 0, key = "", computed = 0;
  /** @type {readonly unknown[] | null} */
  let deps = null;
  /** @type {{ value: any }} */
  let box = { value: undefined };
  return {
    /** @param {() => void} fn */
    subscribe(fn) {
      /** @type {ReturnType<typeof setTimeout> | 0} */
      let soon = 0;
      const tell = () => { if (!soon) soon = setTimeout(() => { soon = 0; fn(); }, 16); };
      const bump = () => { stamp++; tell(); };
      const offs = [os.onBatch(reads, tell), os.city.on(bump), ...(os.circle ? [os.circle.on(bump)] : []), ...also.map((sub) => sub(bump))];
      const timer = every ? setInterval(bump, every) : 0;
      return () => { clearTimeout(soon); clearInterval(timer); for (const off of offs) off(); };
    },
    /** @template T @param {(os: any) => T} select @param {readonly unknown[]} [now] @returns {{ value: T }} */
    snapshot(select, now = []) {
      const k = os.versionOf(reads) + ":" + stamp;
      if (k !== key || !same(now, deps)) { box = { value: select(os) }; key = k; deps = now; computed++; }
      return box;
    },
    /* 算过几次（测试、量效果时看） */
    get computed() { return computed; },
  };
}

/* 按读的类型记住一个算出来的值：fn(query) 算一次，同时记下它查了哪几类、各是哪个版本号；这几类的版本号都没变，再要就给上次的结果。
   query 照 facts.query 的写法。城（system/city.js）、能力层的名字和中继的城表都用它：现场一批表态进来，它们不再重算。facts 是事实服务（kernel/facts.js）或 facts-core.js 的 Facts */
/** @template T @param {{ query: (pattern: string) => readonly (readonly [string, any])[], versionOf: (pattern: string) => number }} facts
    @param {(query: (pattern: string) => readonly (readonly [string, any])[]) => T} fn @returns {() => T} */
export function byTypes(facts, fn) {
  /** @type {[string, number][] | null} */
  let reads = null;
  /** @type {T} */
  let value;
  return () => {
    if (reads && reads.every(([p, v]) => facts.versionOf(p) === v)) return value;
    /** @type {[string, number][]} */
    const got = [];
    value = fn((p) => { got.push([p, facts.versionOf(p)]); return facts.query(p); });
    reads = got;
    return value;
  };
}

/* 记住上一次算出来的：keys() 给的几样（版本号、上一层缓存给回的同一张表）都没变，就给回上次的结果；变了，keys 的值交给 fn 再算。
   应用的 world() 这类一次交互里要叫十几遍的，用它包一层 */
/** @template T @param {() => readonly unknown[]} keys @param {(...keys: any[]) => T} fn @returns {() => T} */
export function memo(keys, fn) {
  /** @type {readonly unknown[] | null} */
  let last = null;
  /** @type {any} */
  let value;
  return () => {
    const k = keys();
    if (same(k, last)) return value;
    value = fn(...k);
    last = k;
    return value;
  };
}

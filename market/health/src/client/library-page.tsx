import { domain, lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { BookOpen, ChevronRight, Info, Link as LinkIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Deps } from "./deps.ts";
import type { LibSub } from "./lib/health/db/lib-sub.ts";
import type { LibPack } from "./lib/health/db/library.ts";
import type { Catalog, CatPack } from "./lib/health/packs.ts";
import { MineSection } from "./library.tsx";
import { LibraryAbout } from "./library-about.tsx";
import { PackPage, packFacts, reviewText, sizeText } from "./library-pack.tsx";
import { packLink, recommended, staleDays, statusOf, type UiLang, uiLangOf } from "./library-view.ts";
import { storedCatalog } from "./pack-flow.ts";
import { Banner, TopBar } from "./parts.tsx";

const t = domain("health");
const YEAR = 365 * 86_400_000;

interface LibState {
  catalog: Catalog | null;
  fetched: number | null;
  packs: LibPack[];
  subs: LibSub[];
  asked: boolean;
  autoOff: string[];
  flagged: Set<string>;
  failed: string[];
}

type LibDeps = Pick<Deps, "db" | "library" | "now" | "devicePrefix" | "libLink" | "copy" | "shell">;

async function loadState(deps: LibDeps): Promise<LibState> {
  const rpc = deps.db.rpc;
  const [cat, packs, subs, flags, flagged] = await Promise.all([
    storedCatalog(rpc),
    rpc.libPacks().catch((): LibPack[] => []),
    rpc.libSubs().catch((): LibSub[] => []),
    rpc.libFlags().catch(() => ({ asked: false, autoOff: [] as string[] })),
    rpc.libFlagged({ since: deps.now() - YEAR }).catch((): string[] => []),
  ]);
  return {
    catalog: cat?.catalog ?? null,
    fetched: cat?.fetched ?? null,
    packs,
    subs,
    asked: flags.asked,
    autoOff: flags.autoOff,
    flagged: new Set(flagged),
    failed: deps.library.last()?.failed.map((f) => f.id) ?? [],
  };
}

async function subscribe(deps: Pick<Deps, "db" | "library" | "now">, pack: string, picked: LibSub["picked"]): Promise<void> {
  await deps.db.rpc.libSubSet({ pack, picked });
  if (picked !== null) await deps.db.rpc.libSetFlag({ asked: true }).catch(() => {});
  await deps.library.sync(true);
}

function FirstAsk({
  catalog,
  ui,
  add,
  choose,
  later,
  busy,
}: {
  catalog: Catalog;
  ui: UiLang;
  add: (ids: string[]) => void;
  choose: (id: string) => void;
  later: () => void;
  busy: boolean;
}) {
  const p = recommended(catalog, ui);
  const en = catalog.packs.find((x) => x.id === "public.en" && x.status === "active");
  const [withEn, setWithEn] = useState(false);
  if (!p) return null;
  return (
    <section className="h-card h-lib-ask" aria-labelledby="h-lib-ask-t">
      <h2 className="h-lib-name" id="h-lib-ask-t">
        {t("Download the common conditions library")}
      </h2>
      <p className="h-help">
        {t(
          "{n, plural, one {# condition} other {# conditions}}, about {size}. The material stays on this device, and the Health Assistant cites it when it answers.",
          {
            n: p.topics.length,
            size: sizeText(p.bundle?.bytes ?? 0),
          },
        )}
      </p>
      {ui !== "en" && en && en.id !== p.id ? (
        <label className="h-share-g">
          <input type="checkbox" checked={withEn} onChange={(e) => setWithEn(e.currentTarget.checked)} />
          <span>{t("Also add the English library (the most material)")}</span>
        </label>
      ) : null}
      <div className="h-actions">
        <Button variant="primary" disabled={busy} onClick={() => add(withEn && en ? [p.id, en.id] : [p.id])}>
          {t("Download")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => choose(p.id)}>
          {t("Choose diseases")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={later}>
          {t("Not now")}
        </Button>
      </div>
    </section>
  );
}

function PackRow({ p, st, open }: { p: CatPack; st: ReturnType<typeof statusOf>; open: () => void }) {
  const state =
    st.s === "installing"
      ? t("Installing…")
      : st.s === "failed"
        ? t("Download failed")
        : st.s === "withdrawn"
          ? t("Taken down")
          : st.s === "off"
            ? t("Not added")
            : null;
  return (
    <li>
      <button type="button" className="h-lib-row" onClick={open}>
        <span className="h-lib-i" aria-hidden="true">
          <BookOpen />
        </span>
        <span className="h-lib-t">
          <span className="h-lib-name">{p.title}</span>
          <span className="h-m">{packFacts(p, st)}</span>
          <span className="h-m">
            {reviewText(p)}
            {state ? ` · ${state}` : ""}
          </span>
        </span>
        <ChevronRight aria-hidden="true" />
      </button>
    </li>
  );
}

export function LibraryPage({ deps, db, first, back }: { deps: LibDeps; db: boolean; first: boolean; back: () => void }) {
  const ui = uiLangOf(lang());
  const [st, setSt] = useState<LibState | null>(null);
  const [view, setView] = useState<{ v: "list" } | { v: "pack"; id: string; choose?: boolean } | { v: "about" }>({ v: "list" });
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [linkBad, setLinkBad] = useState(false);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const toast = useCallback((text: string, bad?: boolean) => deps.shell.toast(text, bad), [deps]);
  const reload = useCallback(async () => setSt(await loadState(deps)), [deps]);

  useEffect(() => {
    const id = deps.libLink.take();
    if (id) setWaiting(id);
  }, [deps]);

  useEffect(() => {
    if (!db) return;
    let live = true;
    void reload();
    void deps.library.sync(true).then((r) => {
      if (!live) return;
      setOffline(r !== null && !r.fetched);
      void reload();
    });
    return () => {
      live = false;
    };
  }, [db, deps, reload]);

  useEffect(() => {
    if (!waiting || !st?.catalog || first) return;
    setWaiting(null);
    if (st.catalog.packs.some((p) => p.id === waiting)) setView({ v: "pack", id: waiting });
    else setLinkBad(true);
  }, [waiting, st, first]);

  const cat = st?.catalog ?? null;
  const groups = useMemo(() => {
    if (!cat || !st) return { pub: [], exp: [] };
    const held = new Set([...st.packs.map((p) => p.id), ...st.subs.filter((s) => s.picked !== null).map((s) => s.pack)]);
    const pub = cat.packs.filter((p) => p.kind === "public" && (p.status === "active" || held.has(p.id)));
    const exp = cat.packs.filter((p) => p.kind === "expert" && held.has(p.id));
    return { pub, exp };
  }, [cat, st]);

  const save = async (p: CatPack, picked: LibSub["picked"]) => {
    if (!st) return;
    const was = statusOf(p.id, st.packs, st.subs, st.failed).s;
    setBusy(true);
    try {
      await subscribe(deps, p.id, picked);
      if (picked === null) toast(t("Removed “{name}”", { name: p.title }));
      else if (was === "off") setDone(p.title);
    } catch {
      toast(t("Couldn't save it on this device."), true);
    }
    setBusy(false);
    await reload();
  };

  if (first && waiting)
    return (
      <div className="h-page h-lib">
        <TopBar title={t("Reference Library")} back="page" onBack={back} />
        <Banner tone="warn">{t("Open this link in the browser or app where you usually use PhysiMind.")}</Banner>
        <Button
          variant="secondary"
          onClick={() =>
            void deps
              .copy(`https://zuchiangmai.com/health/lib#p=${waiting}`)
              .then((ok) => toast(ok ? t("Link copied") : t("Couldn't copy the link."), !ok))
          }
        >
          {t("Copy link")}
        </Button>
      </div>
    );

  if (view.v === "about") return <LibraryAbout notices={cat?.notices ?? []} back={() => setView({ v: "list" })} />;

  if (view.v === "pack" && cat && st) {
    const p = cat.packs.find((x) => x.id === view.id);
    const status = p ? statusOf(p.id, st.packs, st.subs, st.failed) : null;
    if (p && status)
      return (
        <PackPage
          key={`${p.id}\n${"picked" in status ? JSON.stringify(status.picked) : ""}`}
          catalog={cat}
          pack={p}
          status={status}
          ui={ui}
          flagged={st.flagged}
          autoOn={!st.autoOff.includes(p.id)}
          back={() => setView({ v: "list" })}
          save={(picked) => {
            setView({ v: "list" });
            void save(p, picked);
          }}
          remove={() => {
            setView({ v: "list" });
            void save(p, null);
          }}
          setAuto={(on) => void deps.db.rpc.libSetFlag({ pack: p.id, auto: on }).then(reload, () => {})}
          openOther={(id) => setView({ v: "pack", id })}
          choose={view.choose ?? false}
          retry={() => void deps.library.sync(true).then(reload, () => {})}
        />
      );
  }

  const stale = staleDays(st?.fetched ?? null, deps.now());
  const showAsk = cat && st && !st.asked && !st.subs.some((s) => s.picked !== null && s.pack.startsWith("public."));
  return (
    <div className="h-page h-lib">
      <TopBar title={t("Reference Library")} back="page" onBack={back} />
      {done ? (
        <Banner
          action={
            <Button variant="ghost" onClick={() => deps.shell.go("health/chat")}>
              {t("Ask the Health Assistant")}
            </Button>
          }
        >
          {t("Added “{name}”", { name: done })}
        </Banner>
      ) : null}
      {showAsk ? (
        <FirstAsk
          catalog={cat}
          ui={ui}
          busy={busy}
          add={(ids) =>
            void (async () => {
              for (const id of ids) {
                const p = cat.packs.find((x) => x.id === id);
                if (p) await save(p, "all");
              }
            })()
          }
          choose={(id) => setView({ v: "pack", id, choose: true })}
          later={() => void deps.db.rpc.libSetFlag({ asked: true }).then(reload, () => {})}
        />
      ) : null}
      {db && st && (!cat || offline) ? (
        <p className="h-help" role="status">
          {offline ? t("Can't reach the library service right now. It will try again automatically.") : t("Loading…")}
        </p>
      ) : null}
      {stale !== null ? <p className="h-help">{t("Last checked {n, plural, one {# day} other {# days}} ago", { n: stale })}</p> : null}
      {groups.pub.length && st ? (
        <section className="h-lib-sec" aria-labelledby="h-lib-pub">
          <h2 className="h-sect" id="h-lib-pub">
            {t("Public")}
          </h2>
          <ul className="h-rows">
            {groups.pub.map((p) => (
              <PackRow key={p.id} p={p} st={statusOf(p.id, st.packs, st.subs, st.failed)} open={() => setView({ v: "pack", id: p.id })} />
            ))}
          </ul>
        </section>
      ) : null}
      {groups.exp.length && st ? (
        <section className="h-lib-sec" aria-labelledby="h-lib-exp">
          <h2 className="h-sect" id="h-lib-exp">
            {t("Expert")}
          </h2>
          <ul className="h-rows">
            {groups.exp.map((p) => (
              <PackRow key={p.id} p={p} st={statusOf(p.id, st.packs, st.subs, st.failed)} open={() => setView({ v: "pack", id: p.id })} />
            ))}
          </ul>
        </section>
      ) : null}
      <MineSection rpc={deps.db.rpc} db={db} toast={toast} />
      <form
        className="h-lib-link"
        onSubmit={(e) => {
          e.preventDefault();
          const id = packLink(link, deps.devicePrefix);
          if (id && cat?.packs.some((p) => p.id === id)) {
            setLink("");
            setLinkBad(false);
            setView({ v: "pack", id });
          } else setLinkBad(true);
        }}
      >
        <label htmlFor="h-lib-link-in" className="h-sect">
          {t("Paste a library link")}
        </label>
        <div className="h-lib-link-row">
          <Input
            id="h-lib-link-in"
            value={link}
            inputMode="url"
            placeholder="https://zuchiangmai.com/health/lib#p=…"
            aria-invalid={linkBad || undefined}
            aria-describedby={linkBad ? "h-lib-link-err" : undefined}
            onChange={(e) => {
              setLink(e.currentTarget.value);
              setLinkBad(false);
            }}
          />
          <Button type="submit" variant="secondary" disabled={!link.trim()}>
            <LinkIcon aria-hidden="true" />
            {t("Open")}
          </Button>
        </div>
        {linkBad ? (
          <p className="h-warn" id="h-lib-link-err" role="alert">
            {t("This link isn't valid.")}
          </p>
        ) : null}
      </form>
      <Button variant="ghost" onClick={() => setView({ v: "about" })}>
        <Info aria-hidden="true" />
        {t("About the library")}
      </Button>
    </div>
  );
}

export function ChatLibraryAsk({ deps }: { deps: LibDeps }) {
  const ui = uiLangOf(lang());
  const [cat, setCat] = useState<Catalog | null>(null);
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let live = true;
    void loadState(deps).then((s) => {
      if (live && !s.asked && !s.subs.some((x) => x.picked !== null && x.pack.startsWith("public."))) setCat(s.catalog);
    });
    return () => {
      live = false;
    };
  }, [deps]);
  if (!cat || gone) return null;
  return (
    <FirstAsk
      catalog={cat}
      ui={ui}
      busy={busy}
      add={(ids) =>
        void (async () => {
          setBusy(true);
          for (const id of ids) await subscribe(deps, id, "all").catch(() => {});
          setBusy(false);
          setGone(true);
          deps.shell.toast(t("Downloading the library. The Health Assistant uses it once it's ready."));
        })()
      }
      choose={(id) => {
        deps.libLink.put(id);
        deps.shell.go("health/lib");
      }}
      later={() => {
        setGone(true);
        void deps.db.rpc.libSetFlag({ asked: true }).catch(() => {});
      }}
    />
  );
}

import { domain, lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { BookOpen, Check, ChevronDown, ChevronRight, Info, Link as LinkIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Bar, BoneRows, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { LibSub } from "../lib/health/db/lib-sub.ts";
import type { LibPack } from "../lib/health/db/library.ts";
import type { Catalog } from "../lib/health/packs.ts";
import { Banner, TopBar } from "../parts.tsx";
import { MineSection } from "./library.tsx";
import { LibraryAbout } from "./library-about.tsx";
import { familyFacts, PackPage, reviewText, sizeText } from "./library-pack.tsx";
import {
  type FamilyStatus,
  families,
  familyOf,
  familyPack,
  familyStatus,
  liveMembers,
  members,
  type PackFamily,
  packLink,
  recommended,
  staleDays,
  topicNames,
  type UiLang,
  uiLangOf,
} from "./library-view.ts";
import { storedCatalog } from "./pack-flow.ts";

const t = domain("health");

interface LibState {
  catalog: Catalog | null;
  fetched: number | null;
  packs: LibPack[];
  subs: LibSub[];
  asked: boolean;
  autoOff: string[];
  failed: string[];
}

type LibDeps = Pick<Deps, "db" | "library" | "now" | "devicePrefix" | "libLink" | "copy" | "shell">;

async function loadState(deps: LibDeps): Promise<LibState> {
  const rpc = deps.db.rpc;
  const [cat, packs, subs, flags] = await Promise.all([
    storedCatalog(rpc),
    rpc.libPacks().catch((): LibPack[] => []),
    rpc.libSubs().catch((): LibSub[] => []),
    rpc.libFlags().catch(() => ({ asked: false, autoOff: [] as string[] })),
  ]);
  return {
    catalog: cat?.catalog ?? null,
    fetched: cat?.fetched ?? null,
    packs,
    subs,
    asked: flags.asked,
    autoOff: flags.autoOff,
    failed: deps.library.last()?.failed.map((f) => f.id) ?? [],
  };
}

async function subscribe(deps: LibDeps, fam: PackFamily, on: boolean): Promise<void> {
  for (const p of on ? liveMembers(fam) : members(fam)) await deps.db.rpc.libSubSet({ pack: p.id, picked: on ? "all" : null });
  if (on) await deps.db.rpc.libSetFlag({ asked: true }).catch(() => {});
}

const statusIn = (fam: PackFamily, st: LibState): FamilyStatus => familyStatus(fam, st.packs, st.subs, st.failed);

function askFamily(cat: Catalog, ui: UiLang): PackFamily | null {
  const p = recommended(cat, ui);
  return p ? familyOf(families(cat.packs, ui), p.id) : null;
}

function FirstAsk({ fam, add, later, busy }: { fam: PackFamily; add: () => void; later: () => void; busy: boolean }) {
  const f = familyFacts(fam);
  return (
    <section className="h-card h-lib-ask" aria-labelledby="h-lib-ask-t">
      <h2 className="h-lib-name" id="h-lib-ask-t">
        {t("Download the common conditions library")}
      </h2>
      <p className="h-help">
        {t(
          "{n, plural, one {# condition} other {# conditions}} in {langs}, about {size}. The material stays on this device, and the Health Assistant cites it when it answers.",
          { n: f.n, langs: f.langs, size: sizeText(f.bytes) },
        )}
      </p>
      <div className="h-actions">
        <Button variant="primary" disabled={busy} onClick={add}>
          {t("Download")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={later}>
          {t("Not now")}
        </Button>
      </div>
    </section>
  );
}

const SHOWN_TOPICS = 3;

const stateText = (st: FamilyStatus): string | null =>
  st.s === "on"
    ? t("Downloaded")
    : st.s === "installing"
      ? t("Downloading…")
      : st.s === "failed"
        ? t("Download failed")
        : st.s === "partial"
          ? t("Incomplete")
          : st.s === "withdrawn"
            ? t("Taken down")
            : null;

function FamilyCard({
  fam,
  cat,
  ui,
  st,
  open,
  add,
  retry,
  busy,
}: {
  fam: PackFamily;
  cat: Catalog;
  ui: UiLang;
  st: FamilyStatus;
  open: () => void;
  add: () => void;
  retry: () => void;
  busy: boolean;
}) {
  const p = fam.main;
  const state = stateText(st);
  const names = topicNames(cat, familyPack(fam), ui);
  const more = names.length - SHOWN_TOPICS;
  const f = familyFacts(fam);
  const facts = [t("{n, plural, one {# disease} other {# diseases}}", { n: f.n }), f.langs, sizeText(f.bytes)].join(" · ");
  const action =
    st.s === "off" && p.status === "active"
      ? { label: t("Download"), run: add }
      : st.s === "partial"
        ? { label: t("Download all"), run: add }
        : st.s === "failed"
          ? { label: t("Try again"), run: retry }
          : null;
  return (
    <li className="h-lib-card">
      <div className="h-lib-main">
        <button type="button" className="h-lib-row" onClick={open}>
          <span className="h-lib-i" aria-hidden="true">
            <BookOpen />
          </span>
          <span className="h-lib-t">
            <span className="h-lib-head">
              <span className="h-lib-name">{p.title}</span>
              {state ? (
                <span className="h-lib-state" data-s={st.s}>
                  {st.s === "on" ? <Check aria-hidden="true" /> : null}
                  {state}
                </span>
              ) : null}
            </span>
            {names.length ? (
              <span className="h-lib-chips">
                {names.slice(0, SHOWN_TOPICS).map((n) => (
                  <span key={n} className="h-lib-chip">
                    {n}
                  </span>
                ))}
                {more > 0 ? <span className="h-lib-chip">{t("+{n, number}", { n: more })}</span> : null}
              </span>
            ) : null}
            <span className="h-m">{facts}</span>
            <span className="h-m">{[p.publisher.name, reviewText(p)].join(" · ")}</span>
          </span>
          <ChevronRight aria-hidden="true" />
        </button>
        {action ? (
          <Button variant={st.s === "off" ? "primary" : "secondary"} className="h-lib-add" disabled={busy} onClick={action.run}>
            {action.label}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function LibraryPage({ deps, db, first, back }: { deps: LibDeps; db: boolean; first: boolean; back: () => void }) {
  const ui = uiLangOf(lang());
  const [st, setSt] = useState<LibState | null>(null);
  const [view, setView] = useState<{ v: "list" } | { v: "pack"; id: string } | { v: "about" }>({ v: "list" });
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [linkBad, setLinkBad] = useState<"bad" | "offline" | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [checked, setChecked] = useState(false);
  const [lost, setLost] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const toast = useCallback((text: string, bad?: boolean) => deps.shell.toast(text, bad), [deps]);
  const reload = useCallback(async () => setSt(await loadState(deps)), [deps]);

  useEffect(() => {
    const id = deps.libLink.take();
    if (id) setWaiting(id);
  }, [deps]);

  const check = useCallback(async () => {
    const r = await deps.library.sync(true).catch(() => null);
    setLost(!r);
    setOffline(!r?.fetched);
    await reload().catch(() => {});
    setChecked(true);
  }, [deps, reload]);

  useEffect(() => {
    if (!db) return;
    let live = true;
    void reload();
    void deps.library.sync(true).then((r) => {
      if (!live) return;
      setLost(!r);
      setOffline(!r?.fetched);
      void reload()
        .catch(() => {})
        .then(() => live && setChecked(true));
    });
    return () => {
      live = false;
    };
  }, [db, deps, reload]);

  useEffect(() => {
    if (!waiting || !st?.catalog || first) return;
    setWaiting(null);
    if (st.catalog.packs.some((p) => p.id === waiting)) setView({ v: "pack", id: waiting });
    else setLinkBad("bad");
  }, [waiting, st, first]);

  const cat = st?.catalog ?? null;
  const allFams = useMemo(() => (cat ? families(cat.packs, ui) : []), [cat, ui]);
  const groups = useMemo(() => {
    if (!st) return { pub: [], exp: [] };
    const held = new Set([...st.packs.map((p) => p.id), ...st.subs.filter((s) => s.picked !== null).map((s) => s.pack)]);
    const holds = (f: PackFamily) => members(f).some((p) => held.has(p.id));
    return {
      pub: allFams.filter((f) => f.main.kind === "public" && (liveMembers(f).length > 0 || holds(f))),
      exp: allFams.filter((f) => f.main.kind === "expert" && holds(f)),
    };
  }, [allFams, st]);
  const statusFor = (fam: PackFamily): FamilyStatus => {
    const got: FamilyStatus = st ? statusIn(fam, st) : { s: "off" };
    return lost && got.s === "installing" ? { s: "failed" } : got;
  };

  const change = async (fam: PackFamily, on: boolean) => {
    const was = statusFor(fam).s;
    setBusy(true);
    try {
      await subscribe(deps, fam, on);
      setLost(!(await deps.library.sync(true)));
      const next = await loadState(deps);
      const now = statusIn(fam, next).s;
      if (!on && next.packs.some((p) => members(fam).some((m) => m.id === p.id))) toast(t("Couldn’t finish. Try again."), true);
      else if (!on) toast(t("Removed “{name}”", { name: fam.main.title }));
      else if (now !== "on") toast(t("Download failed"), true);
      else if (was === "off") setDone(fam.main.title);
      setSt(next);
    } catch {
      toast(t("Couldn't save it on this device."), true);
      await reload();
    }
    setBusy(false);
  };
  const retry = async () => {
    setBusy(true);
    await check();
    setBusy(false);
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
    const fam = familyOf(allFams, view.id);
    if (fam)
      return (
        <PackPage
          catalog={cat}
          fam={fam}
          status={statusFor(fam)}
          ui={ui}
          busy={busy}
          autoOn={!members(fam).some((p) => st.autoOff.includes(p.id))}
          back={() => setView({ v: "list" })}
          add={() => void change(fam, true)}
          remove={() => {
            setView({ v: "list" });
            void change(fam, false);
          }}
          setAuto={(on) =>
            void Promise.all(members(fam).map((p) => deps.db.rpc.libSetFlag({ pack: p.id, auto: on }))).then(reload, () => {})
          }
          retry={() => void retry()}
        />
      );
  }

  const card = (f: PackFamily) =>
    cat ? (
      <FamilyCard
        key={f.main.id}
        fam={f}
        cat={cat}
        ui={ui}
        st={statusFor(f)}
        open={() => setView({ v: "pack", id: f.main.id })}
        add={() => void change(f, true)}
        retry={() => void retry()}
        busy={busy}
      />
    ) : null;
  const stale = staleDays(st?.fetched ?? null, deps.now());
  const anyOn = !!st?.subs.some((x) => x.picked !== null);
  return (
    <div className="h-page h-lib">
      <TopBar
        title={t("Reference Library")}
        back="page"
        onBack={back}
        right={
          <Button variant="ghost" aria-label={t("About the library")} onClick={() => setView({ v: "about" })}>
            <Info />
          </Button>
        }
      />
      <p className="h-help">{t("The Health Assistant cites the libraries you add when it answers.")}</p>
      {done ? (
        <Banner
          action={
            <Button variant="ghost" onClick={() => deps.shell.go("health/chat")}>
              {t("Ask the Health Assistant")}
            </Button>
          }
        >
          {t("Downloaded “{name}”", { name: done })}
        </Banner>
      ) : null}
      {offline || (checked && !cat) ? (
        <p className={cat ? "h-help" : "h-help h-lib-off"} role="status">
          {t("Can't reach the library service right now. It will try again automatically.")}
        </p>
      ) : cat ? null : checked ? null : (
        <Placeholder shape="book">
          <Bar w="22%" h={18} />
          <BoneRows n={3} h={92} />
        </Placeholder>
      )}
      {checked && !cat ? (
        <Button variant="secondary" disabled={busy} onClick={() => void retry()}>
          {t("Try again")}
        </Button>
      ) : null}
      {stale !== null ? <p className="h-help">{t("Last checked {n, plural, one {# day} other {# days}} ago", { n: stale })}</p> : null}
      {groups.pub.length && st && cat ? (
        <section className="h-lib-sec" aria-labelledby="h-lib-pub">
          <h2 className="h-sect" id="h-lib-pub">
            {t("Public libraries")}
          </h2>
          <ul className="h-rows">{groups.pub.map((f) => card(f))}</ul>
        </section>
      ) : null}
      {groups.exp.length && st && cat ? (
        <section className="h-lib-sec" aria-labelledby="h-lib-exp">
          <h2 className="h-sect" id="h-lib-exp">
            {t("Expert")}
          </h2>
          <ul className="h-rows">{groups.exp.map((f) => card(f))}</ul>
        </section>
      ) : null}
      <MineSection rpc={deps.db.rpc} db={db} toast={toast} packsOn={anyOn} />
      <details className="h-lib-more" open={!!linkBad || undefined}>
        <summary>
          {t("Add a library by link")}
          <ChevronDown aria-hidden="true" />
        </summary>
        <form
          className="h-lib-link"
          onSubmit={(e) => {
            e.preventDefault();
            const id = packLink(link, deps.devicePrefix);
            if (id && cat?.packs.some((p) => p.id === id)) {
              setLink("");
              setLinkBad(null);
              setView({ v: "pack", id });
            } else setLinkBad(id && !cat ? "offline" : "bad");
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
              aria-invalid={!!linkBad || undefined}
              aria-describedby={linkBad ? "h-lib-link-err" : undefined}
              onChange={(e) => {
                setLink(e.currentTarget.value);
                setLinkBad(null);
              }}
            />
            <Button type="submit" variant="secondary" disabled={!link.trim()}>
              <LinkIcon aria-hidden="true" />
              {t("Open")}
            </Button>
          </div>
          {linkBad ? (
            <p className="h-warn" id="h-lib-link-err" role="alert">
              {linkBad === "offline"
                ? t("The list of libraries hasn’t loaded. Check your connection and try again.")
                : t("This link isn't valid.")}
            </p>
          ) : null}
        </form>
      </details>
    </div>
  );
}

export function ChatLibraryAsk({ deps }: { deps: LibDeps }) {
  const ui = uiLangOf(lang());
  const [fam, setFam] = useState<PackFamily | null>(null);
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let live = true;
    void loadState(deps).then((s) => {
      if (live && s.catalog && !s.asked && !s.subs.some((x) => x.picked !== null && x.pack.startsWith("public.")))
        setFam(askFamily(s.catalog, ui));
    });
    return () => {
      live = false;
    };
  }, [deps, ui]);
  if (!fam || gone) return null;
  return (
    <FirstAsk
      fam={fam}
      busy={busy}
      add={() =>
        void (async () => {
          setBusy(true);
          const ok = await subscribe(deps, fam, true).then(
            () => true,
            () => false,
          );
          setBusy(false);
          if (!ok) return deps.shell.toast(t("Couldn't save it on this device."), true);
          setGone(true);
          deps.shell.toast(t("Downloading the library. The Health Assistant uses it once it's ready."));
          await deps.library.sync(true);
          if (statusIn(fam, await loadState(deps)).s !== "on") deps.shell.toast(t("Download failed"), true);
        })()
      }
      later={() => {
        setGone(true);
        void deps.db.rpc.libSetFlag({ asked: true }).catch(() => {});
      }}
    />
  );
}

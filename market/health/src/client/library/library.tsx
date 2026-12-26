import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { BookOpen, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bar, Placeholder } from "../bones.tsx";
import type { LibDoc } from "../lib/health/db/library.ts";
import { Banner, Confirm } from "../parts.tsx";
import { addToLibrary, type LibraryAdded, type LibraryFail, type LibraryRpc } from "./library-flow.ts";

const t = domain("health");

const failText = (code: LibraryFail): string =>
  code === "too_big"
    ? t("The file is larger than 8 MB. Split it into smaller files.")
    : code === "unsupported"
      ? t("Only Markdown files (.md) can be imported.")
      : code === "empty"
        ? t("No text was found in this file.")
        : code === "save"
          ? t("Couldn't save it on this device.")
          : t("This file isn't UTF-8 text, so it can't be read.");

export function MineSection({
  rpc,
  db,
  toast,
  packsOn,
}: {
  rpc: LibraryRpc;
  db: boolean;
  toast: (text: string, bad?: boolean) => void;
  packsOn: boolean;
}) {
  const [docs, setDocs] = useState<LibDoc[] | "off" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<Extract<LibraryAdded, { ok: false }>[]>([]);
  const [asking, setAsking] = useState<LibDoc | null>(null);
  const [reset, setReset] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => setDocs(await rpc.libList().catch((): "off" => "off")), [rpc]);
  useEffect(() => {
    if (!db) return;
    void load();
    void rpc.libWasReset().then(setReset, () => {});
  }, [db, load, rpc]);

  const add = async (files: File[]) => {
    const bad: Extract<LibraryAdded, { ok: false }>[] = [];
    let added = 0;
    for (const f of files) {
      setBusy(f.name);
      const r = await addToLibrary(rpc, f);
      if (r.ok) added += r.fresh ? 1 : 0;
      else if (!bad.some((b) => b.name === r.name && b.code === r.code)) bad.push(r);
    }
    setBusy(null);
    setFailed(bad);
    if (added) {
      setReset(false);
      toast(t("{n, plural, one {# document added} other {# documents added}}", { n: added }));
    } else if (!bad.length) toast(t("Already in the library"));
    await load();
  };
  const remove = async (d: LibDoc) => {
    const gone = await rpc.libRemove({ id: d.id }).catch(() => false);
    pick.current?.nextElementSibling?.querySelector("button")?.focus();
    if (gone) toast(t("Removed “{name}”", { name: d.title ?? d.name }));
    else toast(t("Couldn't remove it. Try again."), true);
    await load();
  };

  return (
    <section className="h-lib-sec" aria-labelledby="h-lib-mine">
      <h2 className="h-sect" id="h-lib-mine">
        {t("My documents")}
      </h2>
      <div className="h-card h-lib-mine">
        <div className="h-lib-mine-h">
          <p className="h-help">
            {t(
              "Import guidelines, textbooks or drug labels in Markdown format (.md). The Health Assistant can search them on this device when it answers.",
            )}
          </p>
          <Confirm
            open={asking !== null}
            onOpenChange={(o) => {
              if (!o) setAsking(null);
            }}
            title={t("Remove “{name}”?", { name: asking?.title ?? asking?.name ?? "" })}
            description={t("The assistant stops using it. Import the file again to bring it back.")}
            cancelLabel={t("Cancel")}
            actionLabel={t("Remove")}
            danger
            onAction={() => {
              const d = asking;
              setAsking(null);
              if (d) void remove(d);
            }}
          />
          <input
            ref={pick}
            type="file"
            accept=".md,.markdown,text/markdown"
            multiple
            hidden
            aria-label={t("Choose documents to import")}
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) void add(files);
            }}
          />
          <div className="h-actions">
            <Button variant="secondary" disabled={!db || busy !== null || docs === "off"} onClick={() => pick.current?.click()}>
              <Upload aria-hidden="true" />
              {t("Import Documents")}
            </Button>
          </div>
        </div>
        <p className="h-help" role="status">
          {busy ? t("Importing “{name}”…", { name: busy }) : ""}
        </p>
        {reset ? (
          <Banner
            tone="warn"
            action={
              <Button
                variant="ghost"
                onClick={() => {
                  setReset(false);
                  void rpc.libResetSeen().catch(() => {});
                }}
              >
                {t("Got it")}
              </Button>
            }
          >
            {t("The library on this device was cleared. Import your documents again.")}
          </Banner>
        ) : null}
        {failed.length ? (
          <div role="alert" className="h-lib-failed">
            {failed.map((f) => (
              <p className="h-warn" key={`${f.code}:${f.name}`}>
                {t("“{name}” was not imported: {why}", { name: f.name, why: failText(f.code) })}
              </p>
            ))}
          </div>
        ) : null}
        {docs === null ? (
          <Placeholder>
            <Bar w="24%" h={20} />
            <Bar w="70%" h={20} />
          </Placeholder>
        ) : docs === "off" ? (
          <p className="h-warn" role="alert">
            {t(
              "The library can't be opened on this device right now. Reload the page; if it keeps failing, free up storage on this device.",
            )}
          </p>
        ) : docs.length ? (
          <ul className="h-lib-list">
            {docs.map((d) => (
              <li key={d.id} className="h-lib-doc">
                <span className="h-lib-i" aria-hidden="true">
                  <BookOpen />
                </span>
                <div className="h-lib-t">
                  <p className="h-lib-name">{d.title ?? d.name}</p>
                  <p className="h-m">
                    {[d.source, d.date, t("{n, plural, one {# passage} other {# passages}}", { n: d.parts }), fmt.date(d.added)]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <button
                  type="button"
                  className="h-lib-x"
                  aria-label={t("Remove “{name}”", { name: d.title ?? d.name })}
                  onClick={() => setAsking(d)}
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : packsOn ? null : (
          <div className="h-lib-none">
            <p className="h-lib-name">{t("No documents yet")}</p>
            <p className="h-help">{t("Medical knowledge in answers then comes from the model alone.")}</p>
          </div>
        )}
        <div className="h-lib-note">
          <p>
            {t(
              "Documents are stored on this device in plain text, for faster search. To protect your privacy, do not import personal records.",
            )}
          </p>
          <p>{t("Imported files go into your encrypted backup (up to 64 MB in total).")}</p>
        </div>
      </div>
    </section>
  );
}

/* 档案馆's block on an event's page (the place "events.materials"), as V0.2's index.js filled it (os.fill): the event's
   channel, its newest open items that are not private, up to six thumbnails, and 全部 / 添加素材 for those who may add.
   The page gives `sub`, the event's ref; its channel is the one whose `ref` it is. Pictures are shown by their CID
   (pic.tsx), where V0.2 drew <img src>. Redrawn when the archive or the calendar changes. A link is a line under the
   thumbnails, its title and host, not a square with a few words in its corner. */
import { useTick } from "../../v02/lib/live.jsx";
import { domain } from "../../v02/lib/i18n.js";
import { linkParts } from "./lib/arc.js";
import { clock } from "./lib/tape.js";
import { Pic } from "./pic.tsx";
import "./archive.css";

const t = domain("archive");

/* The event's channel: by its ref (the event page's `sub`), or by its own id */
const chanOf = (w, sub) => w.chans.get(sub) || [...w.chans.values()].find((c) => c.kind === "event" && c.ref === sub);
const docLabel = (b) => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");

function Thumb({ os, api, c, b }) {
  const href = `/archive/c/${c.id}/b/${b.id}`;
  const pic = { os };
  if (b.kind === "image" && b.pic) return <a className="arm-t" href={href}><Pic api={pic} b={b} alt={b.title} loading="lazy" /></a>;
  if (b.kind === "audio") return <a className="arm-t aud" href={href}><span><i></i><b>{clock(b.dur)}</b></span></a>;
  if (b.kind === "file" || b.kind === "deck") {
    const f = b.kind === "deck" ? api.flipFor(b, api.world()) : null;
    const dur = f ? f.end - f.flips[0][0] : 0;
    const n = b.kind === "file" ? [docLabel(b), t("{n} 页", { n: b.pages })].join(" · ") : [t("{n} 页", { n: b.pages }), dur ? clock(dur) : ""].filter(Boolean).join(" · ");
    return b.pic ? <a className="arm-t dk" href={href}><Pic api={pic} b={b} alt={b.title} loading="lazy" /><b>{n}</b></a>
      : <a className="arm-t txt dk" href={href}><span>{b.title}<br /><b>{n}</b></span></a>;
  }
  return <a className="arm-t txt" href={href}><span>{b.body || b.title}{b.kind === "qa" ? <><br /><b>▲ {b.ups}{b.done ? " · " + t("已答") : ""}</b></> : null}</span></a>;
}

/* A link: its title and its site or host, one line each, wrapped whole */
function LinkLine({ c, b }) {
  const lp = linkParts(b);
  return <a className="arm-lk" href={`/archive/c/${c.id}/b/${b.id}`}><b>{lp.main}</b><span>{b.site || lp.host}</span></a>;
}

export function Materials({ os, api, sub }) {
  useTick(os, ["arc/*", "ev/*"], { also: [api.watch] });
  const w = api.world(), c = sub ? chanOf(w, sub) : undefined;
  const items = c?.kind === "event" ? c.list.filter((x) => x.block).map((x) => w.blocks.get(x.block)).filter((b) => b && b.state === "open" && !b.private) : [];
  if (!c || (!items.length && !api.canAdd(c, w))) return null;
  const shown = items.slice(0, 6), thumbs = shown.filter((b) => b.kind !== "link"), links = shown.filter((b) => b.kind === "link");
  return <div className="arm"><div className="arm-h"><h4>{t("素材")}</h4><a href={"/archive/c/" + c.id}>{items.length ? t("全部 {n}", { n: items.length }) : t("添加素材")}</a></div>
    {thumbs.length ? <div className="arm-g">{thumbs.map((b) => <Thumb key={b.id} os={os} api={api} c={c} b={b} />)}</div> : null}
    {links.length ? <div className="arm-lks">{links.map((b) => <LinkLine key={b.id} c={c} b={b} />)}</div> : null}</div>;
}

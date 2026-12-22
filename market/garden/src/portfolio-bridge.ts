const LEGACY_DEFAULTS =
  ':where(body){--lib-bg:var(--paper,#f7f6f1);--lib-ink:var(--ink,#141718);--lib-accent:var(--tint,#1e4885);--lib-rule:color-mix(in srgb,var(--lib-ink) 22%,transparent);--lib-head:inherit;--lib-font:"Helvetica Neue",Arial,sans-serif}';

function readerStyle(css: string): string {
  return css
    .replaceAll("var(--lib-bg)", "var(--lib-bg,var(--paper,#f7f6f1))")
    .replaceAll("var(--lib-rule)", "var(--lib-rule,color-mix(in srgb,var(--lib-ink) 22%,transparent))")
    .replaceAll("var(--lib-ink)", "var(--lib-ink,var(--ink,#141718))")
    .replaceAll("var(--lib-accent)", "var(--lib-accent,var(--tint,#1e4885))")
    .replaceAll("var(--lib-font)", 'var(--lib-font,"Helvetica Neue",Arial,sans-serif)');
}

export function refreshPortfolioStyle(css: string): string {
  return css.trimStart().startsWith(LEGACY_DEFAULTS) ? readerStyle(css.replace(LEGACY_DEFAULTS, "")) : css;
}

const READER_CSS = `body:has(#reading[open]){overflow:hidden}
[data-view],[data-open]{cursor:pointer}
#reading{position:fixed;inset:0;z-index:215;margin:0;border:0;padding:0;width:100%;max-width:none;max-height:none;height:100dvh;background:var(--lib-bg);color:var(--lib-ink);font:400 17px/1.48 var(--lib-font);overscroll-behavior:contain;overflow:auto;scroll-padding-block-start:0;overflow-anchor:none}
#reading::backdrop{background:var(--lib-bg)}
#reading p,#reading h2,#reading h3,#reading h4,#reading blockquote,#reading figure,#reading span,#reading time,#reading div,#reading button{overflow-wrap:anywhere}
#reading button{font:inherit;letter-spacing:inherit;text-align:inherit;background:transparent;color:inherit;border:0;border-radius:0;display:inline-flex;align-items:center;justify-content:space-between;gap:.65em;line-height:1.3;padding:4px 0;min-height:42px;cursor:pointer}
#reading button:disabled{opacity:.4;cursor:default}
#reading button:not(:disabled):hover{text-decoration:underline;text-underline-offset:5px}
#reading button svg{width:17px;height:17px;flex-shrink:0}
#reading .lb-bar{position:sticky;top:0;z-index:6;background:var(--lib-bg);color:var(--lib-ink);min-height:76px;padding:4px max(5vw,(100% - 1420px)/2);display:flex;align-items:center;justify-content:space-between;gap:22px;border-bottom:1px solid var(--lib-rule);font-size:15px}
.lb-bar .lb-owner{display:flex;align-items:center;gap:13px;font-weight:600;letter-spacing:-.03em}
.lb-owner img{width:36px;height:36px;border-radius:50%;object-fit:cover}
.lb-bar .lb-actions{display:flex;align-items:center;gap:clamp(15px,2vw,39px)}
#reading [aria-current=true]{color:var(--lib-accent);text-decoration:underline;text-underline-offset:6px}
#reading .lb-close{display:grid;place-items:center;font-size:30px;font-weight:300;min-width:35px;line-height:1;padding:0}
#reading .lb-back{gap:10px}
#reading .lb-back svg{transform:rotate(180deg)}
#reading .lb-in{width:min(1120px,88vw);margin:0 auto;padding:6.5vh 0 12vh}
#reading .lb-type,#reading .lb-date{font:500 12px/1.5 var(--lib-font);letter-spacing:.09em;text-transform:uppercase;color:var(--lib-accent);display:block}
#reading .lb-type{margin-bottom:12px}
#reading .lb-title{font-family:var(--lib-head);font-weight:var(--lib-weight,500);font-size:clamp(42px,5.5vw,94px);line-height:1.02;letter-spacing:var(--lib-kern,-.05em);margin:0 0 .55em;text-wrap:balance;max-width:20em}
#reading .lb-unit{border-top:1px solid var(--lib-ink);padding:20px 0 0}
#reading .lb-info{font-size:clamp(19px,1.9vw,28px);max-width:33em;line-height:1.48;letter-spacing:-.025em;text-wrap:pretty}
#reading .lb-by{font-size:16px;line-height:1.45;display:flex;gap:22px;align-items:center;margin:26px 0 0;flex-wrap:wrap}
#reading .lb-note{font-size:14px;line-height:1.5;margin:10px 0 0;opacity:.78}
#reading .lb-article{display:grid;margin:54px 0 0;grid-template-columns:minmax(140px,222px) minmax(0,715px);gap:clamp(45px,6.3vw,118px);align-items:start;border-top:1px solid var(--lib-rule);padding-top:46px}
#reading .lb-nav{align-self:start;position:sticky;top:107px;max-height:calc(100dvh - 137px);overflow:auto;font-size:14px;scrollbar-width:thin;padding:0 14px 0 0}
#reading .lb-nav button{display:block;width:100%;text-align:left;font-size:14px;letter-spacing:-.01em;border-top:1px solid var(--lib-rule);padding:11px 1px;line-height:1.45}
#reading .lb-text{font-family:var(--prose,Georgia,"Times New Roman",serif);font-size:clamp(20px,1.46vw,25px);line-height:1.72;min-width:0;text-wrap:pretty}
#reading .lb-text h3{font-family:var(--lib-head);font-weight:var(--lib-weight,500);font-size:clamp(31px,3.1vw,54px);line-height:1.14;letter-spacing:-.035em;margin:0 0 27px;max-width:21em;text-wrap:balance}
#reading .lb-text h4{font-weight:600;font-size:1.12em;line-height:1.4;letter-spacing:-.015em;margin:1.6em 0 .7em}
#reading .lb-text section{padding:0 0 2.35em;scroll-margin:10px;display:flow-root}
#reading .lb-text p{margin:0 0 1.25em}
#reading .lb-text blockquote{padding:3px 0 3px 24px;border-left:2px solid var(--lib-accent);margin:1.6em 0;font-size:1.13em}
#reading .lb-text li{margin-bottom:.65em}#reading .lb-text ol,#reading .lb-text ul{padding-left:1.4em;margin:0 0 1.25em}
#reading .lb-text .lb-note{font-family:var(--lib-font);font-size:16px}
#reading .lb-text figure{margin:1.7em 0 1.6em;font:14px/1.55 var(--lib-font)}
#reading .lb-text figure img{display:block;width:100%;height:auto;aspect-ratio:var(--ratio,16/9);object-fit:contain;border:0;background:color-mix(in srgb,var(--lib-ink) 3%,var(--lib-bg))}
#reading .lb-text figcaption{margin-top:13px;opacity:.77;text-align:left}
#reading .lb-text:lang(zh){font-family:"Songti SC","STSong","Noto Serif CJK SC","SimSun",serif;line-height:1.92;letter-spacing:.025em}
#reading :is(.lb-title,h3,h4):lang(zh){line-height:1.28;letter-spacing:.015em}
#reading :is(.lb-title,h3,h4):lang(th){font-family:var(--lib-font);line-height:1.35;letter-spacing:0}
#reading .lb-prog{position:absolute;left:0;bottom:-1px;height:2px;width:var(--read,0%);background:var(--lib-accent);transition:width .14s}
@media(max-width:760px){
#reading .lb-in{width:88%;padding:40px 0 69px}
#reading .lb-bar{gap:10px;min-height:64px;padding:4px 5%}
#reading .lb-bar,.lb-bar .lb-actions{font-size:14px;gap:13px}
.lb-bar .lb-owner span{display:none}.lb-owner img{width:30px;height:30px}
#reading .lb-close{min-width:26px}#reading .lb-back{font-size:0;gap:0;justify-content:center;min-width:30px}
#reading .lb-title{font-size:clamp(36px,9vw,52px)}
#reading .lb-article{grid-template-columns:1fr;margin-top:30px;padding-top:29px;gap:18px}
#reading .lb-text{font-size:19px}
#reading .lb-nav{display:none}
#reading .lb-text figure{margin-inline:0}
#reading .lb-by{margin-top:12px;gap:8px 18px}
}
@media(max-width:335px){#reading .lb-actions{gap:8px;font-size:12px}}
#reading button.lb-figure{width:100%;display:block;padding:0;cursor:zoom-in}
#reading[data-page="event"]{width:min(690px,90vw);height:max-content;max-height:min(91dvh,940px);margin:auto;border-radius:var(--event-radius,0);background:var(--event-bg,var(--lib-bg));box-shadow:0 28px 100px #0003}
#reading[data-page="event"]::backdrop{background:#12162268;backdrop-filter:blur(12px)}
#reading[data-page="event"] .lb-bar{padding:8px clamp(22px,4vw,46px);min-height:68px;background:var(--event-bg,var(--lib-bg))}
#reading[data-page="event"] .lb-in{padding:clamp(30px,4vw,46px);width:auto}
#reading[data-page="event"] .lb-title{font-size:clamp(33px,3.55vw,52px);margin:.28em 0 .55em;max-width:none}
#reading[data-page="event"] .lb-info,#reading .lb-location{font-size:16px;font-weight:500;letter-spacing:-.015em}
#reading .lb-location{font-size:15px;margin:4px 0 0}
#reading .lb-description{font-size:17px;line-height:1.52;letter-spacing:-.012em;margin-top:21px;white-space:pre-line}
#reading #lb-signup{background:var(--lib-accent);color:var(--lib-bg);justify-content:center;padding:15px 22px;font-weight:500;width:100%;margin-top:24px;border-radius:var(--event-radius,0)}
#reading [hidden]{display:none!important}
@media(max-width:760px){#reading[data-page="event"] .lb-in{padding:28px 24px}#reading[data-page="event"] .lb-bar{padding:6px 20px}#reading[data-page="event"]{max-height:89dvh;width:92vw}#reading[data-page="event"] .lb-title{font-size:33px}#reading[data-page="event"] .lb-description{font-size:16px}#reading .lb-choice{gap:15px}}
.loc{display:inline-flex;align-items:center;position:relative;vertical-align:middle;line-height:1.3;color:var(--lib-ink);font:500 15px var(--lib-font);text-align:left;z-index:12}
.loc button.loc-trigger,#reading .loc button.loc-trigger{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px;padding:0;text-decoration:none;white-space:nowrap;letter-spacing:0;font:500 14px var(--lib-font);color:inherit}
.loc-trigger svg{flex:none;width:17px;height:17px}
.loc button.loc-trigger:hover,#reading .loc button.loc-trigger:hover,.loc-trigger[aria-expanded=true]{color:var(--lib-accent);text-decoration:none}
.loc .loc-choices{position:absolute;right:-9px;top:calc(100% + 6px);z-index:15;display:grid;width:180px;border-radius:var(--event-radius,13px);box-shadow:0 10px 42px #0002,0 2px 4px #0001;padding:6px;background:var(--lib-bg);color:var(--lib-ink);border:1px solid var(--lib-rule);overflow:hidden}
.loc .loc-choices button,#reading .loc .loc-choices button{padding:0 14px;display:flex;gap:12px;justify-content:space-between;align-items:center;min-height:46px;text-align:left;font-size:15px;line-height:1.5;text-decoration:none;letter-spacing:0;background:none;white-space:nowrap;border-radius:var(--event-radius,7px)}
.loc .loc-choices button:is(:hover,:focus-visible),#reading .loc .loc-choices button:is(:hover,:focus-visible){background:color-mix(in srgb,var(--lib-accent) 8%,var(--lib-bg));text-decoration:none}
.loc .loc-choices button:focus-visible{outline-offset:-3px}
.loc .loc-choices button[aria-checked=true],#reading .loc .loc-choices button[aria-checked=true]{color:var(--lib-accent);font-weight:600}
header:has(.loc){z-index:20}
#reading .lb-event-list{margin-top:52px;border-bottom:1px solid var(--lib-rule)}
#reading .lb-event-list .lb-unit{padding:0;border-color:var(--lib-rule)}
#reading .lb-row{display:grid;width:100%;grid-template-columns:minmax(120px,17%) minmax(0,1fr) minmax(95px,auto);gap:3.2vw;align-items:center;min-height:110px;padding:28px 0;text-align:left}
#reading .lb-row:hover{text-decoration:none}
#reading .lb-row:hover .lb-h{color:var(--lib-accent)}
#reading .lb-row .lb-h{font:var(--lib-weight,500) clamp(24px,2.7vw,40px)/1.18 var(--lib-head);letter-spacing:-.043em}
#reading .lb-row .lb-act{font-size:14px;display:flex;align-items:center;gap:13px;color:var(--lib-accent);white-space:nowrap}
#reading .lb-row .lb-date{color:var(--lib-ink);font-size:13px;letter-spacing:.025em}
#reading .lb-row .lb-h:lang(zh),#reading .lb-row .lb-h:lang(th){line-height:1.44;letter-spacing:0}
#reading .lb-text figure img:not([src]){visibility:hidden}
@media(max-width:760px){
.loc button.loc-trigger,#reading .loc button.loc-trigger{font-size:13px;gap:4px}
#reading .lb-row{grid-template-columns:minmax(0,1fr) auto;gap:12px 18px;min-height:0;padding:22px 0 32px}
#reading .lb-row .lb-h{grid-row:2;grid-column:1/-1;font-size:27px}
#reading .lb-row .lb-date{font-size:12px}#reading .lb-row .lb-act{font-size:13px;gap:6px;justify-self:end}
#reading .lb-event-list{margin-top:31px}.loc-choices{min-width:160px}
}
@media(max-width:395px){#reading .lb-bar .loc-trigger svg{display:none}header .loc-trigger svg{width:15px;height:15px}}
@media(max-width:355px){.loc-trigger svg{display:none}}
#reading .lb-text .lb-figure{aspect-ratio:var(--shape,16/9);width:100%;overflow:hidden}
#reading .lb-text .lb-figure img{aspect-ratio:inherit;width:100%;height:100%;object-fit:contain}
#reading .lb-text .lb-figure img:not([src]){visibility:hidden}
#reading .lb-text section,#reading .lb-text [data-at]{scroll-margin-top:calc(20px + var(--toolbar,80px))}
#reading .lb-start{min-width:0;display:flex;gap:22px;align-items:center}
#reading button.lb-owner{display:inline-flex;align-items:center;justify-content:flex-start;gap:13px;font-size:15px;font-weight:600;letter-spacing:-.03em;min-height:44px;min-width:40px;line-height:1.25;text-decoration:none;padding:1px 0}
#reading .lb-owner span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
#reading button.lb-owner:hover span{text-decoration:underline;text-underline-offset:4px}
#reading .lb-owner img{width:36px;height:36px;margin:0;object-fit:cover;flex:none;border-radius:50%}
#reading button.lb-back,#reading button.lb-close{min-height:44px;min-width:40px}
#reading button.lb-back{flex:none}
#reading .lb-actions{flex:none}
#reading button.lb-back svg{font-size:17px}
#reading[data-page=event] button[data-view]{display:none}
@media(max-width:760px){
#reading .lb-start{gap:2px}
#reading button.lb-owner{gap:8px;font-size:14px}
#reading .lb-owner img{width:32px;height:32px}
#reading .lb-bar{padding-inline:4vw;gap:6px}
#reading .lb-back span{display:none}
#reading .lb-bar .lb-actions{gap:11px}
#reading:not([data-page=event]) .lb-owner img+span{display:none}
#reading[data-page=event] .lb-owner span{display:block}
#reading[data-page=article] .lb-bar [data-view]{display:none}
#reading[data-page=article] .lb-owner img+span{display:block}
#reading:not([data-page=article]):not([data-page=event]) .lb-owner span:only-child{max-width:19vw}
}
@media(max-width:380px){
#reading .lb-bar .lb-actions{gap:7px}
#reading[data-page=event] .lb-bar{padding-inline:10px}
#reading .lb-owner{max-width:48vw}
}
:where([data-garden-tools]){display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:1.25em;padding:1.1em 4%}
:where([data-garden-tools]) [data-garden-home]{margin-inline-end:auto;color:inherit;text-decoration:none}
:where([data-garden-tools]) button{color:inherit;appearance:none;background:none;font:inherit;border:none;padding:0;min-height:44px}
#reading .lb-bar{background:var(--mast-bg,var(--lib-bg));color:var(--mast-ink,var(--lib-ink));min-height:var(--mark-h,76px);gap:12px}
#reading:not([data-page=event]) .lb-bar{padding-inline:var(--mark-x,5vw)}
#reading .lb-bar .lb-owner[data-identity]{max-width:none;min-width:0;white-space:nowrap;overflow:visible}
#reading .lb-bar .lb-owner[data-identity] span{max-width:none;display:initial;overflow:visible}
#reading .lb-bar .lb-owner[data-identity]:hover,#reading .lb-bar .lb-owner[data-identity]:hover span{text-decoration:none}
#reading .lb-bar button.lb-close{min-width:32px;justify-content:center;font-size:26px;font-family:Arial,sans-serif}
#reading .lb-bar .lb-back{gap:7px;font-size:14px}
#reading .lb-bar .lb-actions{align-items:center;gap:var(--tabs-gap,clamp(15px,2.2vw,34px))}
#reading .lb-bar .lb-actions .lb-close{font-weight:300}
#reading .lb-bar.lb-tight [data-view],#reading .lb-bar.lb-tight .lb-back span,#reading .lb-bar.lb-small .lb-back{display:none}
#reading .lb-row .lb-subject{display:grid;gap:12px}
#reading .lb-stats,#reading .lb-chap-head{font:500 13px/1.6 var(--lib-font);letter-spacing:.065em;color:var(--lib-accent)}
#reading .lb-row .lb-date{display:flex;gap:10px;align-items:baseline;text-transform:none}
#reading .lb-row .lb-day{font:var(--lib-weight,500) 30px/1.1 var(--lib-head);letter-spacing:-.035em;font-variant-numeric:tabular-nums}
#reading .lb-unit:has([data-kind=upcoming],[data-kind=live]) .lb-date{color:var(--lib-accent)}
#reading .lb-jacket,#reading .lb-front{position:relative;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto);align-items:center;gap:3vw}
#reading .lb-jacket .lb-title{font-size:clamp(68px,9.3vw,148px);margin:0 0 .15em}
#reading .lb-front .lb-title{font-size:clamp(44px,4.9vw,82px);margin:0;text-wrap:balance}
#reading .lb-front{margin-bottom:32px}
#reading .lb-illustration{width:clamp(165px,32vw,454px);height:clamp(124px,17vw,245px);pointer-events:none}
#reading .lb-front .lb-illustration{width:clamp(120px,23vw,305px)}
#reading :is(.lb-illustration,.lb-seal) :is(svg,img){display:block;height:100%;width:100%;object-fit:contain}
#reading .lb-invite{display:flex;justify-content:space-between;align-items:center;margin-block-end:1.2em}
#reading .lb-seal:not(:empty){width:108px;height:60px}
#reading .lb-nav{top:calc(var(--toolbar,74px) + 26px);scrollbar-width:none}
#reading .lb-chap-head{margin-bottom:16px}
#reading .lb-chapters{display:none}
#reading .lb-by{justify-content:flex-start;gap:34px}
#reading .lb-nav button[aria-current=location]{color:var(--lib-accent);font-weight:600}
#reading .lb-text h3:lang(zh),#reading .lb-front .lb-title:lang(zh){line-height:1.38;letter-spacing:0}
#reading .lb-text figcaption{line-height:1.65}
#reading .lb-article{align-items:start}
#reading .lb-info{max-width:42em;letter-spacing:-.012em}
#reading .lb-bar .lb-actions .loc-trigger{min-height:44px}
:where([data-garden-portfolio="events"])>button[data-garden-more]{display:inline-flex;align-items:center;gap:.65em;min-height:44px;max-width:100%;margin-top:12px;padding:6px 0;background:transparent;border:0;color:inherit;font:inherit;text-align:start;text-decoration:underline;text-underline-offset:.3em}
:where([data-garden-agenda]){font-family:var(--lib-font);margin:clamp(44px,7vw,96px) 6%;color:var(--lib-ink)}
:where([data-garden-agenda]) [data-collection-title]{font:var(--lib-weight,500) clamp(34px,5vw,80px)/1.2 var(--lib-head);letter-spacing:var(--lib-kern,-.03em);margin:0 0 .65em}
:where([data-garden-agenda]) button[data-open]{display:grid;grid-template-columns:minmax(125px,17%) minmax(0,1fr) auto;align-items:center;text-align:left;gap:2.4vw;min-height:72px;width:100%;padding:1.8em 0;color:inherit;font:500 14px/1.5 var(--lib-font);background:transparent;border:0;border-top:1px solid var(--lib-rule)}
:where([data-garden-agenda]) [data-title]{font:var(--lib-weight,500) clamp(22px,2.1vw,36px)/1.3 var(--lib-head)}
:where([data-garden-agenda]) [data-action],:where([data-garden-agenda]) button:hover [data-title]{color:var(--lib-accent)}
@media(max-width:760px){
 #reading .lb-bar{min-height:var(--mark-h,62px);gap:8px}
 #reading .lb-bar .lb-actions{column-gap:12px!important}
 #reading .lb-bar button.lb-close{min-width:26px;font-size:23px}
 #reading .lb-bar button.lb-back{gap:0;min-width:29px}
 #reading .lb-jacket .lb-title{font-size:clamp(44px,11vw,78px)}
 #reading .lb-front .lb-title{font-size:clamp(32px,7.8vw,54px);line-height:1.14}
 #reading .lb-jacket:lang(th) .lb-title{font-size:clamp(34px,9vw,64px)}
 #reading .lb-front{grid-template-columns:1fr;gap:20px;margin:0 0 20px}
 #reading .lb-jacket .lb-illustration{width:29vw;height:24vw}
 #reading .lb-front .lb-illustration{width:100%;height:26vw}
 #reading .lb-row .lb-subject{grid-row:2;grid-column:1/-1}
 #reading .lb-row .lb-date{gap:7px}
 #reading .lb-row .lb-day{font-size:22px}
 #reading .lb-chapters{display:block;max-width:100%;font-size:15px;line-height:1.45}
 #reading .lb-chapters summary{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer;list-style:none;font-weight:600}
 #reading .lb-chapters summary span{font-size:13px;color:var(--lib-accent);font-weight:400}
 #reading .lb-chapters summary::after{content:"+";font-size:23px;margin-left:auto;color:var(--lib-accent)}
 #reading .lb-chapters[open] summary::after{content:"−"}
 #reading .lb-chapters button{width:100%;display:block;text-align:left;padding:10px 0;border-top:1px solid var(--lib-rule)}
 #reading .lb-chapters [aria-current=location]{color:var(--lib-accent)}
 #reading .lb-article{padding-top:8px;gap:25px}
 #reading .lb-by{gap:12px 24px;font-size:15px;justify-content:flex-start}
 :where([data-garden-agenda]) button[data-open]{grid-template-columns:1fr auto;gap:10px 12px}
 :where([data-garden-agenda]) [data-title]{grid-row:2;grid-column:1/-1}
}
@media(max-width:365px){#reading .lb-bar .lb-actions{column-gap:8px!important}}
#reading .lb-by button[data-garden-home]{color:inherit;font:inherit;text-align:left;padding:0;min-height:44px;letter-spacing:inherit;text-decoration:underline;text-decoration-thickness:1px;text-decoration-color:var(--lib-rule);text-underline-offset:.29em}
#reading .lb-by button[data-garden-home]:is(:hover,:focus-visible){color:var(--lib-accent);text-decoration-color:currentColor}
#reading,#reading *,[data-locale] *{box-sizing:border-box}
#reading :where(p,h2,h3,h4,blockquote,figure,ul,ol){margin:0}
#reading button,[data-locale] button,[data-garden-portfolio] button,[data-garden-portfolio]:is(button){cursor:pointer}
#reading button,[data-locale] button{background:transparent;appearance:none;border:none;color:inherit}
[data-garden-portfolio][hidden],[data-locale] [hidden]{display:none!important}
#reading :focus-visible,[data-locale] :focus-visible{outline:2px solid currentColor;outline-offset:2px}
#reading .lb-close,#reading .lb-back{min-height:44px;min-width:40px}
#reading button[data-view]{min-height:44px}
#reading .lb-siblings{margin-top:3em;padding-top:1.5em;border-top:1px solid var(--lib-rule);display:grid;gap:6px}
#reading button.lb-sibling{width:100%;padding:12px 0;border-bottom:1px solid var(--lib-rule);font:500 17px/1.4 var(--lib-head);color:var(--lib-ink)}
#reading button.lb-sibling:hover{color:var(--lib-accent)}
#reading .lb-credit{display:inline-flex;align-items:baseline;gap:.55em;flex-wrap:wrap}
#reading .lb-role{font:500 12px/1.4 var(--lib-font);letter-spacing:.08em;text-transform:uppercase;color:var(--lib-accent)}
#reading .lb-names{display:inline-flex;align-items:baseline;flex-wrap:wrap}
#reading .lb-source{max-width:46em}
`;

export const PORTFOLIO_BRIDGE = String.raw`<style data-portfolio-style>
${readerStyle(READER_CSS)}</style>
<script data-portfolio-bridge>
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s),
    $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (str) =>
    String(str ?? "").replace(/[&<>"']/g, (l) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[l]);

  const author = $('meta[property="og:site_name"]')?.content || $('[data-bind="profile.name"]')?.textContent || document.title;

  const locales = ["en", "zh-Hans", "th"];
  const previewLanguage = /(?:^|[?&])garden-lang=(en|zh|th)(?:&|$)/i.exec(location.search)?.[1];
  const preferredLanguage = (previewLanguage || globalThis.navigator?.language || "en").split(/[-_]/)[0].toLowerCase();
  let lang = preferredLanguage === "zh" ? 1 : preferredLanguage === "th" ? 2 : 0;
  const tr = (en, zh, th) => [en, zh, th][lang] || en;
  const localize = (value) => (Array.isArray(value) ? value[lang] || value[0] : value);
  const pageName = () => esc(localize(author));
  const navLabel = () => tr("Events", "活动", "กิจกรรม"),
    articlesLabel = () => tr("Articles", "文章", "บทความ");
  const unitLabel = () => tr("Article", "文章", "บทความ"),
    recapLabel = () => tr("Recap", "回顾稿", "บทสรุป"),
    eventLabel = () => tr("Event", "活动", "กิจกรรม");
  const arrow =
    '<svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M2 10h15m-6-6 6 6-6 6" stroke="currentColor" stroke-linejoin="round" stroke-width="1.5"/></svg>';
  const lg = () =>
    '<span class="loc"><button type="button" aria-haspopup="menu" class="loc-trigger" aria-expanded="false" aria-label="' +
    tr("Language, English", "语言，简体中文", "ภาษา ไทย") +
    '"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.4" ry="8"/><path d="M2 10h16"/></svg><span>' +
    tr("EN", "中文", "ไทย") +
    '</span></button><span class="loc-choices" role="menu" hidden>' +
    ["English", "简体中文", "ไทย"]
      .map(
        (t, i) =>
          '<button type="button" data-lang-index="' +
          i +
          '" lang="' +
          locales[i] +
          '" role="menuitemradio" aria-checked="' +
          (i === lang) +
          '">' +
          t +
          '<span aria-hidden="true">' +
          (i === lang ? "✓" : "") +
          "</span></button>",
      )
      .join("") +
    "</span></span>";
  const trig = (entry) => 'type="button" data-open="' + esc(typeof entry === "string" ? entry : entry.id) + '"';
  function formatDate(e, options, stamp = e.at) {
    const locale = tr("en-GB", "zh-CN", "th-TH-u-ca-gregory");
    const date = new Date(stamp);
    if (!Number.isFinite(date.getTime())) return "";
    try {
      return new Intl.DateTimeFormat(locale, { ...options, timeZone: e.zone || "UTC" }).format(date);
    } catch {
      return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(date);
    }
  }
  const timed = (v, format) => formatDate(v, format);
  const day = (v, f = { day: "numeric", month: "short", year: "numeric" }) => timed(v, f);
  const getDialog = () => $("#reading");
  function titleOf(entry) {
    return esc(entry.title);
  }
  const address = (entry) => entry.id.split("?")[0];
  const sameEdition = (a, b) => address(a) === address(b);
  let feed = { events: [], articles: [] },
    port,
    hostV2 = null,
    pendingRestore = null,
    n = 0,
    requests = new Map(),
    stack = [],
    all = [],
    articles = [],
    home,
    assets = new Map(),
    generation = 0,
    inView;
  const byId = (id) => all.find((x) => x.id === id);
  const groupFor = (id) => feed.events.find((x) => x.articles.some((w) => w.id === id));
  function variants(item) {
    return all.filter((k) => k.kind === "article" && sameEdition(k, item));
  }
  function chosen(item) {
    const choices = variants(item);
    return choices.find((x) => (x.lang || "en").split("-")[0] === locales[lang].split("-")[0]) || choices.find((x) => !x.lang) || item;
  }
  function rowsOf(arr) {
    const shown = new Set();
    return arr
      .filter((x) => {
        if (x.kind !== "article") return true;
        if (shown.has(address(x))) return false;
        shown.add(address(x));
        return true;
      })
      .map((x) => (x.kind === "article" ? chosen(x) : x));
  }

  function request(ref, options = {}) {
    if (!port) return Promise.reject(Error("Unavailable"));
    const id = ++n;
    return new Promise((resolve, reject) => {
      const time = setTimeout(() => {
        requests.delete(id);
        reject(Error("Timeout"));
      }, 45000);
      requests.set(id, (data) => {
        clearTimeout(time);
        if (data) resolve(data);
        else reject(Error("Unavailable"));
      });
      port.postMessage({ type: "read", ref, id, ...options });
    });
  }
  function language() {
    document.documentElement.lang = locales[lang];
    $$("[data-locale]").forEach((e) => (e.innerHTML = lg()));
    $$("[data-i]").forEach((e) => {
      let text;
      try {
        text = JSON.parse(e.dataset.i);
      } catch {
        return;
      }
      if (Array.isArray(text)) e.textContent = localize(text);
    });
    $$('[data-view="articles"]').forEach((e) => {
      e.textContent = articlesLabel();
      e.hidden = articles.length === 0;
    });
    $$('[data-view="events"]').forEach((e) => {
      e.textContent = navLabel();
      e.hidden = !feed.events.length;
    });
  }
  function sync(data) {
    const v = stack.at(-1);
    if (v) stamp();
    feed = data;
    all = [...feed.events, ...feed.events.flatMap((e) => e.articles), ...feed.articles];
    articles = rowsOf(all.filter((x) => x.kind === "article" && !x.editorial)).sort((a, b) => b.at - a.at);
    language();
    home(feed);
    if (pendingRestore && (articles.length || feed.events.length)) {
      const r = pendingRestore;
      pendingRestore = null;
      const top = typeof r.scrollTop === "number" && Number.isFinite(r.scrollTop) ? Math.max(0, r.scrollTop) : 0;
      window.scrollTo({ left: 0, top, behavior: "instant" });
      const key = typeof r.focusKey === "string" ? r.focusKey : "";
      const focusEl =
        key === "all-articles"
          ? $("[data-garden-all-articles]")
          : key === "view-articles"
            ? $('[data-view="articles"]')
            : key
              ? $$("[data-open]").find((el) => el.dataset.open === key)
              : null;
      focusEl?.focus({ preventScroll: true });
    }
    scheduleBoundary();
    const view = stack.at(-1);
    if (view) {
      if (view.kind === "event" && byId(view.ref)) {
        const next = forEvent(byId(view.ref));
        if (next) {
          view.ref = next.id;
          view.kind = "article";
          view.scroll = 0;
        }
      }
      if (
        (view.ref && !byId(view.ref)) ||
        (view.kind === "events" && !feed.events.length) ||
        (view.kind === "articles" && !articles.length)
      ) {
        getDialog().close();
        return;
      }
      paint(view, true);
    }
  }
  function connect(render) {
    home = (data) => {
      render(data);
      lineup();
    };
    sync(feed);
    window.addEventListener("message", (event) => {
      if (event.source === parent && parent !== window && event.data?.type === "garden:morph") {
        queueMicrotask(() => sync(feed));
        return;
      }
      if (parent === window || event.source !== parent || event.data !== "garden:portfolio:v1" || !event.ports[0]) return;
      port?.close();
      port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (data?.type === "host" && data.version === 2) {
          hostV2 = {
            handle: typeof data.handle === "string" ? data.handle : "",
            articlesPath: typeof data.articlesPath === "string" ? data.articlesPath : "",
            feedPath: typeof data.feedPath === "string" ? data.feedPath : "",
          };
          if (data.restore && typeof data.restore === "object") pendingRestore = data.restore;
        } else if (data?.type === "content") {
          requests.get(data.id)?.(data.value);
          requests.delete(data.id);
        } else if (Array.isArray(data?.events)) sync(data);
      };
      port.postMessage("subscribe");
    });
  }
  function tidy() {
    generation++;
    inView?.disconnect();
    for (const link of assets.values()) URL.revokeObjectURL(link);
    assets.clear();
  }
  function makeSrc(data, key) {
    if (assets.has(key)) return assets.get(key);
    const url = URL.createObjectURL(new Blob([data.bytes], { type: data.mime || "image/jpeg" }));
    assets.set(key, url);
    return url;
  }
  function unavailable() {
    return tr("This item is unavailable.", "暂时无法读取这份内容。", "เนื้อหานี้ยังไม่พร้อมให้ใช้งาน");
  }
  function stamp(index) {
    const v = stack.at(-1);
    if (!v) return;
    const current = $$(".lb-text section").findLast((e) => e.getBoundingClientRect().top < 155);
    const spot = current && Array.from(current.querySelectorAll("[data-at]")).findLast((e) => e.getBoundingClientRect().top < 160);
    v.section = index ?? Number(current?.dataset.sec || 0);
    v.t = Number(spot?.dataset.at ?? 0);
    v.scroll = getDialog().scrollTop;
  }
  function show(kind, ref = "", options = {}) {
    stamp();
    const v = { kind, ref, scroll: 0, ...options };
    stack.push(v);
    const d = getDialog();
    if (!d.open) d.showModal();
    paint(v);
  }
  function past(e) {
    return e.ended === true || (e.liveUntil ? Date.now() > e.liveUntil : Date.now() >= e.end);
  }
  function live(e) {
    return !past(e) && (Boolean(e.liveUntil) || Date.now() >= e.at);
  }
  function eventArticles(e) {
    if (!past(e) || !Array.isArray(e?.articles)) return [];
    return rowsOf(e.articles.filter((w) => w.kind === "article")).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  }
  function forEvent(e) {
    return eventArticles(e)[0];
  }
  function phaseOf(e) {
    return past(e) ? (forEvent(e) ? "reading" : "past") : live(e) ? "live" : "upcoming";
  }
  function statusText(e) {
    return past(e)
      ? tr("Past event", "已结束", "กิจกรรมที่ผ่านมา")
      : live(e)
        ? tr("Live now", "正在进行", "กำลังดำเนินการ")
        : tr("Upcoming", "即将举行", "กำลังจะมาถึง");
  }
  function openItem(ref) {
    const item = byId(ref);
    if (!item) return;
    const from = stack.at(-1);
    if (from?.kind === "events" || from?.kind === "articles") from.row = ref;
    if (Array.isArray(item.articles)) {
      const article = forEvent(item);
      return article ? show("article", article.id) : show("event", ref);
    }
    if (item.kind === "article") return show("article", ref);
  }
  function back() {
    if (stack.length > 1) {
      stack.pop();
      paint(stack.at(-1), true);
    } else getDialog().close();
  }
  function sectionHeader(content) {
    return '<div class="lb-in">' + content + "</div>";
  }
  function orderedEvents() {
    return [
      ...feed.events.filter(live).sort((a, b) => a.at - b.at),
      ...feed.events.filter((e) => !past(e) && !live(e)).sort((a, b) => a.at - b.at),
      ...feed.events.filter(past).sort((a, b) => b.at - a.at),
    ];
  }
  function actionText(entry) {
    if (entry.kind === "article") {
      return entry.editorial ? tr("Read Recap", "读回顾稿", "อ่านบทสรุป") : tr("Read Article", "读文章", "อ่านบทความ");
    }
    const linked = forEvent(entry);
    if (linked) {
      return linked.editorial ? tr("Read Recap", "读回顾稿", "อ่านบทสรุป") : tr("Read Article", "读文章", "อ่านบทความ");
    }
    if (live(entry)) return tr("Live now", "正在进行", "กำลังดำเนินการ");
    return tr("Event details", "活动详情", "รายละเอียดกิจกรรม");
  }
  const calendarLabel = (count) => tr("All " + count + " events", "全部 " + count + " 场活动", "กิจกรรมทั้งหมด " + count + " ครั้ง");
  function previewEvents(node, events) {
    const size = Number(node.dataset.limit);
    const limit = node.dataset.limit === "all" ? events.length : Number.isSafeInteger(size) && size > 0 ? size : 3;
    let more = $(":scope > button[data-garden-more]", node);
    if (events.length <= limit || $('button[data-calendar]:not([data-garden-more]),button[data-garden-portfolio="events"]', node)) {
      more?.remove();
    } else {
      if (!more) {
        more = document.createElement("button");
        more.type = "button";
        more.className = "full-calendar";
        more.dataset.calendar = "";
        more.dataset.gardenMore = "";
        node.append(more);
      }
      more.innerHTML = calendarLabel(events.length) + arrow;
    }
    return events.slice(0, limit);
  }
  function lineup() {
    for (const group of $$("[data-lineup]")) {
      const events = orderedEvents();
      group.hidden = !events.length;
      const max = Number(group.dataset.lineup) || 4;
      const lead = events.slice(0, max);
      const more = events.length > max ? '<button type="button" data-calendar>' + calendarLabel(events.length) + arrow + "</button>" : "";
      group.innerHTML =
        '<div class="cal-heading"><h2>' +
        navLabel() +
        "</h2>" +
        more +
        '</div><div class="cal-items">' +
        lead
          .map((entry, i) => {
            const active = !past(entry);
            return (
              '<button class="cal-row" ' +
              trig(entry) +
              ' data-kind="' +
              phaseOf(entry) +
              '"><time class="cal-date">' +
              dateParts(entry, "cal-day") +
              '</time><span class="cal-subject">' +
              (active ? "<small>" + statusText(entry) + "</small>" : "") +
              titleOf(entry) +
              '</span><span class="cal-action">' +
              actionText(entry) +
              arrow +
              "</span></button>"
            );
          })
          .join("") +
        "</div>";
    }
  }
  let boundaryTimer;
  function scheduleBoundary() {
    clearTimeout(boundaryTimer);
    const now = Date.now();
    const times = [];
    for (const e of feed.events) {
      if (past(e)) continue;
      if (!live(e) && Number.isFinite(e.at) && e.at > now) times.push(e.at);
      const end = e.liveUntil ? e.liveUntil + 1 : e.end;
      if (Number.isFinite(end)) times.push(end);
    }
    if (!times.length) return;
    const at = Math.min(...times);
    boundaryTimer = setTimeout(
      () => {
        if (Date.now() >= at) sync(feed);
        else scheduleBoundary();
      },
      Math.min(2147483647, Math.max(5, at - now + 5)),
    );
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && boundaryTimer !== undefined) sync(feed);
  });
  function ornament() {
    return $("template[data-garden-art]")?.innerHTML || "";
  }
  function leaf(title, meta, count, items) {
    const art = ornament();
    return sectionHeader(
      '<div class="lb-jacket"><div><h2 class="lb-title">' +
        title +
        '</h2><div class="lb-stats">' +
        meta +
        "</div></div>" +
        (art ? '<div class="lb-illustration" aria-hidden="true">' + art + "</div>" : "") +
        "</div>" +
        items,
    );
  }
  function dateParts(entry, index) {
    const first = day(entry, { day: "2-digit" });
    const second = day(entry, { month: "short", year: "numeric" });
    const d = '<span class="' + index + '">' + first + "</span>";
    const m = "<span>" + second + "</span>";
    return lang === 1 ? m + " " + d : d + " " + m;
  }
  function indexItems(rows) {
    const dates = rows.map((x) => Number((groupFor(x.id) || x).at)).filter(Number.isFinite);
    const lo = day(rows[0], { year: "numeric" }),
      hi = day(rows[rows.length - 1], { year: "numeric" });
    return dates.length ? lo + (lo !== hi ? " — " + hi : "") : "";
  }
  function listRow(entry, i) {
    const article = entry.kind === "article";
    const subject = article ? groupFor(entry.id) || entry : entry;
    return (
      '<div class="lb-unit"><button class="lb-row" ' +
      trig(entry) +
      ' data-kind="' +
      (article ? "article" : phaseOf(entry)) +
      '"><time class="lb-date">' +
      dateParts(subject, "lb-day") +
      '</time><span class="lb-subject"><span class="lb-h">' +
      titleOf(entry) +
      "</span>" +
      '</span><span class="lb-act">' +
      actionText(entry) +
      arrow +
      "</span></button></div>"
    );
  }
  function eventList() {
    const rows = orderedEvents(),
      ongoing = rows.filter(live),
      ahead = rows.filter((e) => !past(e) && !live(e)),
      previous = rows.filter(past);
    const groups = Number(ongoing.length > 0) + Number(ahead.length > 0) + Number(previous.length > 0);
    const list = (arr, label, alwaysLabel = false) =>
      arr.length
        ? '<div class="lb-event-list">' +
          (groups > 1 || alwaysLabel ? '<div class="lb-type">' + label + "</div>" : "") +
          arr.map(listRow).join("") +
          "</div>"
        : "";
    const dates = rows.slice().sort((a, b) => a.at - b.at);
    return leaf(
      navLabel(),
      indexItems(dates),
      rows.length,
      list(ongoing, tr("Live now", "正在进行", "กำลังดำเนินการ"), true) +
        list(ahead, tr("Upcoming", "即将举行", "กำลังจะมาถึง")) +
        list(previous, tr("Past", "往期活动", "ที่ผ่านมา")),
    );
  }
  function articleList() {
    return leaf(
      articlesLabel(),
      indexItems(articles.slice().reverse()),
      articles.length,
      '<div class="lb-event-list">' + articles.map(listRow).join("") + "</div>",
    );
  }
  function notice(e) {
    if (e.allDay) return day(e);
    const options = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
    return day(e) + " · " + formatDate(e, options) + (e.end > e.at ? " – " + formatDate(e, options, e.end) : "");
  }
  function eventDetail(e) {
    const signupLabel = live(e) ? tr("Participate", "参与活动", "เข้าร่วม") : tr("Register", "参加活动", "ลงทะเบียน");
    const signup =
      e.canAttend && !past(e) && port ? '<button type="button" id="lb-signup">' + signupLabel + arrow + "</button>" : "";
    return sectionHeader(
      '<div class="lb-invite"><span class="lb-date">' +
        statusText(e) +
        '</span><span class="lb-seal" aria-hidden="true">' +
        ornament() +
        '</span></div><h2 class="lb-title">' +
        titleOf(e) +
        '</h2><p class="lb-info">' +
        esc(notice(e)) +
        "</p>" +
        (e.place ? '<p class="lb-location">' + esc(e.place.trim()) + "</p>" : "") +
        (e.about ? '<p class="lb-description">' + esc(e.about) + "</p>" : "") +
        signup,
    );
  }
  function paragraphContent(p) {
    let text = "",
      prev = 0;
    const value = p.text || "";
    for (const [a, b] of p.marks || []) {
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < prev || a >= b || b > value.length) continue;
      text += esc(value.slice(prev, a)) + "<strong>" + esc(value.slice(a, b)) + "</strong>";
      prev = b;
    }
    return text + esc(value.slice(prev));
  }
  function paragraph(p) {
    const text = paragraphContent(p),
      caption = String(p.text || "").trim(),
      figcaption = caption ? "<figcaption>" + text + "</figcaption>" : "",
      mark = ' data-at="' + Number(p.t || 0) + '"';
    if (p.kind === "figure" && (p.slide > 0 || p.photo)) {
      const target = p.photo ? 'data-photo="' + esc(p.photo) + '"' : 'data-page="' + p.slide + '"';
      return (
        "<figure" +
        mark +
        '><div class="lb-figure"><img alt="' +
        esc(caption) +
        '" ' +
        target +
        ' loading="lazy"></div>' +
        figcaption +
        "</figure>"
      );
    }
    const tag = p.kind === "sub" ? "h4" : p.kind === "quote" ? "blockquote" : p.kind === "point" || p.kind === "step" ? "li" : "p";
    return (
      "<" +
      tag +
      mark +
      (p.kind === "note" ? ' class="lb-note"' : "") +
      ">" +
      text +
      (p.cite ? " <cite>" + esc(p.cite) + "</cite>" : "") +
      "</" +
      tag +
      ">"
    );
  }
  function roleHeading(role, label) {
    if (role === "speaker") return tr("Speaker", "主讲", "ผู้บรรยาย");
    if (role === "editor") return tr("Editor", "整理者", "ผู้เรียบเรียง");
    if (role === "other" && label) return esc(label);
    return tr("Author", "作者", "ผู้เขียน");
  }
  function homeCredit(label) {
    const text = label ? esc(label) : pageName();
    return (
      '<button type="button" data-garden-home aria-label="' +
      text +
      " · " +
      tr("Home", "首页", "หน้าหลัก") +
      '">' +
      text +
      "</button>"
    );
  }
  function byline(item, attribution) {
    const isEditorial = Boolean(item.editorial || attribution?.editorial);
    const list = Array.isArray(attribution?.credits) ? attribution.credits.filter((c) => c && (c.owner || c.name)) : [];
    if (!list.length) {
      if (isEditorial) {
        return (
          '<div class="lb-by"><span class="lb-credit" data-role="speaker"><span class="lb-role">' +
          roleHeading("speaker") +
          '</span><span class="lb-names">' +
          homeCredit("") +
          "</span></span></div>"
        );
      }
      return '<div class="lb-by">' + homeCredit("") + "</div>";
    }
    const groups = [];
    let hasHome = false;
    for (const c of list) {
      const role = c.role || "author";
      const heading = roleHeading(role, c.label);
      let group = groups.find((g) => g.role === role && g.heading === heading);
      if (!group) {
        group = { role, heading, people: [] };
        groups.push(group);
      }
      if (c.owner && !hasHome) {
        hasHome = true;
        group.people.push(homeCredit(c.name));
      } else {
        group.people.push('<span class="lb-person">' + (c.name ? esc(c.name) : pageName()) + "</span>");
      }
    }
    if (!hasHome) {
      const fallbackRole = isEditorial ? "speaker" : "author";
      groups.unshift({ role: fallbackRole, heading: roleHeading(fallbackRole), people: [homeCredit("")] });
    }
    const sep = tr(", ", "、", " · ");
    return (
      '<div class="lb-by">' +
      groups
        .map(
          (g) =>
            '<span class="lb-credit" data-role="' +
            esc(g.role) +
            '"><span class="lb-role">' +
            g.heading +
            '</span><span class="lb-names">' +
            g.people.join(sep) +
            "</span></span>",
        )
        .join("") +
      "</div>"
    );
  }
  function compose(item, article, attribution) {
    const docLang = item.lang || (/[\u4e00-\u9fff]/.test(article.title || "") ? "zh-Hans" : "en");
    const isEditorial = Boolean(item.editorial || attribution?.editorial);
    const text = article.sections
      .map((section, i) => {
        let group = "",
          paras = "";
        for (const p of section.paragraphs) {
          const next = p.kind === "point" ? "ul" : p.kind === "step" ? "ol" : "";
          if (next !== group) {
            if (group) paras += "</" + group + ">";
            if (next) paras += "<" + next + ">";
            group = next;
          }
          paras += paragraph(p);
        }
        if (group) paras += "</" + group + ">";
        return '<section data-sec="' + i + '">' + (section.title ? "<h3>" + esc(section.title) + "</h3>" : "") + paras + "</section>";
      })
      .join("");
    const menu = article.sections
      .map(
        (s, i) => '<button data-chapter="' + i + '">' + String(i + 1).padStart(2, "0") + " " + esc(s.title || String(i + 1)) + "</button>",
      )
      .join("");
    const hostEvent = groupFor(item.id);
    const siblings = hostEvent ? eventArticles(hostEvent).filter((x) => !sameEdition(x, item)) : [];
    const more = siblings.length
      ? '<div class="lb-siblings"><div class="lb-chap-head">' +
        tr("More from this event", "本场其他文章", "บทความอื่นจากกิจกรรมนี้") +
        "</div>" +
        siblings
          .map((s) => '<button type="button" class="lb-sibling" ' + trig(s) + "><span>" + titleOf(s) + "</span>" + arrow + "</button>")
          .join("") +
        "</div>"
      : "";
    const kindBadge = isEditorial ? recapLabel() : unitLabel();
    const noteText =
      attribution?.note && String(attribution.note).trim()
        ? esc(String(attribution.note).trim())
        : isEditorial && hostEvent
          ? tr("Edited from the public session ", "整理自公开活动「", "เรียบเรียงจากกิจกรรมสาธารณะ ") +
            titleOf(hostEvent) +
            tr(".", "」。", "")
          : "";
    const sourceLine = noteText ? '<p class="lb-note lb-source">' + noteText + "</p>" : "";
    const shareHref =
      isEditorial && typeof item.archivePath === "string" && item.archivePath.startsWith("/archive/b/") ? item.archivePath : "";
    const shareLine = shareHref
      ? '<p class="lb-note lb-share-wrap"><a class="lb-share" href="' +
        esc(shareHref) +
        '" target="_top">' +
        tr("Share link", "分享链接", "ลิงก์แชร์") +
        "</a></p>"
      : "";
    const art = ornament();
    return sectionHeader(
      '<div class="lb-front"><div><span class="lb-type">' +
        kindBadge +
        " · " +
        day(hostEvent || item) +
        '</span><h2 class="lb-title" lang="' +
        esc(docLang) +
        '">' +
        esc(article.title || item.title) +
        "</h2></div>" +
        (art ? '<div class="lb-illustration" aria-hidden="true">' + art + "</div>" : "") +
        "</div>" +
        (article.lead ? '<p class="lb-info" lang="' + esc(docLang) + '">' + esc(article.lead) + "</p>" : "") +
        byline(item, attribution) +
        sourceLine +
        shareLine +
        '<div class="lb-article"><aside class="lb-nav"><div class="lb-chap-head">' +
        tr("Contents", "目录", "สารบัญ") +
        "</div>" +
        menu +
        '</aside><details class="lb-chapters"><summary>' +
        tr("Contents", "目录", "สารบัญ") +
        " <span>" +
        article.sections.length +
        "</span></summary>" +
        menu +
        '</details><div class="lb-text" lang="' +
        esc(docLang) +
        '">' +
        text +
        more +
        "</div></div>",
    );
  }
  async function showImage(img, item, query, cacheKey, token) {
    try {
      const result = await request(item.id, query);
      if (token !== generation || !img.isConnected) return;
      img.onload = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          img.parentElement?.style.setProperty("--shape", img.naturalWidth + "/" + img.naturalHeight);
        }
      };
      if (result.width > 0 && result.height > 0) {
        img.parentElement?.style.setProperty("--shape", result.width + "/" + result.height);
      }
      img.src = makeSrc(result, cacheKey);
    } catch {
      if (img.isConnected) img.replaceWith(document.createTextNode(unavailable()));
    }
  }
  function loadFigures(item, token) {
    inView = new IntersectionObserver(
      (changes) => {
        for (const c of changes)
          if (c.isIntersecting) {
            inView?.unobserve(c.target);
            const photo = c.target.dataset.photo;
            if (photo) showImage(c.target, item, { photo }, item.id + "/photo/" + photo, token);
            else {
              const page = Number(c.target.dataset.page);
              showImage(c.target, item, { page }, item.id + "/" + page, token);
            }
          }
      },
      { root: getDialog(), rootMargin: "750px 0px" },
    );
    $$(".lb-figure img").forEach((img) => inView.observe(img));
  }
  function masthead(d) {
    const owner = $(".lb-owner", d);
    if (!owner) return;
    const mark =
      $("header [data-garden-home]") || $("[data-garden-tools] [data-garden-home]") || $$("[data-garden-home]").find((x) => !d.contains(x));
    if (!mark) return;
    const bar = $(".lb-bar", d),
      hdr = mark.closest("header") || mark.parentElement;
    const copy = (a, b, props) => {
      const computed = getComputedStyle(a);
      for (const prop of props.split(" ")) {
        const value = computed.getPropertyValue(prop);
        if (value) b.style.setProperty(prop, value);
      }
    };
    const font =
      "font-family font-size font-weight font-style font-variation-settings line-height text-transform letter-spacing word-spacing text-align";
    const layout = "display flex-direction align-items justify-content column-gap row-gap white-space vertical-align text-indent";
    if (!owner.hasAttribute("data-identity")) {
      const icon = mark.cloneNode(true);
      for (const child of $$("*", icon)) {
        child.removeAttribute("id");
        child.removeAttribute("tabindex");
      }
      owner.replaceChildren(...icon.childNodes);
      owner.dataset.identity = "";
    }
    copy(mark, owner, font + " " + layout + " padding");
    const parts = $$("*", owner);
    $$("*", mark).forEach((a, i) => {
      const b = parts[i];
      if (!b || (a.closest("svg") && a.tagName.toLowerCase() !== "svg")) return;
      copy(a, b, font + " " + layout + " margin padding border-radius object-fit");
      if (a.matches("svg,img,i,picture,canvas")) copy(a, b, "width height border flex-shrink background-color");
      if (getComputedStyle(a).color !== getComputedStyle(mark).color) copy(a, b, "color");
    });
    const bounds = mark.getBoundingClientRect();
    const size = hdr.getBoundingClientRect().height;
    if (bounds.left >= 0 && bounds.left < innerWidth * 0.3) bar.style.setProperty("--mark-x", bounds.left + "px");
    if (size >= 52 && size <= 118) bar.style.setProperty("--mark-h", size + "px");
    for (const link of $$(".lb-actions [data-view]", d)) {
      const tab = $('[data-view="' + link.dataset.view + '"]', hdr);
      if (tab) copy(tab, link, font + " padding");
    }
    const nav = $("[data-view]", hdr)?.parentElement;
    if (nav && nav !== hdr) copy(nav, $(".lb-actions", d), "column-gap");
    const wrap = $(".lb-start", bar);
    bar.classList.remove("lb-tight", "lb-small");
    if (wrap.scrollWidth > wrap.clientWidth + 1 || owner.scrollWidth > owner.clientWidth + 1) bar.classList.add("lb-tight");
    if (wrap.scrollWidth > wrap.clientWidth + 1 || owner.scrollWidth > owner.clientWidth + 1) bar.classList.add("lb-small");
    bar.style.setProperty("--bar-size", bar.offsetHeight + "px");
    d.style.setProperty("--toolbar", bar.offsetHeight + "px");
  }
  async function paint(v, resume = false) {
    tidy();
    const token = generation,
      d = getDialog();
    const item = byId(v.ref);
    d.dataset.page = v.kind;
    delete d.dataset.chapter;
    const backLabel = tr("Back", "返回", "กลับ");
    const photo = $("img[data-owner]")?.getAttribute("src");
    const face = photo ? '<img alt="" src="' + esc(photo) + '">' : "";
    const goHome = tr("Home", "首页", "หน้าแรก");
    const backButton =
      stack.length > 1
        ? '<button type="button" class="lb-back" aria-label="' +
          backLabel +
          '" data-previous>' +
          arrow +
          "<span>" +
          backLabel +
          "</span></button>"
        : "";
    const authorButton =
      '<button type="button" class="lb-owner" aria-label="' +
      pageName() +
      " · " +
      goHome +
      '" data-garden-home>' +
      face +
      "<span>" +
      pageName() +
      "</span></button>";
    const actions =
      (articles.length
        ? '<button data-view="articles" aria-current="' +
          (v.kind === "articles" || v.kind === "article") +
          '">' +
          articlesLabel() +
          "</button>"
        : "") +
      (feed.events.length
        ? '<button data-view="events" aria-current="' + (v.kind === "events" || v.kind === "event") + '">' + navLabel() + "</button>"
        : "");
    d.innerHTML =
      '<div class="lb-bar"><div class="lb-start">' +
      authorButton +
      '</div><div class="lb-actions">' +
      backButton +
      actions +
      lg() +
      '<button class="lb-close" aria-label="' +
      tr("Close", "关闭", "ปิด") +
      '" data-dismiss>×</button></div><div class="lb-prog"></div></div><div class="lb-stage"></div>';
    masthead(d);
    $(".lb-close", d).focus({ preventScroll: true });
    const stage = $(".lb-stage", d);
    d.scrollTop = 0;
    if (v.kind === "articles") stage.innerHTML = articleList();
    if (v.kind === "events") stage.innerHTML = eventList();
    if (item && v.kind === "event") stage.innerHTML = eventDetail(item);
    if (v.kind === "article" && item) {
      stage.innerHTML = '<div class="lb-in">' + tr("Loading…", "加载中…", "กำลังโหลด…") + "</div>";
      try {
        const data = await request(item.id);
        if (token !== generation) return;
        stage.innerHTML = compose(item, data.article, data.attribution);
        loadFigures(item, token);
      } catch {
        if (token === generation) stage.innerHTML = sectionHeader(unavailable());
      }
    }
    if (token === generation && resume) {
      if (v.move && v.kind === "article" && v.scroll > 90) {
        const section = $('[data-sec="' + v.section + '"]', d);
        const el =
          section && v.t
            ? $$("[data-at]", section).sort((a, b) => Math.abs(+a.dataset.at - v.t) - Math.abs(+b.dataset.at - v.t))[0]
            : section;
        if (el) el.scrollIntoView({ block: "start" });
        else d.scrollTop = v.scroll;
        v.move = false;
      } else d.scrollTop = v.scroll;
      if (v.row) $$("[data-open]", stage).find((button) => button.dataset.open === v.row)?.focus({ preventScroll: true });
    }
    meter();
  }
  function meter() {
    const d = getDialog();
    const node = $(".lb-prog", d);
    if (!node) return;
    const len = d.scrollHeight - d.clientHeight;
    if (d.dataset.page === "article") {
      const chapter = $$(".lb-text [data-sec]", d).findLast((sec) => sec.getBoundingClientRect().top < d.clientHeight * 0.33);
      const index = chapter?.dataset.sec || "0";
      if (d.dataset.chapter !== index) {
        d.dataset.chapter = index;
        const sidebar = $(".lb-nav", d);
        for (const tab of $$("[data-chapter]", d)) {
          const current = tab.dataset.chapter === index;
          tab.setAttribute("aria-current", current ? "location" : "false");
          if (current && sidebar?.contains(tab) && !sidebar.matches(":hover"))
            sidebar.scrollTop = Math.max(0, tab.offsetTop - sidebar.clientHeight * 0.4);
        }
      }
    }
    node.style.setProperty("--read", len > 0 ? Math.min(100, (d.scrollTop / len) * 100) + "%" : "0%");
  }
  const reader = document.createElement("dialog");
  reader.id = "reading";
  reader.setAttribute("aria-label", pageName());
  document.body.append(reader);
  window.addEventListener("resize", () => {
    if (reader.open) masthead(reader);
  });
  reader.addEventListener("close", () => {
    if (reader.open) return;
    tidy();
    stack = [];
    reader.replaceChildren();
    port?.postMessage({ type: "close" });
  });
  reader.addEventListener("cancel", (e) => {
    if (stack.length > 1) {
      e.preventDefault();
      back();
    }
  });
  reader.addEventListener("scroll", meter, { passive: true });
  function returnHome() {
    closeLang();
    stack = [];
    if (reader.open) reader.close();
    if (location.hash) {
      try {
        history.replaceState(history.state, "", location.href.split("#")[0]);
      } catch {}
    }
    const top = $("header [data-garden-home]") || $("h1") || $("main");
    if (top) {
      if (!top.matches("button,a,[tabindex]")) top.setAttribute("tabindex", "-1");
      top.focus({ preventScroll: true });
    }
    window.scrollTo({ left: 0, top: 0, behavior: "instant" });
    port?.postMessage({ type: "home" });
  }
  const isPrimaryClick = (e) =>
    !e.defaultPrevented && (e.button === undefined || e.button === 0) && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  const scrollPos = () => Math.max(0, Math.round(window.scrollY || document.documentElement.scrollTop || 0));
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-garden-home]")) {
      e.preventDefault();
      returnHome();
      return;
    }
    const node = e.target.closest("button,a,[data-open]");
    if (!node) {
      if (e.target === reader && e.clientX > 0) {
        const r = reader.getBoundingClientRect();
        if (e.clientX < r.x || e.clientX > r.right || e.clientY < r.y || e.clientY > r.bottom) reader.close();
      }
      return;
    }
    const d = node.dataset;
    if (d.gardenAllArticles !== undefined) {
      if (!isPrimaryClick(e)) return;
      e.preventDefault();
      if (hostV2?.articlesPath && port) {
        port.postMessage({ type: "open-articles", scrollTop: scrollPos(), focusKey: "all-articles" });
        return;
      }
      stack = [];
      show("articles");
      return;
    }
    if (d.calendar !== undefined) {
      e.preventDefault();
      show("events");
      return;
    }
    if (d.view === "events" || d.view === "articles") {
      if (d.view === "articles" && !reader.contains(node) && hostV2?.articlesPath && port && isPrimaryClick(e)) {
        e.preventDefault();
        port.postMessage({ type: "open-articles", scrollTop: scrollPos(), focusKey: "view-articles" });
        return;
      }
      e.preventDefault();
      if (stack.at(-1)?.kind !== d.view) {
        const index = stack.findLastIndex((v) => v.kind === d.view);
        if (index >= 0) {
          stack.length = index + 1;
          paint(stack[index], true);
        } else {
          stack = [];
          show(d.view);
        }
      }
      return;
    }
    if (d.open && byId(d.open)) {
      const target = byId(d.open);
      if (target.kind === "article" && !target.editorial) {
        if (node.tagName === "A" && !isPrimaryClick(e)) return;
        if (hostV2 && port && isPrimaryClick(e)) {
          e.preventDefault();
          port.postMessage({
            type: "open-article",
            ref: target.id,
            ...(target.lang ? { lang: target.lang } : {}),
            scrollTop: scrollPos(),
            focusKey: target.id,
          });
          return;
        }
      }
      e.preventDefault();
      return openItem(d.open);
    }
    if (!reader.contains(node)) return;
    if (d.dismiss !== undefined) return reader.close();
    if (d.previous !== undefined) return back();

    if (d.chapter !== undefined) {
      const menu = node.closest("details");
      if (menu) menu.open = false;
      $('[data-sec="' + Number(d.chapter) + '"]')?.scrollIntoView({ block: "start" });
      return;
    }
    if (node.id === "lb-signup") {
      const ref = stack.at(-1)?.ref;
      if (ref && port && byId(ref)?.canAttend) port.postMessage({ type: "attend", ref });
    }
  });
  function closeLang(except) {
    $$(".loc").forEach((root) => {
      if (except === root) return;
      $(".loc-choices", root).hidden = true;
      $(".loc-trigger", root).setAttribute("aria-expanded", "false");
    });
  }
  function pickLang(index, inReader) {
    const v = stack.at(-1);
    if (v) stamp();
    lang = index;
    articles = articles.map(chosen);
    language();
    if (v?.kind === "article") {
      const x = byId(v.ref);
      if (x) {
        v.ref = chosen(x).id;
        v.move = true;
      }
    }
    home(feed);
    if (v) paint(v, true);
    requestAnimationFrame(() => $(inReader ? "#reading .loc-trigger" : "header .loc-trigger")?.focus({ preventScroll: true }));
  }
  document.addEventListener("click", (e) => {
    const node = e.target.closest(".loc");
    if (!node) return closeLang();
    const trigger = $(".loc-trigger", node),
      menu = $(".loc-choices", node);
    if (e.target.closest(".loc-trigger")) {
      closeLang(node);
      menu.hidden = !menu.hidden;
      trigger.setAttribute("aria-expanded", String(!menu.hidden));
      if (!menu.hidden) $("[aria-checked=true]", menu)?.focus({ preventScroll: true });
      return;
    }
    const option = e.target.closest("[data-lang-index]");
    if (option) {
      closeLang();
      pickLang(Number(option.dataset.langIndex), !!node.closest("#reading"));
    }
  });
  document.addEventListener(
    "keydown",
    (e) => {
      const root = e.target.closest(".loc");
      if (!root) return;
      const trigger = $(".loc-trigger", root),
        menu = $(".loc-choices", root),
        items = $$("button", menu);
      if (e.key === "Escape" && !menu.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeLang();
        trigger.focus({ preventScroll: true });
        return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        if (menu.hidden) trigger.click();
        const i = items.indexOf(document.activeElement);
        items[
          e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
        ].focus({ preventScroll: true });
      } else if (e.key === "Tab") closeLang();
    },
    true,
  );
  document.addEventListener("focusin", (e) => {
    if (!e.target.closest(".loc")) closeLang();
  });

  function articleHref(entry) {
    if (typeof entry.primaryPath === "string" && entry.primaryPath.startsWith("/")) return entry.primaryPath;
    if (typeof entry.archivePath === "string" && entry.archivePath.startsWith("/")) return entry.archivePath;
    return "";
  }
  function ownerHandle() {
    if (hostV2?.handle) return hostV2.handle;
    const found = articles.find((a) => typeof a.primaryHandle === "string" && a.primaryHandle);
    return found ? found.primaryHandle : "";
  }
  function previewArticles(node, rows) {
    const size = Number(node.dataset.limit);
    const limit =
      node.dataset.limit === "all"
        ? rows.length
        : Number.isSafeInteger(size) && size > 0
          ? size
          : node.matches("section")
            ? 3
            : rows.length;
    const handle = ownerHandle();
    const allHref = hostV2?.articlesPath || (handle ? "/@" + handle + "/articles" : "");
    const subHref = hostV2?.feedPath || (handle ? "/@" + handle + "/feed.xml" : "");
    let linksBox = $("[data-garden-article-links]", node);
    if (!rows.length || (!allHref && !subHref)) {
      if (linksBox?.dataset.gardenAutoLinks !== undefined) linksBox.remove();
      else if (linksBox) linksBox.replaceChildren();
    } else {
      if (!linksBox && node.matches("section")) {
        linksBox = document.createElement("div");
        linksBox.className = "garden-article-links";
        linksBox.dataset.gardenArticleLinks = "";
        linksBox.dataset.gardenAutoLinks = "";
        node.append(linksBox);
      }
      if (linksBox) {
        linksBox.innerHTML =
          (allHref
            ? '<a data-garden-all-articles href="' + esc(allHref) + '">' + tr("All articles", "全部文章", "บทความทั้งหมด") + "</a>"
            : "") +
          (subHref
            ? '<a data-garden-subscribe href="' +
              esc(subHref) +
              '" target="_blank" rel="noopener">' +
              tr("Subscribe", "订阅", "ติดตาม") +
              "</a>"
            : "");
      }
    }
    return rows.slice(0, limit);
  }
  function mounted(portfolio) {
    const listOf = {
      articles,
      events: orderedEvents(),
    };
    for (const node of $$("[data-garden-portfolio]")) {
      const key = node.dataset.gardenPortfolio;
      if (key !== "events" && key !== "articles") continue;
      const rows = listOf[key];
      node.hidden = !rows.length;
      if (node.matches("button")) {
        node.type = "button";
        node.dataset.view = key;
        node.textContent = key === "articles" ? articlesLabel() : navLabel();
        continue;
      }
      for (const heading of $$("[data-collection-title]", node)) heading.textContent = key === "events" ? navLabel() : articlesLabel();
      const pattern = $(":scope > template", node),
        out = $(":scope > [data-output]", node);
      if (!pattern || !out) continue;
      const fragment = document.createDocumentFragment();
      const visibleRows = key === "events" ? previewEvents(node, rows) : previewArticles(node, rows);
      for (const entry of visibleRows) {
        const row = pattern.content.cloneNode(true);
        const href = key === "articles" ? articleHref(entry) : "";
        for (const title of $$("[data-title]", row)) title.textContent = entry.title;
        for (const summary of $$("[data-summary],[data-lead]", row)) summary.textContent = entry.lead || entry.summary || entry.about || "";
        for (const date of $$("time[data-date]", row)) {
          const time = new Date(entry.at);
          if (Number.isFinite(time.getTime())) date.dateTime = time.toISOString();
          date.textContent = day(entry);
        }
        for (const item of $$("a[data-open]", row)) {
          item.dataset.open = entry.id;
          if (href) item.setAttribute("href", href);
        }
        for (const item of $$("button[data-open]", row)) {
          if (key === "articles" && href) {
            const anchor = document.createElement("a");
            if (item.className) anchor.className = item.className;
            const inlineStyle = item.getAttribute("style");
            if (inlineStyle) anchor.setAttribute("style", inlineStyle);
            anchor.dataset.open = entry.id;
            anchor.setAttribute("href", href);
            anchor.append(...item.childNodes);
            item.replaceWith(anchor);
          } else {
            item.dataset.open = entry.id;
            item.type = "button";
            if (key === "events") item.dataset.state = phaseOf(entry);
          }
        }
        for (const status of $$("[data-status]", row)) {
          status.textContent = entry.kind === "article" ? (entry.editorial ? recapLabel() : unitLabel()) : statusText(entry);
        }
        for (const item of $$("[data-action]", row)) {
          item.textContent = actionText(entry);
        }
        fragment.append(row);
      }
      out.replaceChildren(fragment);
    }
    window.dispatchEvent(new CustomEvent("garden:portfolio", { detail: { ...listOf, locale: locales[lang], open: openItem } }));
  }
  connect(mounted);
})();
</script>`;

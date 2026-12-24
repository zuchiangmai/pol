import Mustache from "mustache";
import { type DocumentNode, ELEMENT_NODE, type ElementNode, parse, renderSync, TEXT_NODE, walkSync } from "ultrahtml";
import { cleanCardLinks } from "./draft.ts";
import { renderLiveHome, showsLive } from "./live-template.ts";
import type {
  CardLink,
  CoverSnap,
  FileRef,
  HostedEventItem,
  SiteFile,
  StudioArticle,
  StudioArticleEditionDraft,
  StudioCuration,
  StudioDraft,
  StudioEventOverride,
  StudioProfile,
  StudioTurn,
} from "./model.ts";
import { fileRef } from "./records.ts";

interface FoundationStyle {
  readonly id: string;
  readonly label: string;
  readonly desc: string;
  readonly dna: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly homeTemplate: string;
  readonly postTemplate: string;
}

const CONTACT_LINKS =
  '{{#links}}<span class="contact"><a href="{{&url}}" target="_blank" rel="noopener noreferrer">{{label}}</a>{{#showEmail}} <bdi class="email">{{email}}</bdi>{{/showEmail}}</span>{{/links}}';

const SHARED_CARD_EXTRA_CSS = (accent: string, dark: boolean): string => `
    .hero-id { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
    .avatar {
      width: 64px;
      height: 64px;
      border-radius: 50%;
      object-fit: cover;
      flex: none;
      border: 1.5px solid ${dark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.14)"};
    }
    .links { display: flex; flex-wrap: wrap; gap: 10px 14px; margin-top: 16px; }
    .links a {
      color: ${accent};
      font-size: 13px;
      text-decoration: none;
      border-bottom: 1px solid ${dark ? "rgba(255,255,255,0.28)" : "rgba(0,0,0,0.22)"};
      padding-bottom: 1px;
    }
    .links a:hover { opacity: 0.85; }
    .links .contact { overflow-wrap: anywhere; }
    .links .email { user-select: all; font-size: 13px; }
    .pin {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      color: ${accent};
      border: 1px solid ${accent};
      margin-right: 6px;
      vertical-align: 1px;
    }
    .cur-list {
      margin: 10px 0 0;
      padding-left: 16px;
      font-size: 13px;
      opacity: 0.88;
    }
    .cur-list li { margin-bottom: 4px; }
    .cur-list a { color: ${accent}; text-decoration: none; border-bottom: 1px dashed ${accent}; }
    .sec-links, .garden-article-links { display: flex; flex-wrap: wrap; gap: 10px 14px; font-size: 13px; }
    .sec-links a, .garden-article-links a { color: ${accent}; text-decoration: none; }
    .sec-links a:hover, .garden-article-links a:hover { text-decoration: underline; }
    a.card { text-decoration: none; }
    button.ev-row { width: 100%; background: none; border-top: 0; border-left: 0; border-right: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; }
`;

const COMMON_POST_TEMPLATE = (bg: string, ink: string, accent: string, dark: boolean): string => `<!doctype html>
<html lang="zh-Hans">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{article.title}} · {{profile.name}}</title>
  <style>
    :root { color-scheme: ${dark ? "dark" : "light"}; }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      background: ${bg};
      color: ${ink};
      font: 16.5px/1.85 Georgia, "Noto Serif SC", "Songti SC", serif;
      -webkit-font-smoothing: antialiased;
    }
    .post-wrap { max-width: 680px; margin: 0 auto; padding: 48px 26px 88px; }
    .post-back {
      display: inline-block;
      margin-bottom: 26px;
      color: inherit;
      opacity: 0.72;
      font: 13px/1.4 system-ui, -apple-system, sans-serif;
      text-decoration: none;
    }
    .post-back:hover { opacity: 1; color: ${accent}; }
    .post-date { font: 12.5px/1.4 ui-monospace, "SF Mono", Menlo, monospace; opacity: 0.65; }
    h1 { font-size: clamp(26px, 4.2vw, 38px); line-height: 1.25; margin: 8px 0 14px; }
    .post-sum {
      opacity: 0.8;
      font-size: 15.5px;
      padding-bottom: 18px;
      margin-bottom: 26px;
      border-bottom: 1px solid ${dark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.12)"};
    }
    .post-body h2 { font-size: 22px; margin: 28px 0 12px; }
    .post-body h3 { font-size: 18px; margin: 22px 0 10px; }
    .post-body p { margin: 0 0 18px; }
    .post-body img {
      max-width: 100%;
      height: auto;
      border-radius: 10px;
      display: block;
      margin: 22px 0;
    }
    .post-body blockquote {
      margin: 18px 0;
      padding: 6px 0 6px 16px;
      border-left: 3px solid ${accent};
      opacity: 0.9;
    }
    .post-body pre {
      padding: 14px 16px;
      border-radius: 8px;
      overflow-x: auto;
      background: ${dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)"};
      font: 13.5px/1.6 ui-monospace, "SF Mono", Menlo, monospace;
    }
    .post-body code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.9em; }
    .post-body hr { border: 0; border-top: 1px solid ${dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.12)"}; margin: 28px 0; }
    .post-body a { color: ${accent}; }
  </style>
</head>
<body>
  <article class="post-wrap">
    <a class="post-back" href="../index.html">← {{profile.name}}</a>
    <div class="post-date">{{article.date}}</div>
    <h1>{{article.title}}</h1>
    {{#article.summary}}<div class="post-sum">{{article.summary}}</div>{{/article.summary}}
    <div class="post-body">{{{article.bodyHtml}}}</div>
  </article>
</body>
</html>`;

const PORTFOLIO_ARTICLES_SECTION = `<section class="sec" data-garden-articles data-garden-portfolio="articles" data-limit="3" hidden>
      <div class="sec-head"><h2 data-collection-title></h2><div class="sec-links" data-garden-article-links></div></div>
      <template>
        <a class="card" data-open>
          <div class="meta"><time data-date></time></div>
          <h3 data-title></h3>
          <p data-summary></p>
        </a>
      </template>
      <div class="grid" data-output></div>
    </section>`;

const PORTFOLIO_EVENTS_SECTION = `<section class="sec" data-garden-agenda data-garden-portfolio="events" hidden>
      <div class="sec-head"><h2 data-collection-title></h2></div>
      <template>
        <button type="button" class="ev-row" data-open>
          <div>
            <strong data-title></strong>
            <div class="ev-sub" data-action></div>
          </div>
          <time class="meta" data-date></time>
        </button>
      </template>
      <div data-output></div>
    </section>`;

const SECTIONS_BODY = (readColor: string): string => `
    ${PORTFOLIO_ARTICLES_SECTION}
    {{#hasArticles}}
    <section class="sec" data-section="articles">
      <div class="sec-head"><h2 data-bind="profile.secArticlesTitle">{{profile.secArticlesTitle}}</h2></div>
      <div class="grid">
        {{#articles}}
        <article class="card" data-article-card="{{id}}">
          <div class="meta">{{#pinned}}<span class="pin">精选</span>{{/pinned}}{{date}}</div>
          <h3 data-bind="article:{{id}}:title">{{title}}</h3>
          <p data-bind="article:{{id}}:summary">{{summary}}</p>
          <div style="margin-top:10px;"><a href="{{&href}}" data-open-article="{{id}}" style="color:${readColor};font-size:12.5px;text-decoration:none;">阅读全文 →</a></div>
        </article>
        {{/articles}}
      </div>
    </section>
    {{/hasArticles}}

    {{#hasCurations}}
    <section class="sec" data-section="curations">
      <div class="sec-head"><h2 data-bind="profile.secCurationsTitle">{{profile.secCurationsTitle}}</h2></div>
      <div class="grid">
        {{#curations}}
        <div class="card">
          <h3 data-bind="curation:{{id}}:title">{{#pinned}}<span class="pin">精选</span>{{/pinned}}{{title}}</h3>
          <p data-bind="curation:{{id}}:note">{{note}}</p>
          {{#hasItems}}
          <ul class="cur-list">
            {{#items}}
            <li>{{#url}}<a href="{{&url}}" target="_blank" rel="noopener noreferrer">{{title}}</a>{{/url}}{{^url}}<span>{{title}}</span>{{/url}}</li>
            {{/items}}
          </ul>
          {{/hasItems}}
        </div>
        {{/curations}}
      </div>
    </section>
    {{/hasCurations}}

    ${PORTFOLIO_EVENTS_SECTION}
    {{#hasEvents}}
    <section class="sec" data-section="events">
      <div class="sec-head"><h2 data-bind="profile.secEventsTitle">{{profile.secEventsTitle}}</h2></div>
      <div>
        {{#events}}
        <div class="ev-row">
          <div>
            <strong data-bind="event:{{id}}:title">{{title}}</strong>
            <div class="ev-sub"><span data-bind="event:{{id}}:place">{{place}}</span>{{#note}} · <span data-bind="event:{{id}}:note">{{note}}</span>{{/note}}</div>
          </div>
          <span class="meta" data-bind="event:{{id}}:date">{{date}}</span>
        </div>
        {{/events}}
      </div>
    </section>
    {{/hasEvents}}`;

export const FOUNDATION_STYLES: readonly FoundationStyle[] = [
  {
    id: "letter",
    label: "Warm Stationery",
    desc: "Warm ivory paper and classic serif typography for essays and letters",
    dna: "Warm ivory stationery paper, literary serif headings, calm reading rhythm, clean circular portrait avatar, generous breathing margins.",
    bg: "#faf8f4",
    ink: "#1f1d1a",
    accent: "#2f6f55",
    homeTemplate: `<!doctype html>
<html lang="zh-Hans">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{profile.name}}</title>
  <style>
    :root { color-scheme: light; }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      background: #faf8f4;
      color: #1f1d1a;
      font: 16px/1.76 Georgia, "Noto Serif SC", "Songti SC", serif;
      overflow-x: hidden;
    }
    .page { max-width: 760px; margin: 0 auto; padding: 44px 28px 88px; }
    .hero { padding-bottom: 28px; border-bottom: 1px solid rgba(31,29,26,0.12); }
    .kicker { font: 12.5px/1.4 system-ui, -apple-system, sans-serif; color: #756e64; margin-bottom: 8px; letter-spacing: 0.03em; }
    h1 { margin: 0; font-size: clamp(30px, 5vw, 44px); line-height: 1.15; font-weight: 600; }
    .tagline { margin: 14px 0 0; font-size: 16.5px; color: #4d4840; max-width: 50ch; }
    .sec { margin-top: 36px; }
    .sec-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 14px; padding-bottom: 6px; border-bottom: 1px solid rgba(31,29,26,0.1); }
    .sec-head h2 { margin: 0; font-size: 17px; font-weight: 600; color: #3a3630; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }
    .card { display: block; color: inherit; padding: 18px; border-radius: 10px; border: 1px solid rgba(31,29,26,0.1); background: #ffffff; }
    .meta { font: 12px/1.4 ui-monospace, monospace; color: #7c756b; margin-bottom: 6px; }
    .card h3 { margin: 0 0 6px; font-size: 17px; line-height: 1.35; }
    .card p { margin: 0; font-size: 14px; color: #5b554c; }
    .ev-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px dashed rgba(31,29,26,0.14); }
    .ev-sub { font-size: 13.5px; color: #6e675d; }
    ${SHARED_CARD_EXTRA_CSS("#2f6f55", false)}
  </style>
</head>
<body>
  <main class="page">
    <header class="hero">
      <div class="hero-id">
        {{#hasAvatar}}<img class="avatar" src="{{&avatarUrl}}" alt="" style="object-position:{{coverFocal.x}}% {{coverFocal.y}}%" />{{/hasAvatar}}
        <div>
          {{#profile.kicker}}<div class="kicker" data-bind="profile.kicker">{{profile.kicker}}</div>{{/profile.kicker}}
          <h1 data-bind="profile.name">{{profile.name}}</h1>
        </div>
      </div>
      <p class="tagline" data-bind="profile.tagline">{{profile.tagline}}</p>
      {{#hasLinks}}
      <nav class="links">
        ${CONTACT_LINKS}
      </nav>
      {{/hasLinks}}
    </header>
    ${SECTIONS_BODY("#2f6f55")}
  </main>
</body>
</html>`,
    postTemplate: COMMON_POST_TEMPLATE("#faf8f4", "#1f1d1a", "#2f6f55", false),
  },
  {
    id: "folio",
    label: "River Scroll",
    desc: "Handmade xuan paper, river linework, and cinnabar seal",
    dna: "Warm handmade xuan-paper background, subtle river-basin linework SVG, cinnabar seal stamp, editorial serif typography, generous margins, zero running loops.",
    bg: "#f5f1e6",
    ink: "#231f1a",
    accent: "#a6402c",
    homeTemplate: `<!doctype html>
<html lang="zh-Hans">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{profile.name}}</title>
  <style>
    :root { color-scheme: light; }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      background: #f5f1e6;
      color: #231f1a;
      font: 16px/1.72 Georgia, "Noto Serif SC", "Songti SC", serif;
      overflow-x: hidden;
    }
    .page { max-width: 820px; margin: 0 auto; padding: 36px 28px 80px; }
    .hero { position: relative; padding: 24px 0 30px; border-bottom: 3px double rgba(35,31,26,0.18); }
    .river { position: absolute; right: 0; top: 0; width: 300px; height: 170px; opacity: 0.22; pointer-events: none; }
    .kicker { font: 12.5px/1.4 system-ui, sans-serif; color: #6d655a; margin-bottom: 8px; }
    .title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
    h1 { margin: 0; font-size: clamp(34px, 6vw, 52px); line-height: 1.08; }
    .seal {
      display: inline-block;
      padding: 2px 8px;
      border: 1.5px solid #a6402c;
      color: #a6402c;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.12em;
      transform: rotate(-2deg);
    }
    .tagline { margin: 14px 0 0; font-size: 17px; color: #463f36; max-width: 48ch; }
    .sec { margin-top: 34px; }
    .sec-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 14px; padding-bottom: 6px; border-bottom: 1px solid rgba(35,31,26,0.14); }
    .sec-head h2 { margin: 0; font-size: 18px; letter-spacing: 0.04em; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(235px, 1fr)); gap: 14px; }
    .card { display: block; text-decoration: none; color: inherit; padding: 16px; border-radius: 8px; border: 1px solid rgba(35,31,26,0.13); background: rgba(255,255,255,0.56); }
    .meta { font: 11.5px/1.4 ui-monospace, monospace; color: #6d655a; margin-bottom: 5px; }
    .card h3 { margin: 0 0 6px; font-size: 16.5px; }
    .card p { margin: 0; font-size: 13.5px; color: #5c5449; }
    .ev-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px dashed rgba(35,31,26,0.15); }
    .ev-sub { font-size: 13px; color: #6d655a; }
    ${SHARED_CARD_EXTRA_CSS("#a6402c", false)}
  </style>
</head>
<body>
  <main class="page">
    <header class="hero">
      <svg class="river" viewBox="0 0 320 180" fill="none" stroke="#4a667a" stroke-width="1.5" aria-hidden="true">
        <path d="M310 10 C230 45 200 95 130 110 C75 122 45 155 10 172 M240 5 C195 50 160 55 110 85" />
      </svg>
      <div class="hero-id">
        {{#hasAvatar}}<img class="avatar" src="{{&avatarUrl}}" alt="" style="object-position:{{coverFocal.x}}% {{coverFocal.y}}%" />{{/hasAvatar}}
        <div>
          {{#profile.kicker}}<div class="kicker" data-bind="profile.kicker">{{profile.kicker}}</div>{{/profile.kicker}}
          <div class="title-row">
            <h1 data-bind="profile.name">{{profile.name}}</h1>
            <span class="seal">手卷志</span>
          </div>
        </div>
      </div>
      <p class="tagline" data-bind="profile.tagline">{{profile.tagline}}</p>
      {{#hasLinks}}
      <nav class="links">
        ${CONTACT_LINKS}
      </nav>
      {{/hasLinks}}
    </header>
    ${SECTIONS_BODY("#a6402c")}
  </main>
</body>
</html>`,
    postTemplate: COMMON_POST_TEMPLATE("#f5f1e6", "#231f1a", "#a6402c", false),
  },
  {
    id: "horizon",
    label: "Night Horizon",
    desc: "Warm horizon sun over deep maritime twilight",
    dna: "Deep maritime dusk palette, solar horizon reflection header, crisp luminous typography, calm sea-line dividers.",
    bg: "#182734",
    ink: "#eef4f8",
    accent: "#ffd482",
    homeTemplate: `<!doctype html>
<html lang="zh-Hans">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{profile.name}}</title>
  <style>
    :root { color-scheme: dark; }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      background: #182734;
      color: #eef4f8;
      font: 15.5px/1.7 system-ui, -apple-system, "PingFang SC", sans-serif;
      overflow-x: hidden;
    }
    .sky {
      padding: 44px 28px 34px;
      background: linear-gradient(180deg, #314b61 0%, #e7d5b4 62%, #354e60 62.5%, #182734 100%);
      text-align: center;
    }
    .sun {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      background: radial-gradient(circle, #fffef7 35%, #ffd482 75%, transparent 100%);
      margin: 0 auto 8px;
      box-shadow: 0 0 36px #ffe09e;
    }
    .sky .avatar { margin: 0 auto 10px; display: block; }
    .kicker { font: 12px/1.4 system-ui, sans-serif; color: #182734; margin-bottom: 8px; }
    h1 { margin: 0; font: 400 clamp(36px, 7vw, 62px)/1.08 Georgia, "Noto Serif SC", serif; color: #121e28; }
    .tagline { margin: 28px auto 0; max-width: 48ch; font-size: 16px; color: #dce7f0; }
    .sky .links { justify-content: center; }
    .page { max-width: 820px; margin: 0 auto; padding: 12px 28px 80px; }
    .sec { margin-top: 32px; }
    .sec-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 14px; padding-bottom: 6px; border-bottom: 1px solid rgba(255,255,255,0.15); }
    .sec-head h2 { margin: 0; font-size: 17.5px; color: #ffd482; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(235px, 1fr)); gap: 14px; }
    .card { padding: 16px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.05); }
    .meta { font: 11.5px/1.4 ui-monospace, monospace; color: #9fb3c6; margin-bottom: 5px; }
    .card h3 { margin: 0 0 6px; font-size: 16px; }
    .card p { margin: 0; font-size: 13.5px; color: #b7c8d8; }
    .ev-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px dashed rgba(255,255,255,0.15); }
    .ev-sub { font-size: 13px; color: #9fb3c6; }
    ${SHARED_CARD_EXTRA_CSS("#ffd482", true)}
  </style>
</head>
<body>
  <header class="sky">
    {{#hasAvatar}}<img class="avatar" src="{{&avatarUrl}}" alt="" style="object-position:{{coverFocal.x}}% {{coverFocal.y}}%" />{{/hasAvatar}}
    {{^hasAvatar}}<div class="sun" aria-hidden="true"></div>{{/hasAvatar}}
    {{#profile.kicker}}<div class="kicker" data-bind="profile.kicker">{{profile.kicker}}</div>{{/profile.kicker}}
    <h1 data-bind="profile.name">{{profile.name}}</h1>
    <p class="tagline" data-bind="profile.tagline">{{profile.tagline}}</p>
    {{#hasLinks}}
    <nav class="links">
      ${CONTACT_LINKS}
    </nav>
    {{/hasLinks}}
  </header>
  <main class="page">
    ${SECTIONS_BODY("#ffd482")}
  </main>
</body>
</html>`,
    postTemplate: COMMON_POST_TEMPLATE("#182734", "#eef4f8", "#ffd482", true),
  },
  {
    id: "chrono",
    label: "Chrono Grid",
    desc: "Warm stone paper, orbital geometry, and crisp monospace",
    dna: "Warm stone technical paper, monospaced instrument typography, geometric orbital cell diagram SVG, crisp grid cards.",
    bg: "#ECEAE3",
    ink: "#11110F",
    accent: "#2f6f55",
    homeTemplate: `<!doctype html>
<html lang="zh-Hans">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{profile.name}}</title>
  <style>
    :root { color-scheme: light; }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      background: #ECEAE3;
      color: #11110F;
      font: 14.5px/1.68 ui-monospace, "SF Mono", Menlo, "PingFang SC", monospace;
      overflow-x: hidden;
    }
    .page { max-width: 820px; margin: 0 auto; padding: 34px 28px 80px; }
    .top { display: grid; grid-template-columns: 1.2fr 0.8fr; gap: 20px; align-items: center; padding-bottom: 26px; border-bottom: 1px solid rgba(0,0,0,0.15); }
    @media (max-width: 580px) { .top { grid-template-columns: 1fr; } }
    .kicker { font-size: 12px; color: #6F6C64; margin-bottom: 6px; }
    h1 { margin: 0; font-size: clamp(32px, 5vw, 48px); line-height: 1.08; }
    .tagline { margin: 12px 0 0; color: #535049; }
    .sec { margin-top: 32px; }
    .sec-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 14px; padding-bottom: 6px; border-bottom: 1px solid rgba(0,0,0,0.14); }
    .sec-head h2 { margin: 0; font-size: 16px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(235px, 1fr)); gap: 12px; }
    .card { padding: 15px; border-radius: 6px; border: 1px solid rgba(0,0,0,0.16); background: #f7f5ef; }
    .meta { font-size: 11.5px; color: #6F6C64; margin-bottom: 5px; }
    .card h3 { margin: 0 0 6px; font-size: 15px; }
    .card p { margin: 0; font-size: 13px; color: #5a5750; }
    .ev-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; padding: 11px 0; border-bottom: 1px dashed rgba(0,0,0,0.16); }
    .ev-sub { font-size: 12.5px; color: #6F6C64; }
    ${SHARED_CARD_EXTRA_CSS("#2f6f55", false)}
  </style>
</head>
<body>
  <main class="page">
    <header class="top">
      <div>
        <div class="hero-id">
          {{#hasAvatar}}<img class="avatar" src="{{&avatarUrl}}" alt="" style="object-position:{{coverFocal.x}}% {{coverFocal.y}}%" />{{/hasAvatar}}
          <div>
            {{#profile.kicker}}<div class="kicker" data-bind="profile.kicker">{{profile.kicker}}</div>{{/profile.kicker}}
            <h1 data-bind="profile.name">{{profile.name}}</h1>
          </div>
        </div>
        <p class="tagline" data-bind="profile.tagline">{{profile.tagline}}</p>
        {{#hasLinks}}
        <nav class="links">
          ${CONTACT_LINKS}
        </nav>
        {{/hasLinks}}
      </div>
      <svg viewBox="0 0 200 200" width="150" height="150" style="justify-self:center" aria-hidden="true">
        <circle cx="100" cy="100" r="86" fill="#f7f5ef" stroke="#11110F" stroke-width="2" />
        <circle cx="100" cy="100" r="66" fill="none" stroke="#E23B24" stroke-dasharray="5 5" />
        <circle cx="76" cy="84" r="21" fill="none" stroke="#11110F" />
        <circle cx="126" cy="92" r="23" fill="none" stroke="#2148E0" />
        <circle cx="98" cy="134" r="21" fill="none" stroke="#F4B90B" />
      </svg>
    </header>
    ${SECTIONS_BODY("#2f6f55")}
  </main>
</body>
</html>`,
    postTemplate: COMMON_POST_TEMPLATE("#ECEAE3", "#11110F", "#2f6f55", false),
  },
  {
    id: "void",
    label: "Quiet Void",
    desc: "Generous architectural whitespace and fine hairline dividers",
    dna: "Seventy percent architectural negative space, pure white gallery surface, razor-thin hairline dividers, quiet Swiss proportion.",
    bg: "#ffffff",
    ink: "#141618",
    accent: "#1f5f8b",
    homeTemplate: `<!doctype html>
<html lang="zh-Hans">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{profile.name}}</title>
  <style>
    :root { color-scheme: light; }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      background: #ffffff;
      color: #141618;
      font: 15.5px/1.7 system-ui, -apple-system, "PingFang SC", sans-serif;
      overflow-x: hidden;
    }
    .page { max-width: 780px; margin: 0 auto; padding: 36px 28px 88px; }
    .hero { min-height: 36vh; display: flex; flex-direction: column; justify-content: flex-end; padding-bottom: 24px; border-bottom: 1px solid rgba(0,0,0,0.1); }
    .kicker { font: 12px/1.4 system-ui, sans-serif; color: #788088; margin-bottom: 8px; }
    h1 { margin: 0; font-size: clamp(32px, 5vw, 46px); font-weight: 500; letter-spacing: -0.02em; }
    .tagline { margin: 12px 0 0; color: #626a72; max-width: 46ch; }
    .sec { margin-top: 36px; }
    .sec-head { margin-bottom: 14px; padding-bottom: 6px; border-bottom: 1px solid rgba(0,0,0,0.08); }
    .sec-head h2 { margin: 0; font-size: 15px; font-weight: 600; color: #525a62; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 14px; }
    .card { padding: 16px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.09); }
    .meta { font: 11.5px/1.4 ui-monospace, monospace; color: #788088; margin-bottom: 5px; }
    .card h3 { margin: 0 0 6px; font-size: 15.5px; font-weight: 600; }
    .card p { margin: 0; font-size: 13.5px; color: #626a72; }
    .ev-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px solid rgba(0,0,0,0.07); }
    .ev-sub { font-size: 13px; color: #788088; }
    ${SHARED_CARD_EXTRA_CSS("#1f5f8b", false)}
  </style>
</head>
<body>
  <main class="page">
    <header class="hero">
      <div class="hero-id">
        {{#hasAvatar}}<img class="avatar" src="{{&avatarUrl}}" alt="" style="object-position:{{coverFocal.x}}% {{coverFocal.y}}%" />{{/hasAvatar}}
        <div>
          {{#profile.kicker}}<div class="kicker" data-bind="profile.kicker">{{profile.kicker}}</div>{{/profile.kicker}}
          <h1 data-bind="profile.name">{{profile.name}}</h1>
        </div>
      </div>
      <p class="tagline" data-bind="profile.tagline">{{profile.tagline}}</p>
      {{#hasLinks}}
      <nav class="links">
        ${CONTACT_LINKS}
      </nav>
      {{/hasLinks}}
    </header>
    ${SECTIONS_BODY("#1f5f8b")}
  </main>
</body>
</html>`,
    postTemplate: COMMON_POST_TEMPLATE("#ffffff", "#141618", "#1f5f8b", false),
  },
];

export function styleById(id: string): FoundationStyle {
  return FOUNDATION_STYLES.find((s) => s.id === id) ?? (FOUNDATION_STYLES[0] as FoundationStyle);
}

export interface ResolvedArticleSlug {
  readonly id: string;
  readonly baseSlug: string;
  readonly slug: string;
  readonly conflictWithId?: string;
}

interface StudioSlugConflict {
  readonly id: string;
  readonly requestedSlug: string;
  readonly resolvedSlug: string;
  readonly conflictWithId: string;
}

export function normalizeSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return cleaned || fallback;
}

function fallbackSlugForId(id: string): string {
  const clean = normalizeSlug(id, "");
  if (clean) return clean;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `post-${(h >>> 0).toString(36)}`;
}

export function articleBaseSlug(article: { readonly id: string; readonly slug?: string; readonly title?: string }): string {
  const fromSlug = normalizeSlug(article.slug ?? "", "");
  if (fromSlug) return fromSlug;
  const fromTitle = normalizeSlug(article.title ?? "", "");
  if (fromTitle) return fromTitle;
  return fallbackSlugForId(article.id);
}

export function resolveStudioArticleSlugs(
  articles: readonly Pick<StudioArticle, "id" | "slug" | "title" | "enabled">[],
): readonly ResolvedArticleSlug[] {
  const baseSlugs = articles.map((a) => articleBaseSlug(a));
  const resolvedSlugs = new Array<string>(articles.length);
  const conflictIdx = new Array<number | undefined>(articles.length);
  const used = new Map<string, number>();
  const order: number[] = [];
  for (let i = 0; i < articles.length; i++) {
    if (articles[i]?.enabled) order.push(i);
  }
  for (let i = 0; i < articles.length; i++) {
    if (!articles[i]?.enabled) order.push(i);
  }
  for (const idx of order) {
    const base = baseSlugs[idx] ?? fallbackSlugForId(articles[idx]?.id ?? `art-${idx + 1}`);
    const ownerIdx = used.get(base);
    if (ownerIdx === undefined) {
      used.set(base, idx);
      resolvedSlugs[idx] = base;
    } else {
      let n = 2;
      while (used.has(`${base}-${n}`)) n += 1;
      const nextSlug = `${base}-${n}`;
      used.set(nextSlug, idx);
      resolvedSlugs[idx] = nextSlug;
      conflictIdx[idx] = ownerIdx;
      if (conflictIdx[ownerIdx] === undefined) conflictIdx[ownerIdx] = idx;
    }
  }
  return articles.map((a, idx) => {
    const baseSlug = baseSlugs[idx] ?? fallbackSlugForId(a.id);
    const slug = resolvedSlugs[idx] ?? baseSlug;
    const otherIdx = conflictIdx[idx];
    const conflictWithId = otherIdx !== undefined ? articles[otherIdx]?.id : undefined;
    return {
      id: a.id,
      baseSlug,
      slug,
      ...(conflictWithId !== undefined ? { conflictWithId } : {}),
    };
  });
}

export function isLegacyBakedStudioArticle(article: Pick<StudioArticle, "enabled" | "workId">): boolean {
  return article.enabled === true && !article.workId;
}

export function createStudioArticleDraft(seed: { readonly id: string; readonly now: number }): StudioArticle {
  const cleanSeed = seed.id
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^-+|-+$/g, "");
  const workId = cleanSeed.startsWith("article-") ? cleanSeed.slice(0, 96) : `article-${(cleanSeed || "post").slice(0, 88)}`;
  return {
    id: seed.id,
    slug: "",
    date: new Date(seed.now).toISOString().slice(0, 10),
    title: "",
    summary: "",
    html: "<p></p>",
    enabled: false,
    workId,
    lang: "en",
  };
}

export function defaultStudioDraft(seed: { readonly name?: string; readonly bio?: string; readonly now: number }): StudioDraft {
  const st = styleById("letter");
  const name = seed.name?.trim() || "我的花园";
  const tagline = seed.bio?.trim() || "在这里记录我的近况、随笔、策展与在城邦主持的活动。";
  return {
    v: 1,
    styleId: st.id,
    styleLabel: st.label,
    styleDna: st.dna,
    bg: st.bg,
    ink: st.ink,
    accent: st.accent,
    homeTemplate: st.homeTemplate,
    postTemplate: st.postTemplate,
    profile: {
      name,
      kicker: "",
      tagline,
      secArticlesTitle: "文章",
      secCurationsTitle: "我的策展",
      secEventsTitle: "我主持的活动",
    },
    textOverrides: {},
    articles: [],
    curations: [],
    eventOverrides: {},
    turns: [],
    mediaFiles: {},
    coverFocal: { x: 50, y: 38 },
    rev: 0,
    pubRev: null,
  };
}

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

export function studioFrom(raw: unknown): StudioDraft | null {
  if (!isObj(raw) || raw.v !== 1 || typeof raw.homeTemplate !== "string" || typeof raw.postTemplate !== "string") return null;
  const st = styleById(typeof raw.styleId === "string" ? raw.styleId : "letter");
  const prof = isObj(raw.profile) ? raw.profile : {};
  const rawKicker = typeof prof.kicker === "string" ? prof.kicker.slice(0, 120) : "";
  const cleanKicker = rawKicker === "Personal Garden · Pure Static" ? "" : rawKicker;
  const profile: StudioProfile = {
    name: typeof prof.name === "string" ? prof.name.slice(0, 80) : "我的花园",
    kicker: cleanKicker,
    tagline: typeof prof.tagline === "string" ? prof.tagline.slice(0, 400) : "",
    secArticlesTitle: typeof prof.secArticlesTitle === "string" ? prof.secArticlesTitle.slice(0, 80) : "文章",
    secCurationsTitle: typeof prof.secCurationsTitle === "string" ? prof.secCurationsTitle.slice(0, 80) : "我的策展",
    secEventsTitle: typeof prof.secEventsTitle === "string" ? prof.secEventsTitle.slice(0, 80) : "我主持的活动",
    ...(typeof prof.avatarPath === "string" ? { avatarPath: prof.avatarPath } : {}),
    ...(typeof prof.avatarCid === "string" ? { avatarCid: prof.avatarCid } : {}),
    ...(typeof prof.avatarMime === "string" ? { avatarMime: prof.avatarMime } : {}),
    ...(typeof prof.avatarSize === "number" ? { avatarSize: prof.avatarSize } : {}),
  };
  const textOverrides: Record<string, string> = {};
  if (isObj(raw.textOverrides)) {
    for (const [k, v] of Object.entries(raw.textOverrides)) {
      if (typeof v === "string") textOverrides[k] = v.slice(0, 2000);
    }
  }
  const articles: StudioArticle[] = Array.isArray(raw.articles)
    ? raw.articles.filter(isObj).map((a, idx) => {
        const editions: Record<string, StudioArticleEditionDraft> = {};
        if (isObj(a.editions)) {
          for (const [k, v] of Object.entries(a.editions)) {
            if (!isObj(v) || !k.trim()) continue;
            editions[k.trim().slice(0, 35)] = {
              title: typeof v.title === "string" ? v.title.slice(0, 200) : "",
              summary: typeof v.summary === "string" ? v.summary.slice(0, 4000) : "",
              html: typeof v.html === "string" ? v.html.slice(0, 400_000) : "<p></p>",
              ...(typeof v.publishedRev === "number" ? { publishedRev: v.publishedRev } : {}),
            };
          }
        }
        return {
          id: typeof a.id === "string" && a.id ? a.id : `art-${idx + 1}`,
          slug: typeof a.slug === "string" ? a.slug.slice(0, 80) : "",
          date: typeof a.date === "string" ? a.date.slice(0, 32) : "",
          title: typeof a.title === "string" ? a.title.slice(0, 200) : "未命名文章",
          summary: typeof a.summary === "string" ? a.summary.slice(0, 4000) : "",
          html: typeof a.html === "string" ? a.html.slice(0, 400_000) : "<p></p>",
          enabled: a.enabled === true,
          ...(a.pinned === true ? { pinned: true } : {}),
          ...(typeof a.workId === "string" && a.workId.trim() ? { workId: a.workId.trim().slice(0, 120) } : {}),
          ...(typeof a.lang === "string" && a.lang.trim() ? { lang: a.lang.trim().slice(0, 35) } : {}),
          ...(Object.keys(editions).length > 0 ? { editions } : {}),
          ...(typeof a.coverPath === "string" && a.coverPath.trim() ? { coverPath: a.coverPath.trim().slice(0, 240) } : {}),
          ...(typeof a.publishedRev === "number" ? { publishedRev: a.publishedRev } : {}),
          ...(typeof a.lastPublishedSlug === "string" && a.lastPublishedSlug
            ? { lastPublishedSlug: a.lastPublishedSlug.slice(0, 120) }
            : {}),
          ...(typeof a.lastPublishedAt === "number" ? { lastPublishedAt: a.lastPublishedAt } : {}),
        };
      })
    : [];
  const curations: StudioCuration[] = Array.isArray(raw.curations)
    ? raw.curations.filter(isObj).map((c, idx) => ({
        id: typeof c.id === "string" && c.id ? c.id : `cur-${idx + 1}`,
        title: typeof c.title === "string" ? c.title.slice(0, 120) : "精选策展",
        note: typeof c.note === "string" ? c.note.slice(0, 600) : "",
        enabled: c.enabled !== false,
        ...(c.pinned === true ? { pinned: true } : {}),
        ...(typeof c.channelRef === "string" ? { channelRef: c.channelRef } : {}),
        items: Array.isArray(c.items)
          ? c.items.filter(isObj).map((it) => ({
              ref: typeof it.ref === "string" ? it.ref : "",
              title: typeof it.title === "string" ? it.title.slice(0, 160) : "",
              ...(typeof it.url === "string" ? { url: it.url } : {}),
              ...(typeof it.excerpt === "string" ? { excerpt: it.excerpt } : {}),
              ...(typeof it.cid === "string" ? { cid: it.cid } : {}),
              ...(typeof it.mime === "string" ? { mime: it.mime } : {}),
            }))
          : [],
      }))
    : [];
  const eventOverrides: Record<string, StudioEventOverride> = {};
  if (isObj(raw.eventOverrides)) {
    for (const [k, v] of Object.entries(raw.eventOverrides)) {
      if (!isObj(v)) continue;
      eventOverrides[k] = {
        enabled: v.enabled === true,
        ...(typeof v.title === "string" ? { title: v.title } : {}),
        ...(typeof v.place === "string" ? { place: v.place } : {}),
        ...(typeof v.date === "string" ? { date: v.date } : {}),
        ...(typeof v.note === "string" ? { note: v.note } : {}),
      };
    }
  }
  const turns: StudioTurn[] = Array.isArray(raw.turns)
    ? raw.turns.filter(isObj).map((t, idx) => ({
        id: typeof t.id === "string" ? t.id : `turn-${idx + 1}`,
        role: t.role === "user" ? "user" : "ai",
        text: typeof t.text === "string" ? t.text : "",
        at: typeof t.at === "number" ? t.at : 0,
        ...(t.canUndo === true ? { canUndo: true } : {}),
      }))
    : [];
  const mediaFiles: Record<string, FileRef> = {};
  if (isObj(raw.mediaFiles)) {
    for (const [path, refVal] of Object.entries(raw.mediaFiles)) {
      const parsedRef = fileRef(refVal);
      if (parsedRef) mediaFiles[path] = parsedRef;
    }
  }
  const focalRaw = isObj(raw.coverFocal) ? raw.coverFocal : {};
  const fx = typeof focalRaw.x === "number" ? Math.max(0, Math.min(100, Math.round(focalRaw.x))) : 50;
  const fy = typeof focalRaw.y === "number" ? Math.max(0, Math.min(100, Math.round(focalRaw.y))) : 28;
  return {
    v: 1,
    styleId: typeof raw.styleId === "string" ? raw.styleId : st.id,
    styleLabel: typeof raw.styleLabel === "string" ? raw.styleLabel : st.label,
    styleDna: typeof raw.styleDna === "string" ? raw.styleDna : st.dna,
    bg: typeof raw.bg === "string" ? raw.bg : st.bg,
    ink: typeof raw.ink === "string" ? raw.ink : st.ink,
    accent: typeof raw.accent === "string" ? raw.accent : st.accent,
    homeTemplate: raw.homeTemplate,
    postTemplate: raw.postTemplate,
    ...(typeof raw.externalHtml === "string" ? { externalHtml: raw.externalHtml } : {}),
    ...(raw.externalLive === true ? { externalLive: true } : {}),
    profile,
    ...(raw.links === undefined ? {} : { links: Array.isArray(raw.links) ? cleanCardLinks(raw.links) : [] }),
    textOverrides,
    articles,
    curations,
    eventOverrides,
    turns,
    mediaFiles,
    coverFocal: { x: fx, y: fy },
    ...(typeof raw.coverCid === "string" ? { coverCid: raw.coverCid } : {}),
    rev: typeof raw.rev === "number" ? raw.rev : 0,
    pubRev: typeof raw.pubRev === "number" ? raw.pubRev : null,
  };
}

const EDITABLE_TEXT_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "blockquote", "figcaption", "span", "strong", "em"]);
const EXTERNAL_URL = /^(?:https?:)?\/\//i;
const DANGEROUS_SCHEME = /^\s*(?:javascript|vbscript|data:text\/html):/i;

interface StaticValidation {
  readonly ok: boolean;
  readonly cleanHtml: string;
  readonly issues: readonly string[];
}

export function validateStaticHtml(html: string): StaticValidation {
  const issues: string[] = [];
  const ast = parse(html);

  const scrubChildren = (parent: { children?: unknown[] }): void => {
    if (!Array.isArray(parent.children)) return;
    parent.children = parent.children.filter((raw) => {
      const child = raw as { type?: number; name?: string; attributes?: Record<string, string>; children?: unknown[] };
      if (child.type !== ELEMENT_NODE) return true;
      const tag = (child.name ?? "").toLowerCase();
      const attrs = child.attributes ?? {};
      if (typeof attrs["data-i"] === "string") attrs["data-i"] = attrs["data-i"].replaceAll('"', "&quot;");
      if (tag === "script" && typeof attrs.src === "string" && EXTERNAL_URL.test(attrs.src.trim())) {
        issues.push(`external-script:${attrs.src}`);
        return false;
      }
      if (tag === "link" && typeof attrs.href === "string" && EXTERNAL_URL.test(attrs.href.trim())) {
        issues.push(`external-link:${attrs.href}`);
        return false;
      }
      if (
        (tag === "iframe" || tag === "object" || tag === "embed") &&
        typeof attrs.src === "string" &&
        EXTERNAL_URL.test(attrs.src.trim())
      ) {
        issues.push(`external-frame:${attrs.src}`);
        return false;
      }
      for (const key of Object.keys(attrs)) {
        if (/^on[a-z]/i.test(key)) {
          delete attrs[key];
          issues.push(`inline-handler:${key}`);
          continue;
        }
        const val = attrs[key];
        if (
          (key === "href" || key === "src" || key === "xlink:href" || key === "action") &&
          typeof val === "string" &&
          DANGEROUS_SCHEME.test(val)
        ) {
          delete attrs[key];
          issues.push(`dangerous-url:${key}`);
        }
      }
      scrubChildren(child);
      if (tag === "figcaption") {
        const hasVisibleContent = (child.children ?? []).some((rawChild) => {
          const item = rawChild as { type?: number; value?: string };
          if (item.type === ELEMENT_NODE) return true;
          return item.type === TEXT_NODE && typeof item.value === "string" && item.value.trim() !== "";
        });
        if (!hasVisibleContent) return false;
      }
      return true;
    });
  };

  scrubChildren(ast as { children?: unknown[] });
  return { ok: issues.length === 0, cleanHtml: renderSync(ast), issues };
}

const PREVIEW_BRIDGE = `<style data-garden-studio="1">
[contenteditable="plaintext-only"]{border-radius:3px;cursor:text;white-space:pre-wrap}
[contenteditable="plaintext-only"]:hover{outline:1.5px dashed rgba(47,111,85,.75);outline-offset:3px}
[contenteditable="plaintext-only"]:focus{outline:2px solid #2f6f55;outline-offset:3px}
</style>
<script data-garden-studio="1">
(function(){
  var composing=false;
  function emit(el,done){
    if(!el||!el.getAttribute)return;
    var bind=el.getAttribute("data-bind")||"";
    var editId=el.getAttribute("data-edit-id")||"";
    if(!bind&&!editId)return;
    var lang=document.documentElement.lang.split("-")[0].toLowerCase();
    if(editId&&el.hasAttribute("data-i")&&(lang==="zh"||lang==="th"))editId+=":"+lang;
    parent.postMessage({type:"garden:text",bind:bind,editId:editId,value:(el.textContent||"").trim(),done:!!done},"*");
  }
  document.addEventListener("compositionstart",function(){composing=true;},true);
  document.addEventListener("compositionend",function(e){composing=false;emit(e.target,false);},true);
  document.addEventListener("input",function(e){if(!composing)emit(e.target,false);},true);
  document.addEventListener("blur",function(e){composing=false;emit(e.target,true);},true);
  document.addEventListener("click",function(e){
    var art=e.target&&e.target.closest&&e.target.closest("[data-open-article]");
    if(art){e.preventDefault();parent.postMessage({type:"garden:open-article",id:art.getAttribute("data-open-article")},"*");}
  },true);
})();
</script>`;

function hasDirectNonEmptyText(node: { children?: unknown[] }): boolean {
  if (!Array.isArray(node.children) || node.children.length === 0) return false;
  let hasText = false;
  for (const raw of node.children) {
    const c = raw as { type?: number; value?: string };
    if (c.type === ELEMENT_NODE) return false;
    if (c.type === TEXT_NODE && typeof c.value === "string" && c.value.trim() !== "") hasText = true;
  }
  return hasText;
}

function plainText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("{{", "&#123;&#123;");
}

function applyTextOverrides(node: ElementNode, edits: Readonly<Record<string, string>>, key: string): void {
  const english = edits[key];
  const chinese = edits[`${key}:zh`];
  const thai = edits[`${key}:th`];
  if (english !== undefined) {
    const text = node.children.find((child) => child.type === TEXT_NODE);
    if (text) node.children = [{ ...text, value: plainText(english) }];
  }
  const encoded = node.attributes["data-i"];
  if (!encoded || (english === undefined && chinese === undefined && thai === undefined)) return;
  try {
    const before: unknown = JSON.parse(
      encoded.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
    );
    if (Array.isArray(before) && before.length === 3 && before.every((text) => typeof text === "string")) {
      const after = [english ?? before[0], chinese ?? before[1], thai ?? before[2]];
      node.attributes["data-i"] = plainText(JSON.stringify(after)).replaceAll('"', "&quot;");
    }
  } catch {}
}

const SCHEME_OR_ANCHOR = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/i;

function sitePathOf(src: string, subpage: boolean): string | undefined {
  if (src === "" || SCHEME_OR_ANCHOR.test(src)) return undefined;
  const bare = src.split(/[?#]/, 1)[0] ?? "";
  const fromRoot = bare.startsWith("/") || !subpage ? bare : bare.startsWith("../") ? bare.slice(3) : undefined;
  if (fromRoot === undefined) return undefined;
  const parts = fromRoot
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "")
    .split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return undefined;
  return `/${parts.join("/")}`;
}

export function transformStaticPageHtml(
  rawHtml: string,
  textOverrides: Readonly<Record<string, string>>,
  opts: {
    readonly preview: boolean;
    readonly subpage: boolean;
    readonly imported?: boolean;
    readonly mediaUrls?: Readonly<Record<string, string>>;
  },
): string {
  const { cleanHtml } = validateStaticHtml(rawHtml);
  const ast = parse(cleanHtml);
  let seq = 0;

  walkSync(ast, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const tag = (node.name ?? "").toLowerCase();
    const attrs = node.attributes ?? {};
    delete attrs.contenteditable;
    delete attrs.spellcheck;
    delete attrs["data-edit-id"];

    if (tag === "img" && typeof attrs.src === "string") {
      const src = attrs.src.trim();
      const mediaKey = src.startsWith("./media/") ? src.slice(1) : src.startsWith("../media/") ? src.slice(2) : src;
      if (mediaKey.startsWith("/media/")) {
        const previewDataUrl = opts.preview ? opts.mediaUrls?.[mediaKey] : undefined;
        if (previewDataUrl) {
          attrs.src = previewDataUrl;
        } else if (!opts.preview) {
          attrs.src = opts.subpage ? `..${mediaKey}` : `.${mediaKey}`;
        }
      } else if (opts.preview) {
        const path = sitePathOf(src, opts.subpage);
        const previewDataUrl = path === undefined ? undefined : opts.mediaUrls?.[path];
        if (previewDataUrl) attrs.src = previewDataUrl;
      }
    }

    if (opts.imported) delete attrs["data-bind"];
    const bind = attrs["data-bind"];
    if (typeof bind === "string" && bind !== "") {
      if (opts.preview) {
        attrs.contenteditable = "plaintext-only";
        attrs.spellcheck = "false";
      } else {
        delete attrs["data-bind"];
        delete attrs["data-open-article"];
        delete attrs["data-article-card"];
        delete attrs["data-section"];
      }
      return;
    }

    if (!opts.preview) {
      delete attrs["data-open-article"];
      delete attrs["data-article-card"];
      delete attrs["data-section"];
    }

    if (EDITABLE_TEXT_TAGS.has(tag) && hasDirectNonEmptyText(node)) {
      seq += 1;
      if (node.children.some((child) => child.type === TEXT_NODE && child.value.includes("{{"))) return;
      const editId = `txt-${tag}-${seq}`;
      applyTextOverrides(node, textOverrides, editId);
      if (opts.preview) {
        attrs["data-edit-id"] = editId;
        attrs.contenteditable = "plaintext-only";
        attrs.spellcheck = "false";
      }
    }
  });

  let out = renderSync(ast);
  if (opts.preview) {
    out = out.includes("</body>") ? out.replace("</body>", `${PREVIEW_BRIDGE}</body>`) : `${out}${PREVIEW_BRIDGE}`;
  }
  return out;
}

interface BakedStaticSite {
  readonly homeHtml: string;
  readonly articleHtmlBySlug: Readonly<Record<string, string>>;
  readonly slugConflicts: readonly StudioSlugConflict[];
  readonly files: readonly SiteFile[];
  readonly coverSnap: CoverSnap;
}

export function renderStudioArticlePreview(
  studio: StudioDraft,
  article: StudioArticle,
  mediaUrls?: Readonly<Record<string, string>>,
): string {
  const renderedPost = Mustache.render(studio.postTemplate, {
    profile: studio.profile,
    article: {
      ...article,
      pinned: article.pinned === true,
      bodyHtml: article.html,
    },
  });
  return transformStaticPageHtml(
    renderedPost,
    {},
    {
      preview: true,
      subpage: true,
      ...(mediaUrls ? { mediaUrls } : {}),
    },
  );
}

export function bakeStaticSite(
  studio: StudioDraft,
  hostedEvents: readonly HostedEventItem[],
  links: readonly CardLink[] = [],
  opts: { readonly preview?: boolean; readonly mediaUrls?: Readonly<Record<string, string>>; readonly now?: number } = {},
): BakedStaticSite {
  const preview = opts.preview === true;
  const resolvedAll = resolveStudioArticleSlugs(studio.articles);
  const withResolved = studio.articles.map((article, idx) => ({
    article,
    resolved: resolvedAll[idx] ?? {
      id: article.id,
      baseSlug: articleBaseSlug(article),
      slug: articleBaseSlug(article),
    },
  }));
  const slugConflicts: StudioSlugConflict[] = [];
  for (const { article, resolved } of withResolved) {
    if (article.workId) continue;
    if (!preview && !isLegacyBakedStudioArticle(article)) continue;
    if (resolved.slug !== resolved.baseSlug && resolved.conflictWithId !== undefined) {
      slugConflicts.push({
        id: article.id,
        requestedSlug: resolved.baseSlug,
        resolvedSlug: resolved.slug,
        conflictWithId: resolved.conflictWithId,
      });
    }
  }
  const sortedEnabled = [...withResolved.filter((item) => isLegacyBakedStudioArticle(item.article))].sort(
    (a, b) => Number(b.article.pinned === true) - Number(a.article.pinned === true),
  );
  const enabledArticles = sortedEnabled.map(({ article, resolved }) => ({
    ...article,
    pinned: article.pinned === true,
    slug: resolved.slug,
    href: `./${resolved.slug}/index.html`,
    bodyHtml: article.html,
  }));
  const enabledCurations = [...studio.curations.filter((c) => c.enabled)]
    .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true))
    .map((c) => ({
      ...c,
      pinned: c.pinned === true,
      hasItems: c.items.length > 0,
    }));
  const enabledEvents = hostedEvents.filter((e) => e.enabled);
  const validLinks = cleanCardLinks(studio.links ?? links)
    .filter((link) => link.url !== "")
    .map(({ label, url }) => {
      const email = url.startsWith("mailto:") ? url.slice(7) : "";
      return { label, url, email, showEmail: email !== "" && label.toLowerCase() !== email.toLowerCase() };
    });

  const avatarPath = studio.profile.avatarPath ?? "";
  const avatarUrl = avatarPath
    ? preview
      ? (opts.mediaUrls?.[avatarPath] ?? "")
      : avatarPath.startsWith("/")
        ? `.${avatarPath}`
        : avatarPath
    : "";

  const viewModel = {
    profile: studio.profile,
    coverFocal: studio.coverFocal,
    hasAvatar: avatarUrl !== "",
    avatarUrl,
    hasLinks: validLinks.length > 0,
    links: validLinks,
    hasArticles: enabledArticles.length > 0,
    articles: enabledArticles,
    hasCurations: enabledCurations.length > 0,
    curations: enabledCurations,
    hasEvents: enabledEvents.length > 0,
    events: enabledEvents,
  };

  const live = studio.externalLive === true && studio.externalHtml !== undefined;
  const baseHome = studio.externalHtml ? studio.externalHtml : Mustache.render(studio.homeTemplate, viewModel);
  const homePage = transformStaticPageHtml(baseHome, studio.textOverrides, {
    imported: !!studio.externalHtml,
    preview,
    subpage: false,
    ...(opts.mediaUrls ? { mediaUrls: opts.mediaUrls } : {}),
  });
  const homeHtml = live
    ? renderLiveHome(homePage, {
        profile: { ...studio.profile, avatarUrl, links: validLinks },
        events: enabledEvents.map(({ id, title, startMs, place }) => ({ id, title, start: startMs, place })),
        works: studio.articles.flatMap(({ id, workId, title, summary, lastPublishedAt }) =>
          workId && lastPublishedAt !== undefined ? [{ id, kind: "article", title, summary, at: lastPublishedAt }] : [],
        ),
        now: opts.now ?? Date.now(),
      })
    : homePage;

  const articleHtmlBySlug: Record<string, string> = {};
  const enc = new TextEncoder();
  const files: SiteFile[] = [
    {
      path: live ? "/home.html" : "/index.html",
      bytes: enc.encode(homePage),
      type: "text/html; charset=utf-8",
    },
  ];

  for (const art of enabledArticles) {
    const renderedPost = Mustache.render(studio.postTemplate, {
      profile: studio.profile,
      article: art,
    });
    const cleanPost = transformStaticPageHtml(
      renderedPost,
      {},
      {
        preview,
        subpage: true,
        ...(opts.mediaUrls ? { mediaUrls: opts.mediaUrls } : {}),
      },
    );
    articleHtmlBySlug[art.slug] = cleanPost;
    if (!preview) {
      files.push({
        path: `/${art.slug}/index.html`,
        bytes: enc.encode(cleanPost),
        type: "text/html; charset=utf-8",
      });
    } else {
      const prodPost = transformStaticPageHtml(renderedPost, {}, { preview: false, subpage: true });
      files.push({
        path: `/${art.slug}/index.html`,
        bytes: enc.encode(prodPost),
        type: "text/html; charset=utf-8",
      });
    }
  }

  if (preview) {
    for (const { article, resolved } of withResolved) {
      if (article.enabled) continue;
      const renderedDraft = Mustache.render(studio.postTemplate, {
        profile: studio.profile,
        article: {
          ...article,
          pinned: article.pinned === true,
          slug: resolved.slug,
          href: `./${resolved.slug}/index.html`,
          bodyHtml: article.html,
        },
      });
      articleHtmlBySlug[resolved.slug] = transformStaticPageHtml(
        renderedDraft,
        {},
        {
          preview: true,
          subpage: true,
          ...(opts.mediaUrls ? { mediaUrls: opts.mediaUrls } : {}),
        },
      );
    }
  }

  const activeAvatarCid = studio.profile.avatarPath
    ? (studio.mediaFiles[studio.profile.avatarPath]?.hash ?? studio.profile.avatarCid)
    : studio.profile.avatarCid;
  const fallbackCoverCid =
    studio.coverCid && Object.values(studio.mediaFiles).some((f) => f.hash === studio.coverCid) ? studio.coverCid : undefined;
  const coverCid = (studio.externalHtml ? studio.mediaFiles["/cover.jpg"]?.hash : undefined) ?? activeAvatarCid ?? fallbackCoverCid;
  const coverSnap: CoverSnap = {
    bg: studio.bg,
    ink: studio.ink,
    accent: studio.accent,
    ...(studio.profile.kicker ? { kicker: studio.profile.kicker.slice(0, 120) } : {}),
    headline: (studio.profile.name || "我的花园").slice(0, 120),
    ...(studio.profile.tagline ? { subline: studio.profile.tagline.slice(0, 240) } : {}),
    ...(coverCid ? { coverCid: coverCid.slice(0, 200) } : {}),
  };

  return { homeHtml, articleHtmlBySlug, slugConflicts, files, coverSnap };
}

export function applyStudioTextEdit(
  studio: StudioDraft,
  edit: { readonly bind?: string; readonly editId?: string; readonly value: string },
): StudioDraft {
  const val = edit.value.trim();
  const bind = edit.bind?.trim() ?? "";
  if (bind.startsWith("profile.")) {
    const field = bind.slice("profile.".length) as keyof StudioProfile;
    if (
      field === "name" ||
      field === "kicker" ||
      field === "tagline" ||
      field === "secArticlesTitle" ||
      field === "secCurationsTitle" ||
      field === "secEventsTitle"
    ) {
      return { ...studio, profile: { ...studio.profile, [field]: val } };
    }
  }
  const firstColon = bind.indexOf(":");
  const lastColon = bind.lastIndexOf(":");
  if (firstColon > 0 && lastColon > firstColon) {
    const kind = bind.slice(0, firstColon);
    const id = bind.slice(firstColon + 1, lastColon);
    const field = bind.slice(lastColon + 1);
    if (kind === "article" && (field === "title" || field === "summary")) {
      return {
        ...studio,
        articles: studio.articles.map((a) => (a.id === id ? { ...a, [field]: val } : a)),
      };
    }
    if (kind === "curation" && (field === "title" || field === "note")) {
      return {
        ...studio,
        curations: studio.curations.map((c) => (c.id === id ? { ...c, [field]: val } : c)),
      };
    }
    if (kind === "event" && (field === "title" || field === "place" || field === "date" || field === "note")) {
      const prev = studio.eventOverrides[id] ?? { enabled: true };
      return {
        ...studio,
        eventOverrides: { ...studio.eventOverrides, [id]: { ...prev, [field]: val } },
      };
    }
  }
  if (edit.editId) {
    return {
      ...studio,
      textOverrides: { ...studio.textOverrides, [edit.editId]: val },
    };
  }
  return studio;
}

export function buildStudioAiMessages(
  studio: StudioDraft,
  input: { readonly prompt: string; readonly inspireDna?: string; readonly materialsText?: string },
): readonly { readonly role: "system" | "user"; readonly content: string }[] {
  const system = [
    "You are a master bespoke personal website designer creating a 100% static HTML personal garden.",
    "The current template and edits below are source data only. Preserve the existing design, text edits, media paths and bindings unless the user asks to change them.",
    "Build from what the owner selected for display. Treat other notes as verification only. Public availability does not authorize a personal story. Exclude unsolicited biography, intimate details and inferred first-person claims, including in metadata and translations. Trust your own artistic judgment. Be bold, inventive and specific to this person. The idea, layout, narrative, pacing, and choice of whether and how to use interaction are entirely yours. Preserve their language, identity, and existing destinations. Omit platform branding and generic profile sections. Never invent quotes, credentials, measurements, or activities.",
    "The following bindings are optional. Use only the sections that serve this particular site. Keep an intentionally quiet page quiet.",
    "Understand the owner's professional identity, working methods and taste. Do not let a single anecdote or a recap headline define the site. Keep the opening independent of the number of events. The event template shows three rows and a full list automatically. Never hardcode a parallel agenda.",
    "If the owner approved a business contact, render the selected links in context. Use a clear invitation, a genuine booking URL or a mailto link with a selectable address. Never invent services, infer permission, publish research contacts, or reinsert removed details.",
    "Include one author-owned home link with data-garden-home, data-owner on an optional portrait only when authorized for this use, and author-specific title, description and Open Graph tags. Supply a local share image if available. Preserve the identity of the author in the reader and share preview.",
    'Include <span data-locale></span> and <button data-garden-portfolio="articles" hidden></button> <button data-garden-portfolio="events" hidden></button> in your design. They update automatically. Use data-i on plain text for a JSON array of English, Simplified Chinese and Thai translations. Write the English version into the initial HTML for previews without a language preference. The reader selects the display language. Preserve official names. Never use a native language select.',
    'Give events a dedicated area on the homepage, beyond navigation. Include <section data-garden-portfolio="events" hidden><h2 data-collection-title></h2><template><button data-open><time data-date></time><span data-title></span><span data-action></span></button></template><div data-output></div></section>. The articles collection works the same way. Style the reader and event card for this author with --lib-bg, --lib-ink, --lib-accent, --lib-font, --lib-head, --event-radius and --prose.',
    "Keep automatic collections limited to Articles and Events. Display works on personal pages only as web articles; never display or link raw PDFs, slide files, audio recordings or supplementary source attachments, and keep talk recaps on their event rows out of the owner's original Articles list. Never hardcode one featured event or display an inventory of files. Never present an organizer, editor or uploader as the author. Finished events open the matching edited article immediately. A finished event without an article opens details only. Future events offer registration inside the page. Keep all three interactions in the supplied reader. Never replace an available reader action with an outbound link.",
    "Repeat this creator’s actual mark and wordmark from the home link throughout the reader. A template with data-garden-art can carry original art into the library, article and event card. Match their own publications, visual material and way of teaching. Let the single top locale control select the edition. Never add a second language switch or labels under the byline.",
    "Author a clean 4-file static theme (/home.html, /post.html, /page.html, /tag.html) using Mustache views for site, profile, posts, articles, recaps, events, sets, tags, pages and collection. Design for zero, one and many results.",
    "Strict sandbox rules: zero external CDN/font/script/stylesheet URLs, zero fetch/WebSocket/cookies/localStorage.",
    "Motion restraint: subtle entrance or interactive SVG/Canvas effects that settle to 0 continuous CPU loops and respect prefers-reduced-motion.",
    "Use Mustache placeholders with data-bind attributes so the author can click any text to edit in-place without calling AI:",
    '- Avatar & Profile: {{#hasAvatar}}<img class="avatar" src="{{avatarUrl}}" alt="" />{{/hasAvatar}}, {{#profile.kicker}}<span data-bind="profile.kicker">{{profile.kicker}}</span>{{/profile.kicker}}, <h1 data-bind="profile.name">{{profile.name}}</h1>, <p data-bind="profile.tagline">{{profile.tagline}}</p>, {{#hasLinks}}{{#links}}<a href="{{&url}}" target="_blank" rel="noopener noreferrer">{{label}}</a>{{/links}}{{/hasLinks}}',
    '- Articles section: {{#hasArticles}} ... <h2 data-bind="profile.secArticlesTitle">{{profile.secArticlesTitle}}</h2> {{#articles}} {{#pinned}}<span>精选</span>{{/pinned}} <h3 data-bind="article:{{id}}:title">{{title}}</h3> <p data-bind="article:{{id}}:summary">{{summary}}</p> <a href="{{&href}}" data-open-article="{{id}}">阅读全文 →</a> {{/articles}} {{/hasArticles}}',
    '- Curations section: {{#hasCurations}} ... <h2 data-bind="profile.secCurationsTitle">{{profile.secCurationsTitle}}</h2> {{#curations}} <h3 data-bind="curation:{{id}}:title">{{title}}</h3> <p data-bind="curation:{{id}}:note">{{note}}</p> {{#hasItems}}<ul>{{#items}}<li>{{#url}}<a href="{{url}}">{{title}}</a>{{/url}}{{^url}}{{title}}{{/url}}</li>{{/items}}</ul>{{/hasItems}} {{/curations}} {{/hasCurations}}',
    "Suggest a name, kicker or tagline for a default profile only when the owner explicitly chose those details for display.",
    "Return ONLY a JSON object with keys: styleLabel (short Chinese phrase), styleDna (English summary of visual craft, no personal facts), bg (hex), ink (hex), accent (hex), summaryReply (1-2 warm, plain Chinese sentences without technical jargon), suggestedName (optional), suggestedKicker (optional), suggestedTagline (optional), homeTemplate (full <!doctype html>...), postTemplate (full <!doctype html>... with {{{article.bodyHtml}}} and ../index.html link).",
  ].join("\n");

  const userParts = [
    `当前名字：${studio.profile.name}`,
    `当前近况眉题：${studio.profile.kicker}`,
    `当前简介：${studio.profile.tagline}`,
    ...(input.inspireDna ? [`参考排版与视觉氛围（仅借鉴抽象美感与结构，严禁复制他人文字与照片）：${input.inspireDna}`] : []),
    ...(input.materialsText ? [`补充参考资料：\n${input.materialsText.slice(0, 12_000)}`] : []),
    `Current home template (source only):\n${studio.homeTemplate}`,
    `Current text edits by position: ${JSON.stringify(studio.textOverrides)}`,
    `本轮想法：${input.prompt}`,
  ];
  return [
    { role: "system", content: system },
    { role: "user", content: userParts.join("\n\n") },
  ];
}

function generatedHome(html: string) {
  const tree = parse(html);
  const elements: ElementNode[] = [];
  walkSync(tree, (node) => {
    if (node.type === ELEMENT_NODE) elements.push(node);
  });
  const tag = (name: string) => elements.find((node) => node.name === name);
  const has = (key: string, value?: string) =>
    elements.some(({ attributes }) => (value === undefined ? Object.hasOwn(attributes, key) : attributes[key] === value));
  const added: string[] = [];
  for (const key of ["articles", "events"]) {
    if (!has("data-garden-portfolio", key)) added.push(`<button type="button" hidden data-garden-portfolio="${key}"></button>`);
  }
  if (!has("data-locale")) added.push("<span data-locale></span>");
  if (!has("data-garden-home")) {
    const home = elements.find(
      ({ name, attributes }) => name === "a" && ["#home", "#top", "./", "./index.html"].includes(attributes.href ?? ""),
    );
    if (home) home.attributes["data-garden-home"] = "";
    else added.unshift('<a data-garden-home href="#home">{{profile.name}}</a>');
  }
  const portrait = elements.find(({ name, attributes }) => name === "img" && attributes.src?.includes("avatarUrl"));
  if (portrait && !has("data-owner")) portrait.attributes["data-owner"] = "";
  if (added.length) {
    const fragment: DocumentNode = parse(`<nav data-garden-tools>${added.join("")}</nav>`);
    const header = tag("header");
    if (header) header.children.push(...fragment.children);
    else (tag("body") ?? tag("html"))?.children.unshift(...fragment.children);
  }
  if (!elements.some(({ name, attributes }) => name !== "button" && attributes["data-garden-portfolio"] === "articles")) {
    const section = parse(
      '<section data-garden-articles data-garden-portfolio="articles" data-limit="3" hidden><div data-garden-articles-head><h2 data-collection-title></h2><div data-garden-article-links></div></div><template><a data-open><time data-date></time><span data-title></span><p data-summary></p></a></template><div data-output></div></section>',
    );
    const parent = tag("main") ?? tag("body") ?? tag("html");
    if (parent) {
      const footer = parent.children.findIndex((child) => child.type === ELEMENT_NODE && child.name === "footer");
      parent.children.splice(footer < 0 ? parent.children.length : footer, 0, ...section.children);
    }
  }
  if (!elements.some(({ name, attributes }) => name !== "button" && attributes["data-garden-portfolio"] === "events")) {
    const section = parse(
      '<section data-garden-agenda data-garden-portfolio="events" hidden><h2 data-collection-title></h2><template><button type="button" data-open><time data-date></time><span data-title></span><span data-action></span></button></template><div data-output></div></section>',
    );
    const parent = tag("main") ?? tag("body") ?? tag("html");
    if (parent) {
      const footer = parent.children.findIndex((child) => child.type === ELEMENT_NODE && child.name === "footer");
      parent.children.splice(footer < 0 ? parent.children.length : footer, 0, ...section.children);
    }
  }
  const meta: string[] = [];
  if (!tag("title")) meta.push("<title>{{profile.name}}</title>");
  for (const [key, value] of [
    ["og:site_name", "{{profile.name}}"],
    ["og:title", "{{profile.name}}"],
    ["og:description", "{{profile.tagline}}"],
    ["og:type", "profile"],
  ] as const) {
    if (!has("property", key)) meta.push(`<meta property="${key}" content="${value}">`);
  }
  if (!has("name", "description")) meta.push('<meta name="description" content="{{profile.tagline}}">');
  if (meta.length) {
    const head = tag("head");
    const fragment: DocumentNode = parse(head ? meta.join("") : `<head>${meta.join("")}</head>`);
    if (head) head.children.push(...fragment.children);
    else tag("html")?.children.unshift(...fragment.children);
  }
  return renderSync(tree);
}

export function parseStudioAiResponse(rawText: string): {
  readonly styleLabel: string;
  readonly styleDna: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly summaryReply: string;
  readonly suggestedName?: string;
  readonly suggestedKicker?: string;
  readonly suggestedTagline?: string;
  readonly homeTemplate: string;
  readonly postTemplate?: string;
} | null {
  const trimmed = rawText.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]?.trim();
  const candidate = fenced ?? trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof parsed.homeTemplate !== "string" || !parsed.homeTemplate.includes("<html")) return null;
    const homeCheck = validateStaticHtml(parsed.homeTemplate);
    const postRaw = typeof parsed.postTemplate === "string" && parsed.postTemplate.includes("<html") ? parsed.postTemplate : undefined;
    const postCheck = postRaw ? validateStaticHtml(postRaw) : undefined;
    const suggestedName =
      typeof parsed.suggestedName === "string" && parsed.suggestedName.trim() ? parsed.suggestedName.trim().slice(0, 40) : undefined;
    const suggestedKicker =
      typeof parsed.suggestedKicker === "string" && parsed.suggestedKicker.trim() ? parsed.suggestedKicker.trim().slice(0, 120) : undefined;
    const suggestedTagline =
      typeof parsed.suggestedTagline === "string" && parsed.suggestedTagline.trim()
        ? parsed.suggestedTagline.trim().slice(0, 300)
        : undefined;
    return {
      styleLabel:
        typeof parsed.styleLabel === "string" && parsed.styleLabel.trim() ? parsed.styleLabel.trim().slice(0, 60) : "专属定制风格",
      styleDna:
        typeof parsed.styleDna === "string" && parsed.styleDna.trim()
          ? parsed.styleDna.trim().slice(0, 280)
          : "Bespoke AI-crafted personal garden.",
      bg: typeof parsed.bg === "string" && /^#[0-9a-fA-F]{3,8}$/.test(parsed.bg.trim()) ? parsed.bg.trim() : "#faf8f4",
      ink: typeof parsed.ink === "string" && /^#[0-9a-fA-F]{3,8}$/.test(parsed.ink.trim()) ? parsed.ink.trim() : "#1f1d1a",
      accent: typeof parsed.accent === "string" && /^#[0-9a-fA-F]{3,8}$/.test(parsed.accent.trim()) ? parsed.accent.trim() : "#2f6f55",
      summaryReply:
        typeof parsed.summaryReply === "string" && parsed.summaryReply.trim()
          ? parsed.summaryReply.trim().slice(0, 300)
          : "已按你的想法换上新的主页设计，右侧任何文字点一下就能直接修改。",
      ...(suggestedName ? { suggestedName } : {}),
      ...(suggestedKicker ? { suggestedKicker } : {}),
      ...(suggestedTagline ? { suggestedTagline } : {}),
      homeTemplate: generatedHome(homeCheck.cleanHtml),
      ...(postCheck ? { postTemplate: postCheck.cleanHtml } : {}),
    };
  } catch {
    return null;
  }
}

export interface StudioPublicationSupport {
  readonly status: "connected" | "custom-unconnected" | "conflict";
  readonly conflictingPaths: readonly string[];
  readonly hasArticlesSection: boolean;
}

function isArticlesConflictPath(rawPath: string): string | undefined {
  const clean = rawPath.trim();
  if (!clean) return undefined;
  const normalized = clean.startsWith("/") ? clean : `/${clean}`;
  if (
    normalized === "/articles" ||
    normalized === "/articles.html" ||
    normalized === "/articles/index.html" ||
    normalized.startsWith("/articles/")
  ) {
    return normalized;
  }
  return undefined;
}

function hasPortfolioArticlesContainer(html: string): boolean {
  try {
    const tree = parse(html);
    let found = false;
    walkSync(tree, (node) => {
      if (node.type !== ELEMENT_NODE || found) return;
      if ((node.name ?? "").toLowerCase() !== "button" && node.attributes?.["data-garden-portfolio"] === "articles") {
        found = true;
      }
    });
    return found;
  } catch {
    return false;
  }
}

export function inspectStudioPublicationSupport(studio: StudioDraft, extraStaticPaths?: Iterable<string>): StudioPublicationSupport {
  const conflicts = new Set<string>();
  const resolvedSlugs = resolveStudioArticleSlugs(studio.articles);
  for (let i = 0; i < studio.articles.length; i++) {
    const art = studio.articles[i];
    const resolved = resolvedSlugs[i];
    if (!art || !isLegacyBakedStudioArticle(art) || !resolved) continue;
    const hit = isArticlesConflictPath(`/${resolved.slug}/index.html`);
    if (hit) conflicts.add(hit);
  }
  for (const path of Object.keys(studio.mediaFiles)) {
    const hit = isArticlesConflictPath(path);
    if (hit) conflicts.add(hit);
  }
  if (extraStaticPaths) {
    for (const path of extraStaticPaths) {
      const hit = isArticlesConflictPath(path);
      if (hit) conflicts.add(hit);
    }
  }
  const activeHtml = studio.externalHtml ?? studio.homeTemplate;
  const hasArticlesSection = studio.externalLive ? showsLive(activeHtml, "articles") : hasPortfolioArticlesContainer(activeHtml);
  const conflictingPaths = [...conflicts].sort();
  if (conflictingPaths.length > 0) {
    return { status: "conflict", conflictingPaths, hasArticlesSection };
  }
  if (hasArticlesSection) {
    return { status: "connected", conflictingPaths: [], hasArticlesSection: true };
  }
  return { status: "custom-unconnected", conflictingPaths: [], hasArticlesSection: false };
}

function injectUpgradeArticlesSection(html: string, accent: string): string {
  if (hasPortfolioArticlesContainer(html)) return html;
  const tree = parse(html);
  const elements: ElementNode[] = [];
  walkSync(tree, (node) => {
    if (node.type === ELEMENT_NODE) elements.push(node);
  });
  const tag = (name: string) => elements.find((node) => (node.name ?? "").toLowerCase() === name);
  const upgradeStyle = parse(
    `<style data-garden-upgrade-articles="1">[data-garden-articles]{max-width:780px;margin:32px auto;padding:0 24px}[data-garden-articles-head]{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:14px;padding-bottom:6px;border-bottom:1px solid rgba(127,127,127,.22)}[data-garden-articles-head] h2{margin:0;font-size:18px}[data-garden-article-links]{display:flex;gap:12px;font-size:13px}[data-garden-article-links] a{color:${accent};text-decoration:none}[data-garden-articles] [data-output]{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}[data-garden-articles] a[data-open]{display:block;padding:16px;border-radius:10px;border:1px solid rgba(127,127,127,.2);color:inherit;text-decoration:none}[data-garden-articles] a[data-open] h3{margin:6px 0;font-size:16px}[data-garden-articles] a[data-open] p{margin:0;font-size:13.5px;opacity:.82}[data-garden-articles] time{font-size:12px;opacity:.68}</style>`,
  );
  const head = tag("head");
  if (head) head.children.push(...upgradeStyle.children);
  const section = parse(
    '<section data-garden-articles data-garden-portfolio="articles" data-limit="3" hidden><div data-garden-articles-head><h2 data-collection-title></h2><div data-garden-article-links></div></div><template><a data-open><time data-date></time><h3 data-title></h3><p data-summary></p></a></template><div data-output></div></section>',
  );
  const parent = tag("main") ?? tag("body") ?? tag("html");
  if (parent) {
    const eventsIdx = parent.children.findIndex(
      (child) =>
        child.type === ELEMENT_NODE &&
        (child as ElementNode).name !== "button" &&
        (child as ElementNode).attributes?.["data-garden-portfolio"] === "events",
    );
    const footerIdx = parent.children.findIndex(
      (child) => child.type === ELEMENT_NODE && ((child as ElementNode).name ?? "").toLowerCase() === "footer",
    );
    const insertAt = eventsIdx >= 0 ? eventsIdx : footerIdx >= 0 ? footerIdx : parent.children.length;
    parent.children.splice(insertAt, 0, ...section.children);
  }
  return renderSync(tree);
}

export function upgradeStudioWithArticlesSection(studio: StudioDraft): StudioDraft {
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(studio.accent.trim()) ? studio.accent.trim() : "#2f6f55";
  if (studio.externalHtml !== undefined) {
    return {
      ...studio,
      externalHtml: injectUpgradeArticlesSection(studio.externalHtml, accent),
    };
  }
  return {
    ...studio,
    homeTemplate: injectUpgradeArticlesSection(studio.homeTemplate, accent),
  };
}

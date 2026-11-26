# @pol/city-head

这个包自己管版本（semver），和别的包无关。

## 0.1.3 — 2026-11-27

- 名片有副标题时（zumind 0180），首页（路径 `/`）的 `<title>` 和 `og:title` 是「名称 · 副标题」（`@pol/contract/routes` 的 `homeTitle`），别的路径照旧只有名称；`og:site_name` 和 JSON-LD `WebSite` 的 `name` 仍只是名称。每一页另写 `<meta name="pol:tagline">`，和 `og:site_name` 一样是给页面读的约定：版面在还不知道城的副标题时用它给首页起标题。

## 0.1.2 — 2026-11-26

- 名片上的标志能当网站的小图标时（`@pol/contract/logo` 的 `iconTypeOf`：正方形的 PNG 或 JPEG，zumind 0180），每一页头部的 `<link rel="icon">` 换成标志的地址 `/.well-known/pol-head/logo?v=<版本>`，带 `type`；没有标志、WebP 或别的形状的标志，这一行一个字节都不动。`apple-touch-icon` 不动。`Place.logo` 改成 `{ path, icon }`（站点里的地址和能不能当小图标），`og:image` 照旧是站点地址加这个地址；`Head` 多一个 `icon`。标志的版本和能不能当小图标只在标志变了时算一次。

## 0.1.1 — 2026-11-26

- 只改注释：写明 `og:site_name` 也是页面自己读的约定，有它就表示头部填过、标题是城名（起降落页不改，版面在不知道城名时沿用），所以它和标题同时写、同时不写。

## 0.1.0 — 2026-11-26

- 第一个版本（zumind 0173）：主机按城的名片填好页面头部再发出。`GET /.well-known/pol-head/page` 读构建好的 `index.html`（行配置 `page`，相对主机的工作目录，即这一份上线；没配就什么都不挂，配了读不到或没有 `</head>`，行加载时就报错），标题换成名片的 name，加 description、`og:*`、`twitter:card`；nginx 用 `X-Original-URI` 带来原来的地址，城的首页另加 canonical 和 JSON-LD `WebSite`。名片取消公开（`listed: false`）或行配置 `noindex: true` 时加 `noindex`、回应带 `X-Robots-Tag: noindex`、站点地图不列地址。`robots.txt`、`sitemap.xml` 各一个端点；`logo` 把名片的 `data:` 标志发成图片，给 `og:image` 用（带版本号的地址永久缓存，带 ETag）。站点地址取 `cities` 行的 `endpoint`。名片改了下一次请求就是新的。

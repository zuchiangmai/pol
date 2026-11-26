# @pol/host

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.2.44 — 2026-11-27

- `SERVICES.md`：开关服务 `switch` 的写法、运营者的 `offer`、`pol/svc` 记录、关掉不丢东西、社交发布关着时到点的排期、副本不交出任何行，失败词加 `fixed`（zumind 0182）。

## 0.2.43 — 2026-11-27

- 城的名片加可选栏位 `tagline`（副标题，zumind 0180）：去掉首尾空白后最长 60 个字符（`CARD_LIMITS.tagline`），空串等于没有，协调者的 `pol/card` 带空串就去掉它。`cardChange` 校验它，城重签名片时带上它，`card()` 读出它，`/.well-known/pol-city` 在名片有副标题时回 `tagline`。旧名片没有这一栏照旧；旧页面、旧主机不认识它就忽略（旧主机收到只改副标题的 `pol/card` 当作「什么也没要改」，记一条警告）。

## 0.2.42 — 2026-11-26

- `SERVICES.md`：社交发布服务的应用密钥由协调者在大使馆配（`keys`、`key`），环境变量是主机的后备（zumind 0179）。

## 0.2.41 — 2026-11-26

- `CitiesService.site()`：城的网站的 origin，即配置的 `endpoint`（城的 DID 文档里 `pol` 一项给的地址）。`@pol/city-head` 用它写页面头部里的绝对地址（zumind 0173）；`pol-city` 的回应不变。

## 0.2.40 — 2026-11-26

- 登录中继 `GET /.well-known/zu-relay/<房间>` 在消息未到达或房间不存在返回 `404` 时补齐 `Cache-Control: no-store`，防止浏览器或前置代理对初始空房间的 `404` 做启发式缓存导致接收端收不到密钥。

## 0.2.39 — 2026-11-26

- 城邦签治理记录（准入、任命）时，`at` 用 `nextAt` 排在所跟记录之后。原先直接取主机当前毫秒：入城申请与准入落在同一毫秒，或申请人的时钟比主机快时，城邦自己的记录被判 `bad` 且不再重签，名单上的协调者一直任命不上。

## 0.2.38 — 2026-11-25

- 更新 `SERVICES.md`：补全社交发布城服务（`bsky`、`farcaster`、`x`、`ins`）说明，并将 `CityServices` / `AppServices` 登记路径修正为 `packages/contract/src/app.ts`。

## 0.2.37 — 2026-11-24

- `svcCall` 区分服务级 `allows`（缺认证返回 401）与调用级 `wards`（服务本身对所有人开放时，未命中角色守卫统一返回 403 `deny`，与 `provider.call()` 语义一致）。

## 0.2.36 — 2026-11-24

- `svcCall` 在读取请求体之前统一检查 `provider.wards?.[call]`（缺认证返回 401，无权限返回 403 `deny` 与拒绝理由），并转发导出 `CallWard`、`CallWards`、`ward`。

## 0.2.35 — 2026-11-24

- 将 7 个主机城服务（`ai`、`art`、`geo`、`link`、`shot`、`sola`、`stt`）与共用工具库拆为独立包 `@pol/svc-*` 与 `@pol/svc-kit`；`RecordsService` 补齐 `madeBlobs()` 供生成图片的城服务调用。行 id 与 `ctx.svc` 服务名不变。

## 0.2.34 — 2026-11-24

- 移除未再使用的 `feed` 播客订阅主机服务（`src/plugins/feed.ts` 与 `./feed` 导出）。

## 0.2.33 — 2026-11-24

- `sola-intake.ts` 同毫秒记录决胜改用 `compareCid` 按二进制 CID 逐字节比较。

## 0.2.32 — 2026-11-24

- `link.ts` 改用显式 `LookupFunction` 类型移除 `as never`，清理 `svc-probe.test.ts` 逗号运算符。

## 0.2.31 — 2026-11-24

- 在 `svc-kit` 补充 `asArray` 守卫并清理 `svc` 与宿主插件中的全部 `as unknown` 强转。

## 0.2.30 — 2026-11-24

- 移出同网主机面 `near` 到两面插件 `@pol/near/host`（决策 0171），`TooLarge`/`readLimited` 改从 `@pol/boot/http` 转出；行为不变。

## 0.2.29 — 2026-11-24

- `http.ts` 与 `respond.ts` 改从 `@pol/boot/http` 转出 `listen`/`CORS`/`problem`；`RecordsService` 提供 `personDir`/`openBlob`/`deliver`/`putBlob`/`cityKeys`/`solaCredentials` 供主机侧插件经 `ctx.records` 调用。行为不变。

## 0.2.28 — 2026-11-23

- `Storage.dids()` 扫描 `actors/` 目录时跳过非目录项（`withFileTypes` 检查 `isDirectory()`），避免 `actors/` 下出现杂散文件时重启或重建全城目录触发 `ENOTDIR` 崩溃。

## 0.2.27 — 2026-11-22

- 八种城的服务的说明（和 `STATE_CALL`、`KEY_CALL`、说明用到的字段形状）搬进契约包 `@pol/contract/svc/…`；各插件从那里取来提供，照旧出口 `description`，行为不变。

## 0.2.26 — 2026-11-21

- 新的一行 `art`（`@pol/host/art`）：照一句话画图，先给活动的纪念章用。`start { prompt, n?, aspect? }` 开始一轮（最多 4 张），`get { job }` 问画到哪了，每张图是主机存的 blob（`{ ref, mime, size }`，在 `/.well-known/rasl/<CID>` 取），没有记录引用的一天后删掉（`<数据目录>/art/` 每张图一个标记，记着画的时刻）。服务商是 OpenRouter 的图片接口（`POST /images`，默认模型 `google/gemini-2.5-flash-image`），在 `Illustrator` 后面；只收 PNG、JPEG、WebP（看开头的字节）。钥匙是城的 `openrouter`，没有就用 `OPENROUTER_API_KEY`；`state`、`key` 和探测照 `ai`、`stt`，探测问 `GET /key`（钥匙自己的额度，美元）。居民能调；额度按张数：一人一天 12 张，全城 80 张，一人同时一轮，全城两轮。默认关。
- `shot` 存图、过期删图的那一段搬进 `blobs.ts`，成了 `madeBlobs(存储, 标记目录)`，`shot`、`art` 共用；标记里写的时刻现在当真（没有或读不出时照旧看文件的修改时刻）。
- `Allowance.takeMany(n, …)`：一次取 n 次用量，不够就一次都不取。`watchKey` 多一项 `keyName`（城的钥匙存在哪个名下，默认是服务名）。钥匙探测失败的日志改记成 warn。

## 0.2.25 — 2026-11-21

- 要钥匙的服务（`ai`、`stt`）的 `state`、`key` 回答同一个形状（`svc-kit.ts` 的 `STATE_CALL`、`KeyReport`），原来的 `key`、`at`、`from`、`provider`、`model` 照旧，多了 `probed`（主机上次自己去问的时刻）、`balance`（服务商说的余额，十进制字符串）、`currency`（ISO 4217）、`failed { word, status, at }`（上次失败的调用或探测）；`key` 多一个词 `unreachable`（问的时候连不上服务商，不把好钥匙改成 `invalid`）。不带钥匙、前缀或指纹。
- 钥匙的探测：每一行给出 `Prober`（`ai` 问 DeepSeek 的 `GET /user/balance`，`stt` 问 Soniox 的 `GET /v1/models`），`KeyProbe` 在加载时、钥匙换了时、协调者 `state { check: true }` 时和每 `probeMs` 问一次（新配置字段，默认 1 小时，上下浮动十分之一，`0` 是只在协调者要查时问，不足一分钟的加载时报错）；一次最多 15 秒，同时只有一次，不挡居民的调用，卸下这一行计时器就撤。原来的 `probeKey` 由它代替。

## 0.2.24 — 2026-11-20

- 新的城的服务 `shot`（`src/plugins/shot.ts`）：给链接的页面拍一张图，做链接卡片的封面（V0.2 的 `shot.py`）。`shot/start { url, width?, height?, full? } → { job }`，`shot/get { job } → { done, err?, failed?, ref?, mime?, size?, width?, height?, url?, at? }`；图存成主机的 blob，按 CID 交出（`ref`），`rasl` 当场就能取；没有记录引用的图过 `keepMs`（1 天）丢掉，在 `<数据目录>/shot/` 每张图一个记号，重启照样算。同一个网址、同一尺寸 `cacheMs`（6 小时）内直接给上一张，不算用量。默认给居民，每人每分钟 5 张、每天 60 张，全城每天 600 张，全城同时 2 个浏览器、每人 1 个。
- 浏览器是机器上的 chrome-headless-shell（或 Chrome、Chromium），路径写在这一行的 `browser`；这一行打开时没写、文件不在或不能执行，加载时报错并说要设什么。每张图起一个浏览器进程：一次性的配置目录、不给主机的环境变量、沙箱开着（`sandbox: false` 才关）、禁下载、禁新窗口、对话框一律取消、固定的用户代理；超过 `timeoutMs`（30 秒）连同整个进程组一起杀掉。经 Chrome DevTools Protocol 的管道驱动，不加依赖。
- 网络只经本机的一道闸（`src/shot-gate.ts`，一个只听 127.0.0.1 的 HTTP 代理）：浏览器的代理指向它，回环地址也不绕过，浏览器自己不解析域名，关掉 QUIC 和不经代理的 WebRTC UDP。闸对每一个请求（页面、每一次跳转、每个子资源、框架、fetch、WebSocket）只放 80、443 端口，解析出的每个地址都得在公网上，连的就是查过的那个地址（防 DNS 重绑定）；拒的请求直接断开，不给页面。一张图经闸的总字节有上限（`netBytes`，64 MB）。

## 0.2.23 — 2026-11-20

- 城自己的钥匙有了一处可以从外面读写的地方：`cityKeys(数据目录, 城)`（`svc-keys/<城>.json`）和 `solaCredentials(数据目录, 城)`（`sola/<城>.json`）从包的入口导出，给升级把 V0.2 的钥匙和 Social Layer 登录带过来。别的插件改了城的某一项钥匙，发运行事件 `svc/key`（只带服务名），`ai`、`stt` 当场换上，不等重启。

## 0.2.22 — 2026-11-20

- Social Layer 收入和发送不把城替 V0.2 作者保留的活动当成城自己的（zumind 0165）。

## 0.2.21 — 2026-11-20

- `provider(说明, { 调用名: 函数 }, allows?)`：一个调用一个函数，输入、输出的类型从说明来；少一个调用、多一个说明里没有的调用、回答不合 `ret`，类型检查都不过，少一个函数时建 provider 当场报错。ai、stt、link、geo、feed、sola 六种服务的说明改用 `service()`，provider 改用它；行为不变，输入里不再需要 `as string` 这类转换。`setKey` 回答的类型写明了。

## 0.2.20 — 2026-11-20

- `SERVICES.md` 的例子改用 `views`（设备上 pol 原来的插槽服务改名）。

## 0.2.19 — 2026-11-20

- Social Layer 自动收入的说明和测试里，城从 V0.2 带过来的活动写成新的类型 `v02-ev/event`（zumind 0159）；行为不变。

## 0.2.18 — 2026-11-20

- `cities` 行的配置多一项 `handle`：城的句柄，如 `polis.exe.xyz`。不是句柄的（带协议、没有点、IP、结尾带点、空的）在加载配置时报错；大写的记成小写。新建的城，创世操作里带 `alsoKnownAs: ["zu://<句柄>"]`（zumind 0157）。
- 每次启动、读到城的钥匙以后，主机到目录取城最新的一条操作（`/<DID>/log/audit`，先核对签名和链接），和配置里的 `endpoint`（`pol` 服务的地址）、`handle`（zu:// 句柄）比：不一样就用钥匙文件里城的轮换钥匙签一条更新送去，一样就什么都不签。配置里没写的那一项不比，目录里的照留。目录连不上、超时或回 5xx 时主机照常启动，隔 0.2 秒再问，每次加倍，最长 5 分钟，每次记一条日志；目录不认识这座城、拒收更新时记一条日志，这次启动不再问。`ctx.cities.documentSettled()` 给出这次启动的结果（`same`、`updated`、`refused`、`closed`）。
- `/.well-known/zu-did` 对城的句柄回城的 DID：请求的 Host 头是哪个句柄就问哪个（部署里的 nginx 原样转 Host）。城的句柄由 `cities` 行在加载期间挂在句柄表上（`HandleTable.hold`，返回撤销函数），不写进文件，排在文件里的前面，卸下就撤。

## 0.2.17 — 2026-11-20

- 去掉城的公开日志（zumind 0158）：主机不再另存公共原件、不再给记录编号（`seq`、`got`），`pol-log` 接口和 `cities` 行配置里的 `public` 一起去掉。城也是一个用户：城签的记录在城自己的那一本里，`by` 写城就能查、能比。不给 `by` 的公共数据查询和比差别都由全城目录答。原来的 `cities/<城的 DID>/log.sqlite` 不再读，可以删掉；配置里还写着 `public` 的要删掉这一项，否则启动时报错。

## 0.2.16 — 2026-11-20

- 城的名片多一项 `listed`：协调者的 `pol/card` 带 `listed: false` 就把城从公开名录里拿掉，带 `true` 时删掉这一项（没有就是公开）；不是布尔值的整条不收。`pol-city` 回 `{ did, name, about?, listed }`，城的索引据此决定列不列（zumind 0153）。

## 0.2.15 — 2026-11-20

- Social Layer 的自动收入按签的那一刻判授权（`sola/auto`）和订阅（`sola/follow`）（zumind 0152）：签的时候签名人是协调者或策展人才算数，授权人卸任以后主机照样替城收、跟着改。`ctx.cities.terms(城)` 给出谁在什么时候担任什么职位。

## 0.2.14 — 2026-11-20

- `ctx.cities.admission()` 给出本城的入城方式（名片上的，没有就用配置的）。

## 0.2.13 — 2026-11-20

- 入城方式写在城的名片上（`admit`：`open` 申请就准入，`manual` 等协调者准入）：配置里的 `admit` 只在名片没写时由城签上去（启动时补签一次），之后协调者用 `pol/card` 改；改成直接入城时，正在等的申请一并准入。

## 0.2.12 — 2026-11-20

- 协调者可以在大使馆给本城的 AI（DeepSeek）和转写（Soniox）配自己的密钥：新调用 `ai/key`、`stt/key`（只给协调者），主机把密钥存在数据目录的 `svc-keys/<城>.json`（权限 0600），不写进任何记录、不回传；配了就用它代替主机环境变量里的，传空的就改回主机的。存好后马上用一个不花钱的请求（列出模型）试一下。`state` 多回 `from`（city：协调者配的；host：主机的），可带 `check: true` 先试再答。城签一条 `pol/keys`（键是服务名，内容只有谁改的、现在有没有本城的密钥）记进城志。

## 0.2.11 — 2026-11-19

- 城的名片可以由协调者改：在任协调者签一条 `pol/card` 写给城（名称、简介、标志，一次可只改一项），主机核对他在任后以城的名义重签 `pol/city`，并记下采用的那条的时间（`asked`），早于它写的不再采用；不在任的人签的在入库时拒收。名片多了简介和标志两项。配置里的 `name` 只给还没有名字的城起名，城有名字以后不再改它。

## 0.2.10 — 2026-11-19

- 城的日志每行记下主机收到它的时刻（`got`，毫秒）；从全城目录填、补的行不知道，记成空。`pol-log` 的回答在 `recs` 旁边多给两列：`seqs`（每条在城的日志里的编号）和 `got`（城收到的时刻，不知道就是 null）。设备在本机整理公共数据（`pub`）时要用它们：离线补送的宽限按城收到的时刻算。旧的日志打开时补上这一列，不重填。

## 0.2.9 — 2026-11-19

- 城的日志（`src/city-log.ts`，数据目录下的 `cities/<城的 DID>/log.sqlite`，zumind 0148）：写给本城、类在公共类里的记录的原件，头和正文原样，按主机收下的先后编号。和本人的文件同一步写：头第一次收下加一行，正文后到填进等它的行，删除到了也加一行，被它接着的正文在日志里一样丢掉。新建、格式或公共类的清单换了，从全城目录按（`at`，CID）重填，编号接着原来最大的往下排；上次没正常关的补上缺的、和各人的文件对齐正文；正常关过的只补关着时收下的。
- 不给 `by`、`to` 是开着日志的城、`type` 在它公共类里的查询（带不带 `all`）和比差别，从城的日志答，正文也从日志给，不开各人的文件；答出来和从各人的文件答的一样（测试逐页对过）。路径上有一条写给了别处的，判这条路径时开这个人的文件。不带 `all` 的查询照回答的顺序读，这一页满了就停。
- `cities` 行的新配置 `public`：城的公共类，每个写成 `ev` 这样，写错了加载时报错；默认 `ev`、`arc`、`plaza`、`pod`、`hack`、`live`、`notice`、`tape`、`city`、`pol`、`app`、`sola`、`v02`、`garden`。这一行运营一座城时打开它的日志，卸下时关上。
- 新接口 `pol-log`（`records` 行挂）：`GET /.well-known/pol-log?to=&after=&n=&type=`，回 `{ recs, blocks, head, classes, next? }`，按编号从小到大，给设备从第 N 条往后读；`n` 最多 1000，一次的头和正文超过约 8 MiB 就提早停。

## 0.2.8 — 2026-11-19

- 全城目录（`src/catalog.ts`，数据目录下的 `catalog.sqlite`）：每条记录头一份副本，带写给哪座城、类型、类、键、`at` 几列和索引。不给 `by` 的查询（带 `all`）、比差别、按 CID 找一条、收先前记录的正文、文件的引用者、城的治理链和邀请，都从目录答，或者由目录说只开哪几个人的文件；请求的路上不再逐个打开全城每个人的文件。目录是推出来的：新建、格式换了、上次没正常关，启动时从各人的文件重填。
- `ctx.cities` 的治理链、邀请和居民职务算一次留着，写给这座城的 `city/role`、`city/invite` 记录或它们的正文来了才重算。
- 本机测量（1 万人的城）：日历第一页、新设备读全城、按 CID 找一条都不再跟人数涨，见 zumind `整理/2026-11-19-百城十万人-按圈索引-测算.md`。

## 0.2.7 — 2026-11-19

- 浏览器直接打开一个中继房间（`/.well-known/zu-relay/<房间>`，`Sec-Fetch-Mode: navigate`，或没有 `Sec-Fetch-*` 而 `Accept` 要 `text/html`）时回 302 到 `/link?room=<房间>`，`#` 后面的公钥跟着过去：手机自带的相机扫新设备的码就能打开确认页。程序来取的照旧。

## 0.2.6 — 2026-11-19

- 在地传输的主机一面：新的一行 `near`（`src/plugins/near.ts`，核心在 `src/near.ts`），照 V0.2 的 `server/near.py`，全在内存里。`POST /.well-known/pol-near` 挂名片（带口令 `code`、geohash 格子 `cell`）或 `bye`；`GET ?me=&v=` 长轮询，最多等 `waitMs`（25 秒），名单变了或有信就马上回；`POST …/pol-near/<端点>` 给看得见的人留一句握手的话（每个端点最多 64 句，取走就删）；`POST …/pol-near/_access` 给本机的 iroh-relay 问放不放行，只答本机直接来、不带 `X-Forwarded-For` 的。
- 谁看得见谁：口令一样，并且同一个网络（公网地址一样，IPv6 看 /64；局域网、本机地址都算一个），或者给了口令、格子挨着（同一格和周围 8 格）。网络的算法和 V0.2 的 `net_of` 逐条对过（测试里是 V0.2 算出的指纹）：只有直接连进来的是本机或局域网地址时才信 `X-Forwarded-For`，只看最后一段。`ttlMs`（30 秒）没来问的端点走掉，正在等名单的算来问。
- 和 V0.2 不同：主机验名片。名片是一条 `near/card` 记录的头（DRISL，base64url）加内容：本人签名、`pub` 是本人的钥匙（主机的 DID 解析）、内容的 CID 对得上、`key` 是端点、`to` 是本城、`at` 在 10 分钟以内，不然 400；读不到签名人的钥匙（目录不通）是 503。验过的名片记 60 秒，再挂一次不再解析。名片不存成记录。
- 上限都在配置里：`ttlMs`、`waitMs`、`maxEndpoints`（5000，满了 503）、`mailPerEndpoint`（64）、`maxMailTotalBytes`（32 MiB，全部信箱加起来）、`maxPostBytes`（40 KiB）、`maxMailBytes`（16 KiB）。
- `ctx.http` 的接口多拿一样：直接连进来的地址（`peer`）。连接断了，请求的 `signal` 中止：在等的长轮询不再替走掉的人取信。

## 0.2.5 — 2026-11-19

- 查询时把候选记录一条一条放进结果，不用展开：和上面 `@pol/zu` 的是同一类问题。

## 0.2.4 — 2026-11-19

- `sola` 的自动收入：城自己签的 `sola/skip`（升级导入时替 V0.2 的审核人删掉、跳过的那几场签的）和在任的人签的一样算；带 `series` 的，这个系列以后的也不收。那边的一场回链（`external_url`）指着城保管的一条 V0.2 记录（`/events/<V0.2 编号>`，V0.2 发出去的）的，算本城发出的，不收回来。

## 0.2.3 — 2026-11-19

- `sola`：Social Layer 的自动收入（`src/plugins/sola-intake.ts`，照 V0.2 的 `solaauto.py`）。`auto: true` 时主机每 `pullMs`（默认 10 分钟）一轮：能审的人交给本城的组（在任的人签的最新一条 `sola/auto` 开着、`key` 是本城的 DID，本城还订着），读那边的公开列表，没收过、没跳过、不是本城发出的、不在删到以后的系列里、没取消、在起始日期以后的，一轮最多 `maxNew`（60）场，以城的钥匙签 `ev/event`（键 `sola-<编号>`）；那边改了、取消了、恢复了跟着改，这边改过、那边没再改的不动；每轮结果签进 `sola/host`。不用 Social Layer 的钥匙。看到的样子存在 `sola/<城>.intake.json`。授权失效时不再签。
- `cities`：`put(类型, 键, 内容)` 以城签一条写给城的非治理记录，替换这个路径上城以前签的；治理记录照旧走链。

## 0.2.2 — 2026-11-19

- feed：一集的 `<enclosure>` 写上音频的大小和类型，从这一集记录里的 `file.size`、`file.mime` 读；记录里没有就还是 0 和从地址猜的类型。

## 0.2.1 — 2026-11-19

- 城的服务，六行，各在 `src/plugins/`，经 `zu-svc` 列出和调用（ARCHITECTURE.md「城的服务」，应用的写法见 `SERVICES.md`）：
  - `ai`：DeepSeek 的对话补全（默认 `deepseek-flash`，同 V0.2），给居民；每人每天 30 次，全城每天 200 次。
  - `stt`：Soniox 的异步转写（`stt-async-v5`），录音是主机存着的 blob 或随调用带来的字节；`start` 后 `get`，回文字和带毫秒时间的片段。每人每天 40 次，全城 200 次。
  - `link`：链接的卡片（标题、描述、站名、图），只取公网地址，每次跳转都查；每人每分钟 30 次。
  - `geo`：按名字找地点（Photon），谁都能调；每人每分钟 60 次。
  - `feed`：播客的 RSS 订阅地址 `/.well-known/pol-feed/<did>~<slug>.xml`，从 `pod/show`、`pod/episode` 记录现算；`feed/url` 说地址在哪。
  - `sola`：城在 Social Layer 的账号：协调者登录，协调者和策展人发送、取消活动，居民读一个组的活动。自动同步没有做，`auto` 只能是 false。
- 服务商的钥匙从环境变量读（每行的 `keyEnv`），不进配置、记录、日志和回答。没配钥匙的服务只列给协调者，`state` 说 `missing`。
- 共用的部分在 `src/plugins/svc-kit.ts`：谁能调、按时段的用量、钥匙的状态、服务商失败时回的词。

## 0.2.0 — 2026-11-18

- 城的名字成了记录：配置里的 `name` 和城上一次签的不一样时，城签一条 `pol/city`（键 `card`，内容 `{ name }`）。起名、改名都留在城的记录里；配置不写名字时已签的名字照旧。
- `pol-city` 的 `name` 取自这条记录。
- `ctx.cities.cityName()`、`settled()`。

## 0.1.2 — 2026-11-18

- `rasl` 接口也给出主机存着的记录：按记录的 CID 给记录头，按正文的 CID 给正文（specs/sync.md「After Comparing」要设备按 CID 取缺的记录）。之前只给文件，DRISL 块一律 404。
- 城自己签的记录（入城批准、任命）也经 `zu-live` 通知，和别人交来的记录一样；之前设备等不到这一条。
- 主机这棵树不再声明 `ctx.sync` 的类型：这个服务没有成员，主机上也没有人取它，名字留给设备的同步服务。

## 0.1.1 — 2026-11-18

- `cities` 的配置多两项（zumind 0141）：`name` 是城的名字；`appoint` 列出城要任命为协调者的人。名单上的人申请入城时，城准入并任命，手动准入的城也一样；每人只任命一次，之后本人辞去或协调者投票卸任都照旧算数。
- `pol-city` 改成回 JSON：`{ did, name }`，原来只回 DID 的文本。
- 城自己签的记录排成一队，一条接一条。

## 0.1.0 — 2026-11-18

- 第一个独立版本。城的宿主：记录、正文、文件；城的运营（cities）和开放准入。

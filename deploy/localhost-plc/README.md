# localhost-plc：本机开发，但身份在公共目录

开发的默认（`npm run dev`）用内存里的 did:zu 目录（`:4101`），身份只在这台电脑上。健康和健康服务台的后端（`https://api-dev-mirobody.4seas.xyz`）在公共目录 `https://plc.zuzalu.ink` 确认签名钥匙，查不到本机目录里的身份，签名请求一律 `auth`。要在本机连后端调试，就用这一层：主机和页面都改用公共目录。

```sh
npm run pol -- --profile dev --patch deploy/localhost-plc/layer.json     # 主机 :4100，数据在 .dev-data-plc/
VITE_DIRECTORY=https://plc.zuzalu.ink npx vite apps/web --port 4102 --strictPort
```

要知道的：

- 本机的城和在这里建的身份，创世操作都提交到**公共目录**，别人查得到（城的地址写的是 `http://localhost:4102`）。用测试身份，不要用真名。
- 数据在 `.dev-data-plc/`，和默认的 `.dev-data/` 分开；两套身份不通用。
- 后端只回应它 CORS 白名单里的来源，`http://localhost:4102`、`4112` 要在里面。

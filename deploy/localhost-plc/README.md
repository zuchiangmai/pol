# localhost-plc：本机开发，身份在测试目录

开发的默认（`npm run dev`）用内存里的 did:zu 目录（`:4101`），身份只在这台电脑上，别的程序查不到。要让本机的城和身份在一个大家都查得到的目录里（连后端调试、和测试环境的几座城互相找），就用这一层：主机和页面都改用测试环境的目录 `https://devplc.zuzalu.ink`（`deploy/devplc.zuzalu.ink/`，zumind 0162）。

```sh
npm run pol -- --profile dev --patch deploy/localhost-plc/layer.json     # 主机 :4100，数据在 .dev-data-plc/
VITE_DIRECTORY=https://devplc.zuzalu.ink npx vite apps/web --port 4102 --strictPort
```

要知道的：

- 本机的城和在这里建的身份，创世操作都提交到**测试目录**，别人查得到（城的地址写的是 `http://localhost:4102`）。测试目录只增不删，用测试身份，不要用真名。
- 2026-11-20 以前这一层用的是正式目录 `https://plc.zuzalu.ink`，那天已有 7 个开发身份留在正式目录里（只增不删，删不掉）；从那以后开发不再写正式目录。
- 健康和健康服务台的开发后端（`https://api-dev-health.4seas.xyz`，除 zuchiangmai.com 以外的网站都连它）在哪个目录确认签名钥匙，由后端那边设。它还在正式目录查的时候，这里建的身份它查不到，签名请求一律 `auth`；要它改查测试目录。
- 数据在 `.dev-data-plc/`，和默认的 `.dev-data/` 分开；两套身份不通用。换目录以前在 `.dev-data-plc/` 里建的身份在测试目录里没有，要用就删掉 `.dev-data-plc/` 重新建。
- 后端只回应它 CORS 白名单里的来源，`http://localhost:4102`、`4112` 要在里面。

# 内嵌移动 H5（站点根路径 `/`）

这四个文件是手机浏览器 H5 的**内嵌兜底副本**，来源为生产服务器
`as:/opt/agenthub-relay/public/`（2026-12-30 只读 `scp` 拉取，与
`https://ah-relay.kfxh.work/` 当时线上响应逐字节一致）：

| 文件 | md5 |
| --- | --- |
| index.html | `3d7609421d09fc8320915fa9e0328c60` |
| app.js | `3464864dab43293bcec626b5e255f5a0` |
| styles.css | `96c5459fdf6f5e9d6ee854477d03a426` |
| manifest.webmanifest | `a2022c3f58ccb6afb9ffbc6f2efcebbb` |

## 运行时优先级

1. `RELAY_PUBLIC_DIR` 环境变量指向的目录（显式指定，缺失则按 Node 行为返回 500）；
2. Go 可执行文件同级 `public/` 目录（部署到 `/opt/agenthub-relay/` 时即复用现有目录）；
3. 本目录的 `go:embed` 副本（自包含二进制 / 本机冒烟兜底）。

磁盘目录按请求 `os.ReadFile` 读取，因此替换 `public/` 下文件后**无需重启**即生效，
与 Node 版 `readFileSync` 行为一致。

## 刷新内嵌副本（可选）

```sh
scp as:/opt/agenthub-relay/public/{index.html,app.js,styles.css,manifest.webmanifest} \
  server-go/internal/webassets/mobile/
```

注意：`app.js` 是 esbuild 打包产物（约 738KB），源文件在仓库 `desktop/mobile/`
（`main.mjs` 等 ES Module）。正式发版 H5 时应重新打包后再更新本目录；
若部署环境保留 `public/` 目录，实际以磁盘文件为准，内嵌副本不影响线上。

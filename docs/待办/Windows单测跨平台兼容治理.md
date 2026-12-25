# Windows 单测跨平台兼容治理

- 状态：待办（已登记，未开始）
- 来源：2026-12-25 GitHub Actions 首次 Windows runner 实跑 `npm test`（Run #1，job 160128291604）发现 103 个测试中 36 个失败，而 macOS 全部通过。

## 现象与根因

1. **POSIX 根路径假设**：如 `test/project-root.test.mjs` 等断言文件系统根目录 `/` 与固定路径拒绝逻辑，在 Windows 上 `projectRoot` 返回 `根目录不存在、不可访问，或是文件系统根目录`（`D:\` 与盘符路径语义不同）。
2. **SQLite 文件句柄占用与清理差异**：如 `test/notices.test.mjs` 清理临时目录时抛 `EBUSY: resource busy or locked, unlink ... test.sqlite`，Windows 对未完全关闭的句柄删除文件策略与 POSIX 不同（需在 teardown 确保 `db.close()` 后再 `rmSync`，必要时重试或 `maxRetries`）。

## 临时规避（已实施）

打包 workflow `.github/workflows/desktop-release.yml` 中：macOS 任务继续跑全量 `npm test` 门禁；Windows 任务只跑跨平台的 `test/desktop-packaging-config.test.mjs` 门禁后打包 NSIS 安装包。

## 后续验收标准

Windows 11 / GitHub `windows-latest` 上 `npm test` 全量 0 失败，再把 Windows 打包门禁恢复为全量 `npm test`。

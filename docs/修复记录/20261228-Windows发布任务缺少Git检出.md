# Windows 打包任务失败：Release 阶段缺少 Git 检出

日期：2026-12-28

## 症状

用户反馈 Windows 打包出错。核查 GitHub Actions Run #2（`v0.1.1`，commit `66d25a1`）后确认：

- `win` 构建任务状态为 **succeeded**，已生成并上传 `agenthub-win` 产物（约 115 MB）。
- `mac` 构建任务也成功并上传 `agenthub-mac`、`agenthub-mac-zip`。
- 整个 Run 最终失败在 `发布 GitHub Release（打 v* tag 时）` 任务。

失败日志：

```text
Run gh release create "$TAG_NAME" release-assets/* --title "AgentHub $TAG_NAME" --generate-notes \
failed to run git: fatal: not a git repository (or any of the parent directories): .git
Error: Process completed with exit code 1.
```

## 根因

`release` job 只下载了构建产物，没有执行 `actions/checkout`。`gh release create --generate-notes` 需要在 Git 仓库中读取当前 tag 与历史提交来生成 Release Notes，因此在空的 runner 工作目录中失败；后续 `gh release upload` 兜底也无法完成首次 Release 创建。

Windows 安装包本身没有打包失败，失败的是 tag 发布收尾步骤。

## 改动

- 在 `release` job 下载产物前增加 `actions/checkout@v4`，并设置 `fetch-depth: 0` 获取完整 tag/提交历史。
- 为 Release 步骤显式设置 `GH_REPO: ${{ github.repository }}`，避免仓库识别依赖工作目录推断。
- 扩充 `test/desktop-packaging-config.test.mjs`：断言 Release job 必须先检出代码、使用完整历史并显式声明 `GH_REPO`，防止后续调整 workflow 时回归。

## 验证

- `node --test test/desktop-packaging-config.test.mjs`：2/2 通过。
- YAML 解析校验通过，`release` job 仍为 `build` 之后的独立发布任务。
- `npm test` 并行执行时出现 2 个既有子进程/超时时序用例失败（Codex interrupt、live-turn interrupt）；将 `test/codex-app-server.test.mjs` 与 `test/live-turn-interrupt.test.mjs` 单独重跑，7/7 通过，确认与本次 workflow 改动无关。
- GitHub Actions Run `52262721005`（`2e71dd6`）中 Windows job 成功，产物 `agenthub-win` 为 115 MB。
- 后续 Run `52263622996`（`70d0ad5`）中 Windows job 再次成功，产物 `agenthub-win` 为 117 MB，digest `sha256:3c7657db0fd19ead319beb84c7105e718d0e60856cc4218be2b9ebc404b2c5b1`；下载后校验压缩包 digest 一致，内含 `AgentHub-Setup-0.1.2-win-x64.exe`（122,761,856 字节）。
- Run `52262721005` 的 macOS 门禁暴露 2 个固定延时型时序测试偶发失败，已由 `70d0ad5` 改为事件/文件轮询等待；本地连续 10 轮与全量 262/262 单测通过。Run `52263622996` 的 macOS job 后续受 GitHub 托管 macOS runner 容量排队影响，排队本身不是打包或测试代码失败；下次 `v*` tag 发布会使用已修复的 Release job 配置。
- `v0.1.2` tag（commit `63dc307`）触发 Run `52272359945`：Windows job 1m51s 成功，macOS job 重跑/等待 runner 后成功，Release job 于 2026-12-28 18:20（CST）成功创建公开发布页 <https://github.com/cotton1216/agenthub-desktop/releases/tag/v0.1.2>。
- 最终 Release 包含 5 个安装资产：`Compere-Setup-0.1.2-win-x64.exe`、macOS arm64/x64 DMG 与 ZIP。Windows 资产来自 Run #6 的 `agenthub-win` artifact（ZIP digest `sha256:29672e2fe0839697a18a3c68e9f3ff83c547f42610cf0f7739429a9bda0f5cb8`），解压后 EXE 为 122,768,417 字节，SHA-256 `fc7d81f25704ea5e1f39201865c67a5af90e7fd578b5e317762d57c0a6ce4ef7`；公网下载 Range 请求返回 `206` 且文件头为 Windows PE。
- 手动补发 Windows 资产时与自动 Release job 并发，最终以同一次 Run #6 artifact 校验后上传的 Windows EXE 为准；macOS 资产由 Release job 自动上传，未手工覆盖。

![Release 任务缺少 Git 检出导致失败](./assets/20261228-Windows发布任务缺少检出.png)

## 风险与回滚

- 改动仅影响打 `v*` tag 后的 Release 发布任务，不影响 Windows/macOS 安装包构建与 artifact 上传。
- 若 `fetch-depth: 0` 导致私有仓拉取变慢，可改为默认深度检出并在需要时由 `gh` 生成说明；但当前完整历史能最稳定支持 `--generate-notes`。
- 回滚本次提交即可恢复原 workflow；已上传的 Actions artifact 不受影响。

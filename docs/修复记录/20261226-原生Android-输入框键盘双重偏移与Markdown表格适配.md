# 原生 Android 输入框键盘双重偏移修复与 Markdown 表格/进度条原生适配（1.2.0）

- 日期：2026-12-26
- 版本：1.2.0（versionCode 202）
- SHA-256：`6718cbf102a488f2da5f96985f1eb87458922ee533987e2dad48326aa07c0cde`

## 症状
1. 1.1.0 详情页点击输入框无法输入 / 键盘弹出后输入框消失：用户反馈「移动端输入框无法输入了啊」。
2. 1.1.0 详情页中 Codex 回复的 Markdown 表格显示为竖线裸文本（`| 状态 | 数量 |`、`|----|----:|` 未渲染），字符画进度条渲染成一条纯白色实心长条加斜纹字符。用户反馈「md格式吗？这个没有适配吧」。

## 根因
1. 输入框无法输入：详情页 Manifest 配置了 `adjustResize`（Android 系统已经把 Activity 根布局底部推至键盘上方），1.1.0 新增安全区适配又在 `composerWrap` 上叠加了 `ime.bottom`（键盘高度）的 bottom padding，造成双重抬高，键盘弹出时输入框被推离可视区域。同时 `stateBarTv` 高度为 wrap_content，轮询切换提示文案时高度变化触发整树重排，干扰输入法连接稳定性。
2. Markdown 表格：`MarkdownParser` 未实现表格块类型与解析分支，表格行被合并进 `MdBlock.Paragraph` 当纯文本渲染。
3. 进度条白条：源消息为 Unicode 块字符画（`█` 实心块 + `░` 阴影块 + 百分比），并非 RichText 设置白底；系统字体把 `█` 画成纯浅色实心长条、`░` 画成斜纹字形。

## 改动
- `SessionDetailActivity.kt`：`composerWrap` 底部 padding 改为仅在键盘收起（`ime.bottom == 0`）时取 `bars.bottom` 避让系统导航条，键盘弹出时为 0（交由系统 `adjustResize` 处理），去掉 `ime.bottom` 叠加；`stateBarTv` 固定 `minHeight = 26dp`、单行 ellipsize、垂直居中，消除轮询布局抖动。
- `MarkdownParser.kt`：新增 `MdBlock.Table(headers, rows, aligns)` 与 `MdBlock.ProgressBar(percent)` 块；表格解析支持 `|:---|---:|` 对齐行（左/中/右）、行首末竖线可选、转义 `\|`、数据行列数补齐或截断、遇空行/非表格行自动结束；Unicode 块字符进度条行（如 `████████░░ 84%`）直接解析为百分比 `ProgressBar` 块；`MdBlock.Bullets` 增加 `ordered` 标记区分有序/无序列表。
- `MessageCardBuilder.kt`：表格渲染为圆角外框 + 横向可滑动 `HorizontalScrollView` + `TableLayout`（表头主题色浅底粗体、斑马纹行、行间细分隔线、单元格支持 `RichText.inline` 粗体/代码/链接、最大列宽 240dp 防挤压）；进度条渲染为原生圆角轨道 + 蓝色填充进度 + 百分比数字；列表改为每行独立横向容器（左 bullet/序号固定宽，右文本 weight=1），修复折行顶格，有序列表显示 1./2. 编号。
- 单元测试 `ParserUnitTest` 新增表格对齐/截断/后接正文切分与 Unicode 进度条/有序列表用例，`testDebugUnitTest assembleRelease` BUILD SUCCESSFUL。

## 验证
- 纯 JVM 单测全部通过；签名 Release APK 构建成功（versionCode 202 / 1.2.0）。
- OTA 更新清单 `native-android-version.json` 更新为 1.2.0（202），公网 `/dl/AgentHub-Native-1.2.0.apk` 200 可下载。

## 风险与回滚
- 宽表格在窄屏采用左右滑动查看，不强制压缩进一屏；若个别进度条文本无 `░` 只有 `█` 和百分比不在行末，不会误识别为进度条而按原文显示，兼容安全。
- 回滚：服务器 `native-android-version.json` 恢复指向 1.1.0（versionCode 201，文件仍在）或代码 revert 本提交。

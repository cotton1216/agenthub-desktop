# 20261227 Android 会话详情白屏（头部 spacer 撑满父容器）修复

## 症状
用户手机（小米 HyperOS，1440×3200、density≈3.375 / 540dpi）进入原生 Android 会话详情页白屏：整屏几乎纯白 `(255,255,255)`，只有屏幕中段偏下（y≈1639–1723）显示 `‹`、`Codex` 胶囊和 `工具块` 胶囊三个元素；会话标题、`已置顶`、状态条、模型/推理强度条、消息列表和底部输入框全部不见。线上对应版本 OTA `1.3.9 (215)`。

## 根因
`native-android/.../SessionDetailActivity.kt` 在 `headerView`（水平 `LinearLayout`，白底 `ah_surface=#FFFFFF`，`gravity=CENTER_VERTICAL`）的 `toolsTv` 与 `pinTv` 之间添加了占位 View：

```kotlin
headerView.addView(View(this).apply { minimumWidth = dp(6) })
```

该调用未传 `LayoutParams`，`ViewGroup.addView` 默认给 `WRAP_CONTENT × WRAP_CONTENT`（`-2 × -2`）。**AOSP `View.getDefaultSize` 对 `AT_MOST` 直接返回 `specSize`**（不是 `min(minimumWidth, specSize)`），裸 `View.onMeasure` 因此对宽度、高度都返回父布局给的整个 `AT_MOST` 尺寸。通过临时子类打印 `onMeasure` 规格与 View 树 `DetailTree` 实测确认（模拟器复现与用户截图像素级一致）：

- spacer 收到 `AT_MOST 1380 × AT_MOST 3065`，实测尺寸 **`1380×3065`**，`pos=[506,27..1886,3092]`。
- `headerView`（`lp=-1x-2`）被撑成 **`1440×3119`**（占满 `root` 全高），白底背景盖满整屏（根背景 `#F6F6F4` 像素计数为 0 的原因）。
- 横向：spacer 吃掉剩余宽度 → `titleTv`（`weight=1f`）分到 **`measuredWidth=0`** 文字完全不可见；`pinTv`（`已置顶`）被挤到 `x=1886`（超出 1440 屏宽被父容器裁掉）。只剩 `‹`（宽 121）、`Codex`（宽 151）、`工具块`（左缘 338）三个小件可见。
- 纵向：spacer 高 3065px 吃掉全部高度，`headerView` 的 `CENTER_VERTICAL` 把可见小件居中到 y≈1523–1603（含 padding 后文字带 y≈1639–1723，与用户图完全吻合）；排在 `headerView` 后面的分隔线、`stateBarTv`、模型条、`scrollFrame`（高 0）、输入栏全部落在 y≥3119 屏幕外或高度为 0（消息数据本身已加载，`messagesCol` 实测高 45906px）。
- 来源：该行由提交 `3d3b850 feat(sessions): 统一Journal blocks模型与详情工具块时间线...` 引入。

## 改动
1. `SessionDetailActivity.kt`：占位裸 `View` 替换为 `android.widget.Space(this)` 并显式传 `LinearLayout.LayoutParams(dp(6), dp(1))`（固定宽 6dp、高 1dp，绝不参与剩余宽高争抢）。
2. 小窗/自由窗口加固：新增 `updateWindowModeForSize`（`root` 布局监听 + `onMultiWindowModeChanged`），仅在真正极小窗口（宽 <260dp 紧凑头部隐藏次要胶囊、高 <200dp 极简视图把高度留给消息列表，均带 280/220dp 迟滞恢复）触发紧凑视图，正常手机全屏（宽 ≥320dp）不受影响；轮询刷新 `updateToolsBtn` / `applySessionMeta` 与紧凑开关做了可见性守卫。
3. 版本升级 `versionCode 216` / `versionName "1.3.10"`，同步 `README.md` 与门户 `portal/public/projects/agenthub.js`。

## 验证
- 模拟器按用户同尺寸同密度 `wm size 1440x3200` + `wm density 540` 正常全屏进入会话详情，`uiautomator` 实测：
  - `‹` `[27,108][148,234]`、`Codex` `[148,139][299,202]`、完整标题 `[325,134][1032,207]`、`工具块` `[1045,127][1213,215]`、`已置顶` `[1233,125][1407,216]`（均在 1440 屏宽内）；
  - 状态条 `[0,262][1440,349]`、模型条正常显示、消息流从 y≈493 正常排布、底部输入框 `发送` 可见（截图见下）。
- 恢复模拟器默认 `1080×2400 / 420dpi` 后详情页头部与底部输入栏同样正常；测试后已 `wm size reset` / `wm density reset`。
- 单元/构建与冒烟：`./gradlew testDebugUnitTest assembleRelease` 通过、`npm test` 通过、`npm run test:desktop` 通过（烟测回写旧图已还原）。
- Release 证书 SHA-256 `e807ec6b599d30db74024a4e85862a0e2b54646c946c149a44d214e566f4cb07` 与线上一致，可直接覆盖安装保留配对与本地缓存。APK SHA-256 `db87be3dc39bc40cb464429d83659286ca7188a6ffd4bdfb9f095217fd6c9ced`。

### 修复前（模拟器按 1440×3200 / 540dpi 复现，与用户截图一致）
![修复前白屏](./assets/20261227-android-detail-blank-before.png)

用户原图：https://aka.doubaocdn.com/s/4CnB2VcT5N

### 修复后（同 1440×3200 / 540dpi 全屏正常显示）
![修复后详情页](./assets/20261227-android-detail-fixed-after.png)

## 风险与回滚
- 风险低：核心改动仅替换 1 行 spacer 为固定尺寸 `Space`；紧凑窗口逻辑阈值远低于正常手机宽度（<260dp / <200dp），不触发时行为与原版完全一致。
- 回滚：App 内或手动重装 `AgentHub-Native-1.3.9.apk`（`native-android-version.json` 可通过重新发布脚本回退），代码回滚 revert 本次合并提交即可。

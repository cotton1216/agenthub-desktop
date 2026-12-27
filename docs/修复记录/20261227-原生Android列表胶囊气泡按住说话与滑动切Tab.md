# 原生 Android 列表头像胶囊、气泡宽度、按住说话与左右滑切 Tab（1.3.3 / 209）

## 状态
已修复、已合入 `main` 并发布 OTA `1.3.3`（`versionCode 209`），线上清单 `https://ah-relay.kfxh.work/dl/native-android-version.json` 与远端 APK SHA-256 校验一致。

## 症状
1. 会话列表里豆包头像外侧一圈绿底（Codex 头像外圈同样露出蓝色圆环）；「置顶」标签挤在标题右侧，标题末尾还带 ` · 手机分支` 后缀显得冗长。
2. 会话详情页长回复气泡偏窄（长文本右半屏大面积留白，段落与编号列表不整齐）。
3. 语音输入是点按开关麦克风或弹系统弹窗，缺少微信式「按住说话 → 松手发送 / 左滑取消 / 右滑转编辑」体验。
4. 首页顶部筛选 tab（全部 / Codex / 豆包 / WorkBuddy / 只看未读）只能逐个点击，不能在消息列表或标签栏左右滑动切换。

## 根因
- **头像绿圈/蓝环**：`SessionsFragment` 先画一枚 `agentAvatarColor` 实心彩色圆 `TextView`，再在上面叠官方 Logo `ImageView`。官方 Logo 外圈边缘带透明区域，底层彩色圆从缝隙和圆角外透出，形成绿圈/蓝环，与行背景色无关。
- **气泡偏窄**：`MessageCardBuilder` 的 `maxColW` 上限设为 `0.76*screenW - dp(44)`（1080px 屏上仅约 705px、约 65% 屏宽），扣掉头像与边距后可用宽度被白白压缩。
- **横滑误触与系统返回抢手势（开发中复现的真实边界问题）**：
  - 若仅在列表或胶囊上挂 `OnTouchListener` 喂给 `GestureDetector` 而不拦截横向位移，横向滑动松手点若仍落在通栏会话行 bounds 内，Android `pointInView` 判定通过会触发行 `onClick` 误进会话详情；
  - 气泡内文本块若放进 `WRAP_CONTENT` 的 `MaxWidthLinearLayout` 外层，再对 `MATCH_PARENT` 子块做第二次 `EXACTLY cap` 重测，模拟器实测出现文本宽度被测成 169px、高度缓存 2 行导致文字截断；
  - 从屏幕左下角麦克风（x≈78px）向右滑向「编辑」时，手势起点落在 Android 侧滑返回手势热区内，且悬浮层在 `ACTION_DOWN` 之后才挂载，事后设置悬浮层 `systemGestureExclusionRects` 来不及，系统直接抢占手势触发返回桌面。

## 改动
- **列表行结构（`SessionsFragment.kt` + `SessionRowMeta.kt` + 双主题 `colors.xml`）**：有官方 Logo（`agentLogoRes != 0`）只放 48dp `FIT_CENTER` `ImageView` 不垫彩色圆底（未读红角标保留）；第一行干净标题 + 时间；第二行放类型胶囊（Codex 蓝、豆包暖橙、WorkBuddy 紫、如意青，深浅色双主题）→ 暖黄「置顶」胶囊 → 浅蓝「手机分支」胶囊（`splitBranchSuffix` 用正则拆 ` · xxx分支` 后缀，拆空保护保留原标题）→ 摘要 → 消息条数。
- **左右滑切 tab（`TabSwipeLogic.kt` + `TabSwipeFrameLayout.kt` + `SessionsFragment.kt`）**：
  - 5 个 tab 固定顺序 `["", "codex", "doubao", "workbuddy", "__unread__"]`，互斥选中；「只看未读」对应 `filterType=""` 且 `unreadOnly=true` 的纯未读列表（不再与其他类型叠加）。左滑下一项、右滑上一项，首尾不循环；切换时 `hsv.smoothScrollTo` 自动把选中胶囊滚入可视区，列表带 180ms 横向淡入微动画。
  - `TabSwipeFrameLayout` 在 `onInterceptTouchEvent` 中当横向位移 `abs(dx) > touchSlop && abs(dx) > abs(dy)*1.5` 时拦截并请求父容器不拦截（子项收到 `ACTION_CANCEL` 彻底取消行点击）；`GestureDetector` 快甩 `onFling` 与慢速 `ACTION_UP` 拖动（位移 ≥56dp）统一触发，用 `switchedThisGesture` 保证一次手势最多切一个 tab。顶部 tab 栏和列表 `SwipeRefreshLayout` 外层各包一层，纵向滚动与下拉刷新不受影响。点击胶囊仍直接跳对应 tab。
- **气泡宽度（`MessageCardBuilder.kt`）**：`screenBubbleMax = (screenW - dp(76)).coerceAtLeast(dp(200))`（只扣头像与基本边距，约占屏宽 80%+）；`MaxWidthLinearLayout` 恢复单次 `AT_MOST min(specSize, maxWidthPx)` 测量；`card`、`bodyCol`、`Paragraph`、`Bullets` 内部文本容器统一 `WRAP_CONTENT`（宽度在 `AT_MOST cap` 下长文本自然撑满 cap、短文本自然包裹），列表与段落左右对齐，不做二次 `EXACTLY` 重测。
- **微信式按住说话（`VoiceHoldLogic.kt`、`VoiceHoldPanel.kt`、`SessionDetailActivity.kt`）**：
  - 按住麦克风震动反馈、收起软键盘并弹出全屏暗色蒙层（`argb(186,16,22,30)`），中央 `#95EC69` 绿气泡实时显示识别预览（不改写 `inputEt` 草稿），底部左右各一个大圆角按钮「取消」「编辑」；滑动到取消区按钮浅红底红字、提示「松手 取消」，滑动到编辑区按钮绿底深绿字、提示「松手 编辑」，默认提示「松手 发送」。提示文字加半透明黑胶囊底保证叠在底层聊天气泡上清晰可读。
  - 松手逻辑：取消区或系统 `ACTION_CANCEL` 直接 `rec.cancel()` 丢弃；SEND 在 650ms 收尾窗口内等 `onResults`（拿到后 90ms 内提前收尾）后用 `mergeVoiceText` 合并已确认与临时识别结果，直接走 `mwAgentSessionSend` 发送文字（只发语音文字，不清原输入框草稿也不带待发附件）；EDIT 把合并结果以单空格追加进 `inputEt` 原草稿末尾、光标置末尾并弹键盘聚焦编辑。空识别结果 Toast 提示不发送。不支持原生识别器或权限刚开启时回退/提示系统 `RecognizerIntent`。
  - 长句续听与容错：按住期间 `onEndOfSpeech` 300ms 自动续听；`ERROR_NO_MATCH`/`SPEECH_TIMEOUT` 等自动退避重启，识别器繁忙最多重试 3 次防连续按住时误报错退出；重试计数在 `onReadyForSpeech` 归零并设总上限防死循环。
  - 系统手势冲突修复：`SessionDetailActivity` 在 `onResume()` 即对底部左右两角（`dp(210)` 宽 × `dp(110)` 高）常驻设置 `systemGestureExclusionRects`（`onPause` 清空），使左下麦克风起手势 `ACTION_DOWN` 之前排除区就已生效，不再被系统侧滑返回抢占；`micBtn` DOWN 同步 `parent.requestDisallowInterceptTouchEvent(true)`。
  - 纯逻辑（`splitBranchSuffix`、`actionAt`、`mergeVoiceText`、`TabSwipeLogic`）独立抽成 Kotlin 对象，配 JVM 单测 `SessionRowMetaAndVoiceTest.kt`。版本升级为 `versionCode 209` / `versionName "1.3.3"`。

## 验证
- JVM 单元测试 `./gradlew testDebugUnitTest assembleRelease`：JUnit XML 合计 **17 tests / 0 failures**；根工程 `npm test` **140 pass / 0 fail**。
- 签名 Release APK `aapt dump badging`：`versionCode='209' versionName='1.3.3'`（`com.cotton1216.agenthub`），声明 `RECORD_AUDIO`，用 `agenthub-dev.keystore` 正常签名。
- **模拟器实测范围**：Android 14 隔离模拟器（`ReadmePixel` AVD，`sdk_gphone64_arm64`）连接本地临时虚构数据网关（6 条虚构会话，不入库、不含真实会话隐私，临时服务与模拟器验收后已停止）实测：
  - 列表：豆包头像无绿圈、Codex 头像无蓝环；「置顶」「手机分支」与类型胶囊均在第二行正常显示（图 1）。
  - 左右滑切 tab：列表左滑「全部→Codex→豆包」、顶部 tab 栏左滑「豆包→WorkBuddy→只看未读」、列表右滑「只看未读→WorkBuddy」全部按预期切换选中蓝胶囊与过滤列表（图 2 为顶栏左滑切到 WorkBuddy 结果）；左滑松手不再误触行点击；普通点击会话行正常进详情、返回键正常回列表。
  - 气泡宽度：长助手回复（含编号列表）与右侧我的长消息撑满头像旁可用宽度、段落列表左右对齐无截断，短回复保持紧凑（图 3）。
  - 按住说话：按住弹出蒙层与绿气泡，滑到左下「取消」时按钮浅红高亮与「松手 取消」提示正确、不再触发系统侧滑返回，松手后干净回到详情页且未发送消息、未污染输入框草稿（图 4）。
  - **未在模拟器闭环、需真机说话验收的部分**：模拟器麦克风无外部真实人声输入，「松手发送」真实语音转文字上屏与「松手编辑」真实文字进输入框的端到端文本链路在模拟器中走的是空结果 Toast 分支（文字合并、热区判定与回调逻辑有纯函数单测覆盖，CANCEL 链路已实测）。需在用户手机连真麦克风后验收一次说话内容与编辑追加是否符合预期。
- OTA 发布：`scripts/publish-android-ota.sh ... 209 1.3.3 ... as` 输出 `OTA 发布并校验成功: v1.3.3 (209) -> https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.3.apk`，脚本已下载公网 APK 核对 SHA-256 一致。

## 风险与回滚
- **筛选 tab 语义微调风险**：为与滑动 index 一一对应，「只看未读」改为与其他类型胶囊互斥（进入纯未读列表），不再支持「某类型 + 只看未读」同时叠加。若需叠加语义可后续拆成独立开关。
- **语音兼容性风险**：低端或定制系统 ROM 若无可用 `SpeechRecognizer` 服务会自动回退系统听写弹窗；公网离线/弱网下识别延迟可能导致 650ms 收尾窗口拿不到最终结果而按已积累文本发送（已做空文本兜底提示）。
- **回滚方式**：OTA 在服务器留有 `native-android-version.json.bak-latest` 与 1.3.2 APK；代码回滚可在主干对 1.3.3 相关提交做 `git revert` 并将 `versionCode` 递增到 `210` 重新构建发版（不可直接用 209 降级覆盖安装降级绕过系统版本检查）。

## 验收截图（临时虚构数据）
1. 列表去彩底头像与第二行胶囊：![列表胶囊](./assets/20261227-native-android-ux/01-list-capsules.png)
2. 顶栏左滑切到 WorkBuddy：![滑动切 Tab](./assets/20261227-native-android-ux/02-swipe-tab-workbuddy.png)
3. 长气泡撑满可用宽度、短气泡紧凑：![气泡宽度](./assets/20261227-native-android-ux/03-bubble-width.png)
4. 按住说话滑向「取消」高亮与提示胶囊：![按住说话取消](./assets/20261227-native-android-ux/04-voice-hold-cancel.png)

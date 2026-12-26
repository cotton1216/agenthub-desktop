# 待办任务索引

| 登记日期 | 待办事项 | 状态 | 进展说明 | 详情 |
|---|---|---|---|---|
| 2026-12-25 | Windows 单测跨平台兼容治理 | 待办 | 已定位失败类型（POSIX 根路径假设 36 例失败中的一部分、SQLite EBUSY 句柄清理差异）；打包 CI 门禁已临时拆分为 mac 全量、win 打包配置单测 | [详情](Windows单测跨平台兼容治理.md) |
| 2026-12-26 | Orca 视觉第二步结构级借鉴 | 待办 | 第 1 步纯 CSS 换皮已在 `feat/orca-skin` 完成并通过测试；工具过程单行折叠、输入框一体化控制条等需改 JS/DOM 的项待用户看效果图后再定 | [详情](Orca视觉第二步结构级借鉴.md) |
| 2026-12-26 | 移动端原生壳、系统离线推送与手机图片上传（M3） | 部分完成 | M0–M2 已完成；**Android Capacitor 原生壳 APK 第一版已出包**（本机构建 + GitHub Actions `android-v*` 自动发 Release + `ah-relay.kfxh.work/dl/` 公网直链，LAN 本地壳 Origin 放行）；待办剩 iOS 壳与 ATS、APNs/FCM 后台推送、拍照直发 CLI | [详情](移动端原生壳与离线推送.md) |

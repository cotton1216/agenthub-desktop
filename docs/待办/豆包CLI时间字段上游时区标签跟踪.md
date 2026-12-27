# 豆包 CLI `--list` 时间字段上游时区标签混杂跟踪

- 登记日期：2026-12-27
- 背景：1.3.25 把 `doubao --list --json` 所有 `updated_at` 当 UTC 解析后，出现本地 `cwd` 会话 +8h、部分云端会话出现未来时间。1.3.26 已在 AgentHub 侧做启发式兼容（区分 `cwd`、UTC 优先 + 未来回退本地、拒绝未来时间）与存量自愈。
- 待办事项：跟踪豆包 CLI 上游对 `updated_at` 序列化格式的修正（例如统一输出带 `Z` 的 ISO UTC，或输出原始 epoch 毫秒 `update_time`），并在 `--export` 中提供逐条消息真实时间戳。
- 完成后动作：上游字段规范后，简化 `parseDoubaoUpdatedAt` 为严格按标准 ISO 解析，并恢复导出消息的真实气泡时间显示。

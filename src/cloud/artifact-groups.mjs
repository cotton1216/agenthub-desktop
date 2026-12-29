// 云端产物库分组纯函数。
//
// 输入：GET /cloud/v1/artifacts 返回的扁平产物数组（每条至少含
//   deviceId / originId / cwd / sessionTitle / updatedAt）。
// 输出：按「项目目录 cwd」分组（无 cwd 时退化为按来源会话分组），
//   组内保留原始 items，并统计去重后的会话数与最近更新时间；组按最近更新降序。
//
// 该模块零 DOM / 零 Node 依赖：既可被 node:test 直接单测，也通过
// `var buildArtifactGroups = ${buildArtifactGroups.toString()}` 注入
// /cloud/app.js 外链模板，保证浏览器端与测试使用同一份实现。
// 因此函数必须自包含，不能引用模块内其它符号或顶层变量。

export function buildArtifactGroups(items) {
  const list = Array.isArray(items) ? items : [];
  const map = new Map();
  const order = [];

  for (const it of list) {
    const row = it && typeof it === 'object' ? it : {};
    const cwd = typeof row.cwd === 'string' ? row.cwd : '';
    const deviceId = row.deviceId == null ? '' : String(row.deviceId);
    const originId = row.originId == null ? '' : String(row.originId);
    const key = cwd ? 'cwd:' + cwd : 'sess:' + deviceId + ':' + originId;

    let group = map.get(key);
    if (!group) {
      let base = '';
      if (cwd) {
        const parts = cwd.split(/[\\/]+/).filter(Boolean);
        base = parts.length ? parts[parts.length - 1] : '';
      }
      group = {
        key,
        cwd,
        title: base || (typeof row.sessionTitle === 'string' && row.sessionTitle) || '未关联项目目录',
        items: [],
        sessionKeys: new Set(),
        maxAt: 0,
      };
      map.set(key, group);
      order.push(group);
    }

    group.items.push(row);
    group.sessionKeys.add(deviceId + ':' + originId);
    const at = Number(row.updatedAt) || 0;
    if (at > group.maxAt) group.maxAt = at;
  }

  order.sort((a, b) => b.maxAt - a.maxAt);

  return order.map(g => ({
    key: g.key,
    cwd: g.cwd,
    title: g.title,
    items: g.items,
    sessionCount: g.sessionKeys.size,
    maxAt: g.maxAt,
  }));
}

// 分页拉取产物时合并多页结果，按 设备 + 会话 + 内容哈希 + 文件名 + 序号 去重，
// 避免翻页期间有新产物写入导致跨页重复。必须自包含（会被 toString 注入浏览器）。
export function mergeArtifactRows(existing, incoming) {
  const seen = new Set();
  const out = [];
  const push = (it) => {
    const r = it && typeof it === 'object' ? it : {};
    const key = [
      r.deviceId == null ? '' : String(r.deviceId),
      r.originId == null ? '' : String(r.originId),
      r.sha256 == null ? '' : String(r.sha256),
      r.name == null ? '' : String(r.name),
      r.seq == null ? '' : String(r.seq),
    ].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(r);
  };
  (Array.isArray(existing) ? existing : []).forEach(push);
  (Array.isArray(incoming) ? incoming : []).forEach(push);
  return out;
}

const DAY_MAP = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const DAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const CODE_BY_DAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const HUB_WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const MIN = 60_000;
const DAY_MS = 86_400_000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function parseUntil(raw) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(String(raw || '').trim());
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = m;
  const t = raw.includes('T') ? Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) : Date.UTC(+y, +mo - 1, +d, 23, 59, 59);
  return Number.isFinite(t) ? t : null;
}

/** 宽松解析 RRULE（用于展示与只读列表，容忍未知键，绝不因单条脏数据让整页报错） */
export function parseRrule(input) {
  if (!input || typeof input !== 'string') return null;
  const body = input.trim().replace(/^RRULE:/i, '');
  const out = {
    freq: '', interval: 1, byMinute: null, byHour: null, bySecond: 0, byDays: null, untilMs: null, raw: body,
  };
  for (const part of body.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const val = part.slice(eq + 1).trim();
    if (!val) continue;
    if (key === 'FREQ') out.freq = val.toUpperCase();
    else if (key === 'INTERVAL') {
      const n = Number(val);
      if (Number.isInteger(n) && n >= 1) out.interval = Math.min(n, 100000);
    } else if (key === 'BYMINUTE') {
      const n = Number(val.split(',')[0]);
      if (Number.isInteger(n) && n >= 0 && n <= 59) out.byMinute = n;
    } else if (key === 'BYHOUR') {
      const n = Number(val.split(',')[0]);
      if (Number.isInteger(n) && n >= 0 && n <= 23) out.byHour = n;
    } else if (key === 'BYSECOND') {
      const n = Number(val.split(',')[0]);
      if (Number.isInteger(n) && n >= 0 && n <= 59) out.bySecond = n;
    } else if (key === 'BYDAY') {
      const days = val.split(',').map(d => DAY_MAP[d.trim().toUpperCase()]).filter(d => d !== undefined);
      if (days.length) out.byDays = [...new Set(days)].sort((a, b) => a - b);
    } else if (key === 'UNTIL') {
      out.untilMs = parseUntil(val);
    }
  }
  if (!['MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY'].includes(out.freq)) return null;
  if (out.freq === 'WEEKLY' && !out.byDays) out.byDays = [1, 2, 3, 4, 5, 6, 0];
  return out;
}

function localMidnight(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

function localAt(dayBaseMs, hour, minute, second = 0) {
  const d = new Date(dayBaseMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, second, 0).getTime();
}

/**
 * 计算严格晚于 afterMs 的下一次触发时间（本地时区解释 BYHOUR/BYMINUTE，UNTIL 为 UTC 边界）。
 * @returns {number|null}
 */
export function nextRunFromRrule(input, afterMs, { anchorMs = null } = {}) {
  const p = typeof input === 'string' ? parseRrule(input) : input;
  if (!p || !Number.isFinite(afterMs)) return null;
  const anchor = Number.isFinite(anchorMs) ? Math.min(anchorMs, afterMs) : afterMs;
  const until = p.untilMs;
  const check = t => (t > afterMs && (until == null || t <= until) ? t : null);

  if (p.freq === 'MINUTELY') {
    const step = Math.max(1, p.interval) * MIN;
    let next;
    if (Number.isFinite(anchorMs)) {
      const k = Math.floor((afterMs - anchor) / step) + 1;
      next = anchor + Math.max(1, k) * step;
    } else {
      next = afterMs + step;
    }
    return check(next);
  }

  if (p.freq === 'HOURLY') {
    const stepH = Math.max(1, p.interval);
    const anchorHour = new Date(anchor);
    anchorHour.setMinutes(0, 0, 0);
    const baseHourMs = anchorHour.getTime();
    let k = Math.max(0, Math.floor(Math.round((new Date(afterMs).setMinutes(0, 0, 0) - baseHourMs) / 3_600_000) / stepH) - 1);
    for (let i = 0; i < 20000; i++, k++) {
      const hourStart = new Date(baseHourMs);
      hourStart.setHours(hourStart.getHours() + k * stepH);
      const cand = new Date(hourStart.getFullYear(), hourStart.getMonth(), hourStart.getDate(), hourStart.getHours(), p.byMinute ?? 0, p.bySecond || 0, 0).getTime();
      if (cand > afterMs) {
        if (until != null && cand > until) return null;
        return cand;
      }
    }
    return null;
  }

  const hour = p.byHour ?? 0;
  const minute = p.byMinute ?? 0;
  const second = p.bySecond || 0;

  if (p.freq === 'DAILY') {
    const interval = Math.max(1, p.interval);
    const anchorDay = localMidnight(anchor);
    const diffDays = Math.round((localMidnight(afterMs) - anchorDay) / DAY_MS);
    const rem = ((diffDays % interval) + interval) % interval;
    const startOffset = diffDays - rem;
    const baseD = new Date(anchorDay);
    for (let k = 0; k < 5000; k++) {
      const candDate = new Date(baseD.getFullYear(), baseD.getMonth(), baseD.getDate() + startOffset + k * interval, hour, minute, second, 0);
      const cand = candDate.getTime();
      if (cand > afterMs) {
        if (until != null && cand > until) return null;
        return cand;
      }
      const approx = localAt(anchorDay + (startOffset + (k + 1) * interval) * DAY_MS, hour, minute, second);
      if (until != null && approx > until + 2 * DAY_MS) return null;
    }
    return null;
  }

  // WEEKLY
  const daysSet = new Set(p.byDays || [1, 2, 3, 4, 5, 6, 0]);
  const interval = Math.max(1, p.interval);
  const anchorWeek = localMidnight(anchor);
  const anchorDate = new Date(anchorWeek);
  const anchorMondayOffset = (anchorDate.getDay() + 6) % 7;
  const anchorMonday = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate() - anchorMondayOffset).getTime();
  const startDay = localMidnight(afterMs);
  const baseD = new Date(startDay);
  for (let i = 0; i < 3700; i++) {
    const dayDate = new Date(baseD.getFullYear(), baseD.getMonth(), baseD.getDate() + i, 12, 0, 0, 0);
    const dayMid = localMidnight(dayDate.getTime());
    const weekDiff = Math.round((dayMid - anchorMonday) / (7 * DAY_MS));
    if (weekDiff >= 0 && weekDiff % interval === 0 && daysSet.has(dayDate.getDay())) {
      const cand = new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate(), hour, minute, second, 0).getTime();
      if (cand > afterMs) {
        if (until != null && cand > until) return null;
        return cand;
      }
    }
    if (until != null && dayMid > until + DAY_MS) return null;
  }
  return null;
}

/** 严格校验并构造 Hub 自建定时任务的 RRULE */
export function buildHubRruleFromSchedule(schedule = {}) {
  const freq = String(schedule?.freq || '').toUpperCase();
  const num = (v, def) => (v === undefined || v === null || v === '' ? def : Number(v));
  if (freq === 'MINUTELY') {
    const interval = num(schedule.interval, 5);
    if (!Number.isInteger(interval) || interval < 1 || interval > 1440) throw new Error('分钟间隔需在 1~1440 分钟之间');
    return `FREQ=MINUTELY;INTERVAL=${interval}`;
  }
  if (freq === 'HOURLY') {
    const interval = num(schedule.interval, 1);
    const minute = num(schedule.minute, 0);
    if (!Number.isInteger(interval) || interval < 1 || interval > 168) throw new Error('小时间隔需在 1~168 小时之间');
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error('分钟需在 0~59 之间');
    return `FREQ=HOURLY;INTERVAL=${interval};BYMINUTE=${minute}`;
  }
  if (freq === 'DAILY') {
    const interval = num(schedule.interval, 1);
    const hour = num(schedule.hour, 9);
    const minute = num(schedule.minute, 0);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) throw new Error('天间隔需在 1~365 天之间');
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
      throw new Error('触发时间无效（小时 0~23，分钟 0~59）');
    }
    return `FREQ=DAILY;INTERVAL=${interval};BYHOUR=${hour};BYMINUTE=${minute}`;
  }
  if (freq === 'WEEKLY') {
    const hour = num(schedule.hour, 9);
    const minute = num(schedule.minute, 0);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
      throw new Error('触发时间无效（小时 0~23，分钟 0~59）');
    }
    const inputDays = Array.isArray(schedule.weekdays) ? schedule.weekdays : [];
    const days = [];
    for (const d of inputDays) {
      const code = String(d || '').trim().toUpperCase();
      if (!HUB_WEEKDAYS.includes(code)) throw new Error('星期取值无效');
      if (!days.includes(code)) days.push(code);
    }
    const ordered = HUB_WEEKDAYS.filter(d => days.includes(d));
    if (!ordered.length) throw new Error('请至少选择一个星期');
    return `FREQ=WEEKLY;BYDAY=${ordered.join(',')};BYHOUR=${hour};BYMINUTE=${minute}`;
  }
  throw new Error('周期类型仅支持 MINUTELY / HOURLY / DAILY / WEEKLY');
}

/** 从 RRULE 还原编辑器表单所需的 schedule 结构 */
export function scheduleFromRrule(rrule) {
  const p = parseRrule(rrule);
  if (!p) return { freq: 'MINUTELY', interval: 5, hour: 9, minute: 0, weekdays: ['MO'] };
  const hour = p.byHour ?? 9;
  const minute = p.byMinute ?? 0;
  if (p.freq === 'WEEKLY') {
    const order = HUB_WEEKDAYS;
    const set = new Set(p.byDays || []);
    const weekdays = order.filter(code => set.has(DAY_MAP[code]));
    return { freq: 'WEEKLY', interval: 1, hour, minute, weekdays: weekdays.length ? weekdays : ['MO'] };
  }
  if (p.freq === 'DAILY') return { freq: 'DAILY', interval: Math.min(365, p.interval), hour, minute, weekdays: ['MO'] };
  if (p.freq === 'HOURLY') return { freq: 'HOURLY', interval: Math.min(168, p.interval), hour: 9, minute, weekdays: ['MO'] };
  return { freq: 'MINUTELY', interval: Math.min(1440, p.interval), hour: 9, minute: 0, weekdays: ['MO'] };
}

export function describeRrule(input) {
  const p = parseRrule(input);
  if (!p) return String(input || '自定义周期').slice(0, 60);
  const hm = p.byHour != null || p.byMinute != null ? ` ${pad2(p.byHour ?? 0)}:${pad2(p.byMinute ?? 0)}` : '';
  let text;
  if (p.freq === 'MINUTELY') text = p.interval === 1 ? '每分钟' : `每 ${p.interval} 分钟`;
  else if (p.freq === 'HOURLY') text = p.byMinute != null ? (p.interval === 1 ? `每小时（第 ${p.byMinute} 分）` : `每 ${p.interval} 小时（第 ${p.byMinute} 分）`) : (p.interval === 1 ? '每小时' : `每 ${p.interval} 小时`);
  else if (p.freq === 'DAILY') text = (p.interval === 1 ? '每天' : `每 ${p.interval} 天`) + hm;
  else {
    const allDays = p.byDays && p.byDays.length === 7;
    if (allDays) text = '每天' + hm;
    else {
      const names = p.byDays.map(d => DAY_LABELS[d].replace(/^周/, '')).join('、');
      text = `每周${names} ${pad2(p.byHour ?? 0)}:${pad2(p.byMinute ?? 0)}`;
    }
  }
  if (p.untilMs != null) text += '（有截止日期）';
  return text.replace(/\s+$/, '');
}

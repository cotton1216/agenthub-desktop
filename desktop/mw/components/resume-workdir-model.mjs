// 恢复向导「工作目录」摘要的纯展示模型（无 DOM 依赖，便于 Node 单测）。
// 与 src/cloud/resume-manager.mjs 的 resolveResumeWorkdir 保持同一套来源语义：
// explicit（手动指定）> source-cwd（沿用会话自带目录）> auto / auto-fallback（自动隔离目录）。
// 向导默认只渲染本模型给出的结论；手动输入框收进「更改目录」折叠区，避免让用户误以为目录必填。

const SOURCE_LABEL = {
  'source-cwd': '沿用会话目录',
  auto: '将自动创建恢复目录',
  'auto-fallback': '原目录在本机不可用 · 将自动准备隔离目录',
  explicit: '已手动指定目录',
};

/**
 * @param {object} input
 * @param {object|null} input.preview cloudSyncPreviewResume 返回的只读预检结果
 * @param {string} input.sourceCwd 来源会话自带的 cwd（preview 未返回时的即时兜底）
 * @param {string} input.manualWorkdir 表单里用户手动填写/选择的目录
 * @param {boolean} input.previewLoading 自动预检是否进行中
 * @returns {{tone:'source'|'auto'|'manual'|'pending'|'error', chip:string, path:string, detail:string, manual:boolean, autoCreate:boolean}}
 */
export function workdirSummaryModel({ preview = null, sourceCwd = '', manualWorkdir = '', previewLoading = false } = {}) {
  const manual = String(manualWorkdir || '').trim();
  const source = String(sourceCwd || '').trim();
  const pv = preview && typeof preview === 'object' ? preview : null;
  const resolved = String(pv?.suggestedWorkdir || pv?.target?.resolvedWorkdir || '').trim();
  const sourceKind = String(pv?.workdirSource || '');
  const autoCreate = Boolean(pv?.workdirAutoCreate || sourceKind === 'auto' || sourceKind === 'auto-fallback');
  const err = String(pv?.workdirError || '').trim();
  const missing = /不存在|ENOENT|no such file/i.test(err);
  const outside = /主目录之外|主目录下/.test(err);
  const createFailed = /自动创建.*失败|创建工作目录失败|mkdir|EACCES|EPERM|permission denied|权限不够|Operation not permitted/i.test(err);

  const errorModel = (chip, detail, path) => ({ tone: 'error', chip, path: path || resolved || source, detail, manual: Boolean(manual), autoCreate: false });

  // 1) 用户正在手动指定：优先展示当前输入；仅当预检明确报出安全/权限硬错误时才标红。
  if (manual) {
    if (pv && err && outside) return errorModel('目录不在主目录内', err, manual);
    if (pv && err && createFailed && !missing) return errorModel('目录无法创建或访问', err, manual);
    return {
      tone: 'manual', chip: '已手动指定', path: manual, manual: true, autoCreate: false,
      detail: '将在你指定的文件夹中新建本机会话；清空输入框并点「恢复自动」即可交回自动决策。',
    };
  }

  // 2) 预检已有结论：安全/权限硬错误优先，随后按后端 source 语义给出可读结论。
  if (pv) {
    if (err && outside) return errorModel('目录不在主目录内', err);
    if (err && createFailed && !missing) return errorModel('目录无法创建或访问', err);

    if (sourceKind === 'auto-fallback') {
      return {
        tone: 'auto', chip: SOURCE_LABEL['auto-fallback'], path: resolved, autoCreate: true, manual: false,
        detail: '源会话目录来自另一台电脑或已失效，恢复时会在用户主目录下的 ~/Compere/恢复 中自动创建隔离文件夹，不会写到主目录之外。',
      };
    }
    if (sourceKind === 'auto') {
      return {
        tone: 'auto', chip: SOURCE_LABEL.auto, path: resolved, autoCreate: true, manual: false,
        detail: '该会话没有可用的本机目录，恢复时会在 ~/Compere/恢复 下按会话名自动创建独立文件夹。',
      };
    }
    if (sourceKind === 'source-cwd') {
      if (err && missing) {
        return {
          tone: 'auto', chip: '源目录在本机不存在 · 将自动创建', path: resolved || source, autoCreate: true, manual: false,
          detail: '会话自带目录在本机尚未创建，恢复时会在该位置（用户主目录内）自动创建；无需手动选择。',
        };
      }
      if (err) return errorModel('会话目录不可用', err);
      return {
        tone: 'source', chip: SOURCE_LABEL['source-cwd'], path: resolved || source, autoCreate: false, manual: false,
        detail: '直接使用会话自带的工作目录，无需选择；新会话会在该目录下运行。',
      };
    }
    if (sourceKind === 'explicit') {
      if (err && missing) {
        return {
          tone: 'manual', chip: '已手动指定（恢复时自动创建）', path: resolved || source, autoCreate: true, manual: true,
          detail: '该目录尚不存在，恢复时会在用户主目录内自动创建。',
        };
      }
      if (err) return errorModel('目录不可用', err);
      return {
        tone: 'manual', chip: SOURCE_LABEL.explicit, path: resolved || source, autoCreate: false, manual: true,
        detail: '将在你指定的文件夹中新建本机会话。',
      };
    }

    // 缺少 source 标记时的兜底。
    if (err && missing && autoCreate) {
      return {
        tone: 'auto', chip: SOURCE_LABEL.auto, path: resolved, autoCreate: true, manual: false,
        detail: '恢复时会自动创建独立的恢复文件夹，无需手动选择。',
      };
    }
    if (pv.workdirReady === false && err) return errorModel('目录暂不可用', err);
    return {
      tone: 'source', chip: '自动匹配目录', path: resolved || source, autoCreate: false, manual: false,
      detail: '已按会话信息自动匹配工作目录，无需手动选择。',
    };
  }

  // 3) 预检未返回：先用源会话自带 cwd 给即时、诚实的反馈（不武断断言目录存在）。
  if (source) {
    return {
      tone: 'pending', chip: previewLoading ? '正在校验会话目录…' : '将沿用会话目录', path: source,
      autoCreate: false, manual: false,
      detail: '这是会话本身携带的工作目录，默认直接使用；正在本机校验是否可用，通常无需手动选择。',
    };
  }
  return {
    tone: 'pending', chip: '将自动选择目录', path: '', autoCreate: true, manual: false,
    detail: '无需手动选择：优先沿用会话自带目录；跨机或目录失效时，会自动在 ~/Compere/恢复 下创建隔离文件夹。',
  };
}

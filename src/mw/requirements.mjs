import { randomUUID } from 'node:crypto';
import { Fault, required } from '../store.mjs';

export function createRequirements(ctx) {
  const { one, write, tx, space, addWbs, addWp, snapshot, deny, requirement } = ctx;

  function plan(id, text, commit) {
    const roots = [];
    if (typeof text !== 'string' || text.length > 80_000) throw new Fault(400, '方案文本无效或过大');
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Fault(400, '请输入有效的 JSON 方案');
    }
    let total = 0;
    function importNodes(nodes, parent, depth) {
      if (!Array.isArray(nodes) || (nodes.length > 0 && depth > 8)) throw new Fault(400, 'WBS 必须是数组，最多嵌套 8 层');
      for (const node of nodes) {
        if (!node || ++total > 200) throw new Fault(400, '方案包含无效节点或超过 200 项');
        const wbs = commit ? addWbs(id, parent, node.title) : required(node.title, 'WBS 名称');
        if (depth === 1) roots.push(wbs);
        if (!Array.isArray(node.wp ?? [])) throw new Fault(400, 'wp 必须是数组');
        for (const workPackage of node.wp ?? []) {
          if (++total > 200) throw new Fault(400, '方案超过 200 项');
          if (commit) {
            addWp(id, wbs, workPackage);
          } else {
            required(workPackage?.title, 'WP 标题');
            required(workPackage?.scope, '工作范围', 3000);
            required(workPackage?.criteria, '验收标准', 3000);
          }
        }
        if (node.children !== undefined) importNodes(node.children, wbs, depth + 1);
      }
    }
    if (!parsed?.wbs?.length) throw new Fault(400, '方案至少需要一个 WBS');
    importNodes(parsed.wbs, null, 1);
    return roots;
  }

  return {
    wbs(data) {
      const { id } = space(data?.id);
      addWbs(id, data.parent, data.title);
      return snapshot(id);
    },
    wp(data) {
      const { id } = space(data?.id);
      addWp(id, data.wbs, data);
      return snapshot(id);
    },
    importPlan(data) {
      const { id } = space(data?.id);
      return tx(() => {
        plan(id, data.text, true);
        return snapshot(id);
      });
    },
    publish(data) {
      const { id } = space(data?.id);
      write('INSERT INTO mw_requirement(id,space,title,body,created) VALUES (?,?,?,?,?)',
        randomUUID(), id, required(data.title, '需求标题'), required(data.body, '需求说明', 10000), Date.now());
      return snapshot(id);
    },
    delegatePlan(data) {
      return tx(() => {
        const { id } = space(data?.id);
        const row = requirement(id, data.requirement);
        if (!['published', 'delegated'].includes(row.state) || data.revision !== row.revision) throw deny();
        if (!one("SELECT id FROM mw_session WHERE id=? AND space=? AND kind IN ('dispatcher','master')", data.planner ?? null, id)) throw ctx.missing();
        write("UPDATE mw_requirement SET state='delegated',planner=?,revision=revision+1 WHERE id=?", data.planner, row.id);
        return snapshot(id);
      });
    },
    submitPlan(user, data) {
      return tx(() => {
        const row = requirement(user.space, data.requirement);
        if (!['dispatcher','master'].includes(user.kind) || user.id !== row.planner || row.state !== 'delegated' || data.revision !== row.revision) throw deny();
        plan(user.space, data.text, false);
        write("UPDATE mw_requirement SET state='review',plan=?,revision=revision+1 WHERE id=?", data.text, row.id);
        return true;
      });
    },
    reviewPlan(data) {
      return tx(() => {
        const { id } = space(data?.id);
        const row = requirement(id, data.requirement);
        if (row.state !== 'review' || row.revision !== data.revision) throw deny();
        if (data.accept === true) {
          for (const root of plan(id, row.plan, true)) write('INSERT INTO mw_requirement_wbs VALUES (?,?)', row.id, root);
        }
        write("UPDATE mw_requirement SET state=?,plan=CASE WHEN ?='delegated' THEN NULL ELSE plan END,revision=revision+1 WHERE id=?",
          data.accept === true ? 'planned' : 'delegated', data.accept === true ? 'planned' : 'delegated', row.id);
        return snapshot(id);
      });
    },
    requirement(id, ref) {
      return requirement(id, ref);
    },
  };
}
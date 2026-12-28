import { showIndex } from './index.mjs';

// 规则索引已整合进「Agents 列表」页面的「规则索引」标签，保留独立导出兼容旧调用
export function rulesPage() {
  return showIndex({ tab: 'rules' });
}

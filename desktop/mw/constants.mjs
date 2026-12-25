export const workState = {
  planned: '待派发',
  active: '已分配',
  handoff: '待接手',
  review: '待验收',
  done: '已验收',
};

export const eventNames = {
  assign: '派发',
  offer: '发起交接',
  accept: '接受交接',
  return: '退回交接',
  submit: '提交验收',
  approve: '验收通过',
  rework: '退回整改',
};
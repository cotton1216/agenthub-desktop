// 门户项目注册表：新增项目时在此数组添加一项，并创建同目录下 <slug>.js 内容文件即可自动出现在门户首页与 path 路由中。
window.PORTAL_PROJECT_MANIFEST = [
  {
    slug: 'agenthub',
    name: 'AgentHub',
    tagline: '本机多智能体协作桌面控制台与移动端工作台',
    icon: 'assets/icon.png',
    accent: '#3D6FE0',
    badges: [
      { text: 'Android v1.3.2', type: 'green' },
      { text: '桌面 v0.1.4', type: 'blue' },
      { text: 'macOS / Windows / Android / iOS', type: 'purple' },
    ],
    summary: '统一管理本机 Codex、豆包、WorkBuddy、如意等智能体：自动发现接入、实时同步会话、跨端直聊与 @ 交接，扫码即可用手机接管。支持局域网直连与公网加密中继。',
  },
];

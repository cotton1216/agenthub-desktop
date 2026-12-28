import assert from 'node:assert/strict';

/** 只按亮度判定深浅，不硬编码具体色值：皮肤层会替换 --bg / --surface / --text 令牌 */
const luma = color => {
  const text = String(color || '').trim();
  const hex = text.match(/^#([0-9a-f]{3,8})$/i);
  if (hex) {
    const raw = hex[1];
    const full = raw.length === 3 ? raw.split('').map(ch => ch + ch).join('') : raw;
    const [r, g, b] = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) || 0);
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }
  const nums = text.match(/[\d.]+/g) || [];
  const [r = 0, g = 0, b = 0] = nums.slice(0, 3).map(Number);
  return 0.299 * r + 0.587 * g + 0.114 * b;
};
const isDarkColor = color => luma(color) < 96;

export async function runThemeScenario(ctx) {
  const { run, wait, click } = ctx;

  assert.equal(await run("localStorage.getItem('mw.theme')"), null, '新环境默认未写入主题偏好');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=light]').getAttribute('aria-pressed')"), 'true');
  assert.equal(await run('document.documentElement.dataset.theme'), 'light', '默认保持浅色主题');
  assert.equal(isDarkColor(await run("getComputedStyle(document.documentElement).backgroundColor")), false, '浅色主题是亮底');

  await click('#mwThemeSwitch [data-theme-choice=dark]');
  await wait(() => run("document.documentElement.dataset.theme==='dark'"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'dark');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=dark]').getAttribute('aria-pressed')"), 'true');
  assert.equal(isDarkColor(await run("getComputedStyle(document.documentElement).backgroundColor")), true, '深色主题是暗底');
  assert.equal(isDarkColor(await run("getComputedStyle(document.documentElement).getPropertyValue('--surface')")), true, '深色主题令牌是暗面（顶栏为半透明玻璃，背景是渐变）');
  assert.equal(isDarkColor(await run("getComputedStyle(document.body).color")), false, '深色正文用亮字');

  await run('location.reload()');
  await new Promise(resolve => setTimeout(resolve, 900));
  await wait(() => run("document.documentElement.dataset.theme==='dark' && !!document.querySelector('#mwThemeSwitch')"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'dark');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=dark]').getAttribute('aria-pressed')"), 'true', '重载后深色偏好与选中态保留');

  await click('#mwThemeSwitch [data-theme-choice=light]');
  await wait(() => run("document.documentElement.dataset.theme==='light'"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'light');
  assert.equal(isDarkColor(await run("getComputedStyle(document.documentElement).backgroundColor")), false, '切回浅色仍是亮底');
  // 顶栏有颜色过渡，等一帧以上再取色，避免读到切换前的深色值
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.equal(isDarkColor(await run("getComputedStyle(document.documentElement).getPropertyValue('--surface')")), false, '浅色主题令牌是亮面');

  await click('#mwThemeSwitch [data-theme-choice=system]');
  await wait(() => run("document.documentElement.dataset.theme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'system');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=system]').getAttribute('aria-pressed')"), 'true');
  console.log('主题切换烟测通过：浅色 / 深色 / 跟随系统、刷新持久化与控件选中态');
}

import assert from 'node:assert/strict';

export async function runThemeScenario(ctx) {
  const { run, wait, click } = ctx;

  assert.equal(await run("localStorage.getItem('mw.theme')"), null, '新环境默认未写入主题偏好');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=light]').getAttribute('aria-pressed')"), 'true');
  assert.equal(await run('document.documentElement.dataset.theme'), 'light', '默认保持浅色主题');
  assert.equal(await run("getComputedStyle(document.documentElement).backgroundColor"), 'rgb(244, 246, 250)');

  await click('#mwThemeSwitch [data-theme-choice=dark]');
  await wait(() => run("document.documentElement.dataset.theme==='dark'"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'dark');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=dark]').getAttribute('aria-pressed')"), 'true');
  assert.equal(await run("getComputedStyle(document.documentElement).backgroundColor"), 'rgb(13, 18, 26)');
  assert.equal(await run("getComputedStyle(document.querySelector('.app-header')).backgroundColor"), 'rgb(21, 28, 40)');
  assert.equal(await run("getComputedStyle(document.querySelector('#openMw')).backgroundColor"), 'rgb(21, 28, 40)');
  assert.equal(await run("getComputedStyle(document.body).color"), 'rgb(231, 238, 248)');

  await run('location.reload()');
  await new Promise(resolve => setTimeout(resolve, 900));
  await wait(() => run("document.documentElement.dataset.theme==='dark' && !!document.querySelector('#mwThemeSwitch')"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'dark');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=dark]').getAttribute('aria-pressed')"), 'true', '重载后深色偏好与选中态保留');

  await click('#mwThemeSwitch [data-theme-choice=light]');
  await wait(() => run("document.documentElement.dataset.theme==='light'"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'light');
  assert.equal(await run("getComputedStyle(document.documentElement).backgroundColor"), 'rgb(244, 246, 250)');
  assert.equal(await run("getComputedStyle(document.querySelector('.app-header')).backgroundColor"), 'rgb(255, 255, 255)');

  await click('#mwThemeSwitch [data-theme-choice=system]');
  await wait(() => run("document.documentElement.dataset.theme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')"));
  assert.equal(await run("localStorage.getItem('mw.theme')"), 'system');
  assert.equal(await run("document.querySelector('#mwThemeSwitch [data-theme-choice=system]').getAttribute('aria-pressed')"), 'true');
  console.log('主题切换烟测通过：浅色 / 深色 / 跟随系统、刷新持久化与控件选中态');
}

(() => {
  const key = 'mw.theme';
  let preference = 'light';
  try { preference = localStorage.getItem(key) || 'light'; } catch {}
  if (!['light', 'dark', 'system'].includes(preference)) preference = 'light';
  const theme = preference === 'system'
    ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : preference;
  document.documentElement.dataset.theme = theme;
})();

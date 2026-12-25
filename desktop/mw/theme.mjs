export const THEME_KEY = 'mw.theme';
export const THEME_CHOICES = ['light', 'dark', 'system'];

export function normalizeTheme(value) {
  return THEME_CHOICES.includes(value) ? value : 'light';
}

export function resolveTheme(preference, systemDark) {
  const mode = normalizeTheme(preference);
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
}

export function getThemePreference() {
  try { return normalizeTheme(localStorage.getItem(THEME_KEY)); }
  catch { return 'light'; }
}

function systemPrefersDark() {
  return Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

function syncButtons(preference) {
  for (const button of document.querySelectorAll('[data-theme-choice]')) {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === preference));
  }
}

function applyTheme(preference) {
  const mode = normalizeTheme(preference);
  const theme = resolveTheme(mode, systemPrefersDark());
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  syncButtons(mode);
  return theme;
}

export function setTheme(value) {
  const mode = normalizeTheme(value);
  try { localStorage.setItem(THEME_KEY, mode); } catch {}
  return applyTheme(mode);
}

export function initTheme() {
  const applyCurrent = () => applyTheme(getThemePreference());
  for (const button of document.querySelectorAll('[data-theme-choice]')) {
    button.addEventListener('click', () => setTheme(button.dataset.themeChoice));
  }
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change', () => {
    if (getThemePreference() === 'system') applyTheme('system');
  });
  applyCurrent();
}

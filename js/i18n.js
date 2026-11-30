// תרגום הממשק: t('key', {param}) מחזיר את המחרוזת בשפה הנוכחית.
// אנגלית היא ברירת המחדל; הבחירה נשמרת בטלפון.
import { LANGS, STRINGS } from './strings.js?v=dev';

export { LANGS };
const STORE_KEY = 'vm-lang';
const DEFAULT = 'en';

function saved() {
  try { const l = localStorage.getItem(STORE_KEY); return l && LANGS[l] ? l : null; } catch { return null; }
}

let lang = saved() || DEFAULT;
const listeners = [];

export function getLang() { return lang; }

export function t(key, params = {}) {
  const s = (STRINGS[lang] && STRINGS[lang][key]) ?? STRINGS[DEFAULT][key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (params[k] ?? ''));
}

// מעבר שפה: כיוון כתיבה, טקסטים קבועים בדף, ושמירה
export function setLang(l) {
  if (!LANGS[l]) l = DEFAULT;
  lang = l;
  try { localStorage.setItem(STORE_KEY, l); } catch { /* */ }
  applyToPage();
  listeners.forEach((fn) => fn(l));
}

export function onLangChange(fn) { listeners.push(fn); }

// אלמנטים עם data-i18n מקבלים טקסט; data-i18n-html – HTML; ‑placeholder / ‑title – מאפיינים
export function applyToPage(root = document) {
  const el = document.documentElement;
  el.lang = lang;
  el.dir = LANGS[lang].dir;
  document.title = t('app.title');
  root.querySelectorAll('[data-i18n]').forEach((n) => { n.textContent = t(n.dataset.i18n); });
  root.querySelectorAll('[data-i18n-html]').forEach((n) => { n.innerHTML = t(n.dataset.i18nHtml); });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((n) => { n.placeholder = t(n.dataset.i18nPlaceholder); });
  root.querySelectorAll('[data-i18n-title]').forEach((n) => { n.title = t(n.dataset.i18nTitle); });
}

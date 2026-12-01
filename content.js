// Remembers which text fields the user has actually typed into, so the
// background worker can avoid putting a tab to sleep while it holds
// unsent text. Nothing is stored or sent anywhere; the worker only asks
// "is there unsaved text in this page?" right before sleeping a tab.
(() => {
  if (globalThis.__tabSleeperHasUnsaved) return;

  const edited = new Set();
  const TEXT_TYPES = new Set(['text', 'email', 'url', 'tel', 'number', 'password', '']);

  // Search boxes keep their query after a search, which would keep the tab
  // awake forever; losing a search query is harmless, so skip them.
  const isSearchBox = (el) =>
    el.type === 'search' ||
    ['combobox', 'searchbox'].includes(el.getAttribute?.('role')) ||
    !!el.closest?.('[role="search"], form[role="search"], search');

  const isTextField = (el) => {
    if (!(el instanceof Element)) return false;
    if (el.isContentEditable) return true;
    if (el instanceof HTMLTextAreaElement) return !isSearchBox(el);
    if (el instanceof HTMLInputElement) return TEXT_TYPES.has(el.type) && !isSearchBox(el);
    return false;
  };

  const textOf = (el) =>
    typeof el.value === 'string' ? el.value : el.isContentEditable ? el.textContent : '';

  addEventListener('input', (e) => {
    if (!e.isTrusted) return;
    const el = e.composedPath()[0];
    if (isTextField(el)) edited.add(el);
  }, true);

  addEventListener('submit', () => edited.clear(), true);
  globalThis.navigation?.addEventListener('navigatesuccess', () => edited.clear());

  globalThis.__tabSleeperHasUnsaved = () => {
    for (const el of edited) {
      if (el.isConnected && (textOf(el) || '').trim()) return true;
      edited.delete(el);
    }
    return false;
  };
})();

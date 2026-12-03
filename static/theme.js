'use strict';

(() => {
  const key = 'resume-theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  let preference = 'system';
  let picker;

  function apply(value) {
    preference = value === 'light' || value === 'dark' ? value : 'system';
    const resolved = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
    root.dataset.theme = resolved;
    themeColor.setAttribute('content', resolved === 'dark' ? '#171d20' : '#f2f3ee');
    if (picker) picker.value = preference;
  }

  try {
    apply(localStorage.getItem(key));
  } catch {
    apply('system');
  }
  system.addEventListener('change', () => {
    if (preference === 'system') apply('system');
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });
  document.addEventListener('DOMContentLoaded', () => {
    picker = document.getElementById('theme-select');
    picker.value = preference;
    picker.addEventListener('change', () => {
      apply(picker.value);
      try {
        localStorage.setItem(key, preference);
      } catch {
        // The selected appearance still applies in this tab.
      }
    });
  });
})();

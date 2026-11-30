// Test-only stand-in for the Greenhouse form's JavaScript, so tests/apply-run.test.ts runs offline.
// The recorded page (greenhouse-form.html) keeps the real DOM but has its scripts removed. This file
// reproduces the behaviour seen live on 2026-11-29:
// - react-select comboboxes open a menu with id = aria-controls ("react-select-<id>-listbox") holding
//   [role=option] items filtered by what was typed; a chosen option appears as .select__single-value or
//   .select__multi-value__label in the field's .select__value-container.
// - choosing a resume file replaces the upload buttons with .file-upload__filename.
// It also records every click, any form submit and any Enter key so tests can prove none happened.
// Configure with window.__gh = { options: { <inputId>: [labels] }, multi: [inputIds], broken: [inputIds], noHydrate }.
(() => {
  const cfg = () => window.__gh || { options: {}, multi: [], broken: [] };
  window.__clicks = [];
  window.__submitted = false;
  window.__enterPressed = false;
  const closeMenus = () => document.querySelectorAll('[data-emu-menu]').forEach((m) => m.remove());

  document.addEventListener(
    'input',
    (e) => {
      const inp = e.target;
      if (!(inp instanceof HTMLInputElement) || inp.getAttribute('role') !== 'combobox') return;
      closeMenus();
      const all = cfg().options[inp.id] || [];
      const q = inp.value.toLowerCase();
      const lbId = `react-select-${inp.id}-listbox`;
      const menu = document.createElement('div');
      menu.className = 'select__menu';
      menu.setAttribute('data-emu-menu', '1');
      const lb = document.createElement('div');
      lb.setAttribute('role', 'listbox');
      lb.id = lbId;
      all
        .filter((l) => l.toLowerCase().includes(q))
        .forEach((l, i) => {
          const o = document.createElement('div');
          o.setAttribute('role', 'option');
          o.className = 'select__option';
          o.id = `${lbId}-option-${i}`;
          o.textContent = l;
          lb.appendChild(o);
        });
      menu.appendChild(lb);
      (inp.closest('.select__container') || inp.parentElement).appendChild(menu);
      inp.setAttribute('aria-controls', lbId);
      inp.setAttribute('aria-expanded', 'true');
    },
    true,
  );

  document.addEventListener(
    'click',
    (e) => {
      const t = e.target;
      window.__clicks.push(`${t.tagName}:${(t.textContent || '').trim().slice(0, 40)}`);
      if (t.closest && t.closest('button[type=submit], input[type=submit]')) {
        window.__submitted = true;
        e.preventDefault();
        return;
      }
      const opt = t.closest && t.closest('[role=option]');
      if (!opt) return;
      const id = opt.closest('[role=listbox]').id.replace(/^react-select-/, '').replace(/-listbox$/, '');
      const inp = document.getElementById(id);
      const vc = inp.closest('.select__container').querySelector('.select__value-container');
      const label = cfg().broken.includes(id) ? 'WRONG VALUE' : opt.textContent;
      const ph = vc.querySelector('.select__placeholder');
      if (ph) ph.remove();
      if (cfg().multi.includes(id)) {
        const m = document.createElement('div');
        m.className = 'select__multi-value';
        m.innerHTML = '<div class="select__multi-value__label"></div>';
        m.firstChild.textContent = label;
        vc.insertBefore(m, vc.firstChild);
      } else {
        const old = vc.querySelector('.select__single-value');
        if (old) old.remove();
        const s = document.createElement('div');
        s.className = 'select__single-value';
        s.textContent = label;
        vc.insertBefore(s, vc.firstChild);
      }
      inp.value = '';
      inp.setAttribute('aria-expanded', 'false');
      closeMenus();
    },
    true,
  );

  document.addEventListener(
    'change',
    (e) => {
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type === 'file' && t.files && t.files.length) {
        const wrap = t.closest('.file-upload__wrapper');
        const p = document.createElement('p');
        p.className = 'body body__secondary';
        p.textContent = t.files[0].name;
        const box = document.createElement('div');
        box.className = 'file-upload__filename';
        box.appendChild(p);
        wrap.replaceChildren(box);
      }
    },
    true,
  );

  // The real page is usable once React has attached to the form; mark it the same way (unless a test says not to).
  document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('application-form');
    if (form && !cfg().noHydrate) form.__reactProps$emu = {};
  });

  document.addEventListener('submit', (e) => {
    window.__submitted = true;
    e.preventDefault();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') window.__enterPressed = true;
    if (e.key === 'Escape') closeMenus();
  }, true);
})();

// dropdown.js — a button that opens a small menu. Two kinds of item:
//   * an ACTION   { label, hint?, run }        — click it and the menu closes
//   * a TOGGLE    { label, toggle: {get, set} } — shows a ✓ when on; clicking flips
//                                                 it and the menu stays open, so
//                                                 several can be switched in one visit
// The wrapper gets class "has-value" whenever any toggle is on.
//
//   const { element, trigger, refresh } = createDropdown({ label, title, items, onTrigger });
//
// `onTrigger` runs every time the trigger button is clicked (before the menu
// opens or closes). The Line tool uses it so that ONE button both selects the
// tool and opens its style menu. `trigger` is the button itself, so the caller
// can mark it active.

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

export function createDropdown({ label, title, items, onTrigger }) {
  const root = el('div', 'dropdown');
  const trigger = el('button', null, `${label} ▾`);
  trigger.type = 'button';
  if (title) trigger.title = title;
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');

  const menu = el('div', 'dropdown-menu');
  menu.hidden = true;
  menu.setAttribute('role', 'menu');

  const rows = items.map((item) => {
    const b = el('button', 'dropdown-item');
    b.type = 'button';
    b.setAttribute('role', item.toggle ? 'menuitemcheckbox' : 'menuitem');
    if (item.toggle) b.appendChild(el('span', 'check'));
    b.appendChild(el('span', 'label', item.label));
    if (item.hint) b.appendChild(el('span', 'hint', item.hint));
    b.addEventListener('click', () => {
      if (item.toggle) {
        item.toggle.set(!item.toggle.get());
        refresh();
      } else {
        close();
        item.run?.();
      }
    });
    menu.appendChild(b);
    return { item, b };
  });

  root.append(trigger, menu);

  /** Re-read every toggle's state (checkmarks, and the highlight on the trigger). */
  function refresh() {
    let anyOn = false;
    for (const { item, b } of rows) {
      if (!item.toggle) continue;
      const on = item.toggle.get();
      b.setAttribute('aria-checked', String(on));
      b.querySelector('.check').textContent = on ? '✓' : '';
      anyOn = anyOn || on;
    }
    root.classList.toggle('has-value', anyOn);
  }

  // While open: a press anywhere outside closes the menu and is swallowed (so
  // clicking the canvas to dismiss a menu doesn't also drop a node there), and
  // Escape closes it without also clearing the selection underneath.
  function onOutside(e) {
    if (root.contains(e.target)) return;
    close();
    e.stopPropagation();
  }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }

  function open() {
    refresh();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }
  function close() {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  }

  trigger.addEventListener('click', () => {
    onTrigger?.();
    if (menu.hidden) open();
    else close();
  });
  refresh();

  return { element: root, trigger, refresh };
}

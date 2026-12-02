// dialog.js — small in-page popups.
// (The browser's built-in prompt() is blocked in this viewer, and would be hard
// to style anyway, so we draw our own.)
//
//   const values = await askNumbers({ title, fields: [{ label, min, max, value }] });
//   // -> [numbers] after "Create"/Enter, or null if cancelled (Cancel, Escape, click outside)
//
//   await showText({ title, message, text });
//   // shows text (selected, ready to copy by hand) until Close/Escape/click outside

let openCount = 0;
/** True while a dialog is showing, so keyboard shortcuts can stand down. */
export const isDialogOpen = () => openCount > 0;

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

export function askNumbers({ title, fields, confirmLabel = 'Create' }) {
  return new Promise((resolve) => {
    openCount++;

    const backdrop = el('div', 'modal-backdrop');
    const form = el('form', 'modal');
    form.noValidate = true; // we validate ourselves, so the message looks the same everywhere
    form.appendChild(el('h3', null, title));

    const inputs = fields.map((f) => {
      const row = el('label', 'row');
      row.appendChild(el('span', null, f.label));
      const input = document.createElement('input');
      input.type = 'number';
      input.min = f.min;
      input.max = f.max;
      input.step = 1;
      input.value = f.value;
      row.appendChild(input);
      form.appendChild(row);
      return input;
    });

    const error = el('p', 'error');
    error.hidden = true;
    form.appendChild(error);

    const buttons = el('div', 'buttons');
    const cancel = el('button', null, 'Cancel');
    cancel.type = 'button';
    const ok = el('button', null, confirmLabel);
    ok.type = 'submit';
    buttons.append(cancel, ok);
    form.appendChild(buttons);
    backdrop.appendChild(form);

    function close(result) {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      openCount--;
      resolve(result);
    }

    // Capture phase + stopPropagation so Escape doesn't also reach the editor's
    // own key handler underneath.
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(null);
      }
    }
    document.addEventListener('keydown', onKey, true);

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const values = [];
      for (let k = 0; k < fields.length; k++) {
        const f = fields[k];
        const raw = inputs[k].value.trim();
        const v = Number(raw);
        if (raw === '' || !Number.isInteger(v) || v < f.min || v > f.max) {
          error.textContent = `${f.label}: enter a whole number from ${f.min} to ${f.max}.`;
          error.hidden = false;
          inputs[k].focus();
          inputs[k].select();
          return; // stay open so the user can fix it
        }
        values.push(v);
      }
      close(values);
    });

    cancel.addEventListener('click', () => close(null));
    backdrop.addEventListener('pointerdown', (e) => {
      if (e.target === backdrop) close(null); // click outside the box cancels
    });

    document.body.appendChild(backdrop);
    inputs[0].focus();
    inputs[0].select();
  });
}

/** Show some text, selected, for copying by hand. Resolves when it is closed. */
export function showText({ title, message, text }) {
  return new Promise((resolve) => {
    openCount++;
    const backdrop = el('div', 'modal-backdrop');
    const box = el('div', 'modal wide');
    box.appendChild(el('h3', null, title));
    if (message) box.appendChild(el('p', 'note', message));
    const area = document.createElement('textarea');
    area.value = text;
    area.readOnly = true;
    area.spellcheck = false;
    box.appendChild(area);
    const buttons = el('div', 'buttons');
    const close = el('button', null, 'Close');
    close.type = 'button';
    buttons.appendChild(close);
    box.appendChild(buttons);
    backdrop.appendChild(box);

    function done() {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      openCount--;
      resolve();
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        done();
      }
    }
    close.addEventListener('click', done);
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) done();
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(backdrop);
    area.focus();
    area.select();
  });
}

// clipboard.js — put text on the clipboard.
//
//   await copyText(text)  ->  true if it worked, false if the browser refused
//
// The modern way (navigator.clipboard) can be refused inside an embedded page, so if
// it fails we fall back to the old way: select the text in a hidden box and run the
// browser's "copy" command. Both only work in response to a click or key press.

export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // refused: try the old way below
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';
  const before = document.activeElement;
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  before?.focus?.();
  return ok;
}

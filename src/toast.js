// toast.js — a brief message that appears at the bottom of the canvas and fades away.
//
//   showToast('TikZ copied')
//   showToast('A longer message', 7000)   // stays this many milliseconds

const SHOW_MS = 2200;
let element = null;
let timer = null;

export function showToast(message, ms = SHOW_MS) {
  if (!element) {
    element = document.createElement('div');
    element.className = 'toast';
    element.setAttribute('role', 'status'); // read out by screen readers
    document.getElementById('stage').appendChild(element);
  }
  element.textContent = message;
  element.classList.add('visible');
  clearTimeout(timer);
  timer = setTimeout(() => element.classList.remove('visible'), ms);
}

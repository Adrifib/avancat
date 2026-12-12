const KEYBOARD_MIN = 120;

function editing() {
  const node = document.activeElement;
  return node instanceof HTMLTextAreaElement || (node instanceof HTMLInputElement && !["checkbox", "radio", "button", "file"].includes(node.type));
}

/**
 * Publica a CSS la part de la pantalla que el teclat deixa visible. Alguns telèfons encongeixen la pàgina
 * quan s'obre el teclat i d'altres (iOS, Chrome recent) només el visualViewport, que els elements fixos ignoren.
 */
export function trackViewport() {
  const view = window.visualViewport;
  if (!view) return;
  const root = document.documentElement;
  let width = window.innerWidth;
  let tallest = window.innerHeight;
  let last = "";

  const update = () => {
    if (view.scale > 1.01) return; // amb zoom, el retall no és el teclat
    if (window.innerWidth !== width) { width = window.innerWidth; tallest = 0; } // s'ha girat el telèfon
    tallest = Math.max(tallest, window.innerHeight);
    const top = Math.max(0, Math.round(view.offsetTop));
    const bottom = Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop));
    const keyboard = editing() && tallest - view.height > KEYBOARD_MIN;
    const next = `${keyboard}:${top}:${bottom}`;
    if (next === last) return;
    last = next;
    root.style.setProperty("--view-top", keyboard ? `${top}px` : "0px");
    root.style.setProperty("--view-bottom", keyboard ? `${bottom}px` : "0px");
    root.classList.toggle("keyboard-open", keyboard);
    if (keyboard) requestAnimationFrame(() => document.activeElement?.closest(".sheet, dialog") && document.activeElement.scrollIntoView({ block: "center" }));
  };
  view.addEventListener("resize", update);
  view.addEventListener("scroll", update);
  window.addEventListener("resize", update);
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", () => window.setTimeout(update, 50));
}

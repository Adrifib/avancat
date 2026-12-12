import { useEffect, useRef } from "react";

/**
 * Botó «enrere» del telèfon. Cada cosa que es pot desfer (un full, un canal, una pestanya que no és la
 * principal) és una capa, i cada capa té una entrada a l'historial: enrere tanca la de dalt en lloc de
 * sortir de l'app. Si la capa es tanca des de la pantalla, l'entrada es retira de l'historial.
 */
type Layer = { back: () => void };

const layers: Layer[] = [];
const readDepth = () => Number((history.state as { demaDepth?: number } | null)?.demaDepth) || 0;
let depth = readDepth();
let travelling = false; // history.go() és asíncron: fins al seu popstate no es toca l'historial
let scheduled = false;

function sync() {
  scheduled = false;
  if (travelling) return;
  while (depth < layers.length) {
    depth += 1;
    history.pushState({ demaDepth: depth }, "");
  }
  if (depth > layers.length) {
    travelling = true;
    history.go(layers.length - depth);
  }
}

/** Després que React hagi muntat i desmuntat: canviar una capa per una altra no toca l'historial. */
function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(sync);
}

// Tancar un full no ha de moure la pàgina que hi ha a sota.
history.scrollRestoration = "manual";
window.addEventListener("popstate", () => {
  depth = readDepth();
  if (travelling) {
    travelling = false;
    schedule();
    return;
  }
  for (const layer of layers.slice(depth).reverse()) layer.back();
  // Si alguna capa no s'ha tancat, recupera la seva entrada.
  window.setTimeout(schedule, 100);
});

export function useBack(onBack: () => void, active = true) {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!active) return;
    const layer: Layer = { back: () => latest.current() };
    layers.push(layer);
    schedule();
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      schedule();
    };
  }, [active]);
}

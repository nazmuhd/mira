/* Tracks mutually exclusive side panels / popovers. Each panel registers a
   closer; activating one panel closes every other registered panel. */

const closers = new Map();
let active = null;

export function registerPanel(id, close) {
  if (typeof close === 'function') closers.set(id, close);
}

export function activatePanel(id) {
  for (const [otherId, close] of closers) {
    if (otherId === id) continue;
    try {
      close();
    } catch {
      /* a panel that is already gone should not block the new one */
    }
  }
  active = id;
}

export function deactivatePanel(id) {
  if (active === id) active = null;
}

export function activePanel() {
  return active;
}

/**
 * Shared IntersectionObserver for lazy-loading thumbnails.
 * Using one observer instead of one per card avoids creating and tearing down
 * hundreds of observers while scrolling large galleries or model lists.
 */

const callbacks = new WeakMap<Element, () => void>();
let sharedObserver: IntersectionObserver | null = null;

function getObserver(): IntersectionObserver | null {
  if (sharedObserver) return sharedObserver;
  if (typeof IntersectionObserver === "undefined") return null;
  sharedObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const el = entry.target;
      const cb = callbacks.get(el);
      callbacks.delete(el);
      sharedObserver?.unobserve(el);
      cb?.();
    }
  });
  return sharedObserver;
}

/** Runs `onVisible` once when `el` intersects the viewport. Returns a cleanup function. */
export function observeOnceVisible(el: Element, onVisible: () => void): () => void {
  const observer = getObserver();
  if (!observer) {
    onVisible();
    return () => {};
  }
  callbacks.set(el, onVisible);
  observer.observe(el);
  return () => {
    callbacks.delete(el);
    observer.unobserve(el);
  };
}

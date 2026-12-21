import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The largest zoom, as a multiple of the size that fits the view */
const MAX_SCALE = 8;

interface View {
  scale: number;
  x: number;
  y: number;
}

const FIT: View = { scale: 1, x: 0, y: 0 };

/**
 * An image that fits the view and zooms in with the mouse wheel, toward the pointer. It does not get smaller than
 * the fitted size. While zoomed in, dragging moves it; a double click or the zoom label goes back to the fit.
 */
export function ZoomImage({
  src,
  alt,
  onContextMenu,
}: {
  src: string;
  alt: string;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<View>(FIT);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);

  // A new image starts fitted
  useLayoutEffect(() => {
    drag.current = null;
    setView(FIT);
  }, [src]);

  /** Keeps the image covering the view where it is larger than the view, and centered where it is not */
  const clamp = useCallback((v: View): View => {
    const box = boxRef.current;
    const img = imgRef.current;
    if (!box || !img || !img.naturalWidth || !img.naturalHeight || v.scale <= 1) return FIT;
    const ratio = Math.min(box.clientWidth / img.naturalWidth, box.clientHeight / img.naturalHeight);
    const maxX = Math.max(0, (img.naturalWidth * ratio * v.scale - box.clientWidth) / 2);
    const maxY = Math.max(0, (img.naturalHeight * ratio * v.scale - box.clientHeight) / 2);
    return { scale: v.scale, x: Math.max(-maxX, Math.min(maxX, v.x)), y: Math.max(-maxY, Math.min(maxY, v.y)) };
  }, []);

  // The wheel listener is not passive, so the page does not scroll while zooming
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = box.getBoundingClientRect();
      // The pointer, from the center of the view
      const px = e.clientX - rect.left - rect.width / 2;
      const py = e.clientY - rect.top - rect.height / 2;
      setView((v) => {
        const scale = Math.max(1, Math.min(MAX_SCALE, v.scale * Math.exp(-e.deltaY * 0.0015)));
        const k = scale / v.scale;
        return clamp({ scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
      });
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    const observer = new ResizeObserver(() => setView((v) => clamp(v)));
    observer.observe(box);
    return () => {
      box.removeEventListener("wheel", onWheel);
      observer.disconnect();
    };
  }, [clamp]);

  const zoomed = view.scale > 1;
  return (
    <div
      ref={boxRef}
      className={`zoom-view ${zoomed ? "zoomed" : ""}`}
      onPointerDown={(e) => {
        if (!zoomed || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, view };
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start) return;
        setView(clamp({ ...start.view, x: start.view.x + e.clientX - start.x, y: start.view.y + e.clientY - start.y }));
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onLostPointerCapture={() => (drag.current = null)}
      onDoubleClick={() => setView(FIT)}
    >
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        draggable={false}
        style={zoomed ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } : undefined}
        onContextMenu={onContextMenu}
      />
      {zoomed && (
        <button
          type="button"
          className="zoom-label"
          title="Fit to the view (double click)"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setView(FIT)}
        >
          {Math.round(view.scale * 100)}%
        </button>
      )}
    </div>
  );
}

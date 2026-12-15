import { useEffect, useState } from "react";
import type { GalleryItem } from "../lib/gallery";
import { ZoomImage } from "./ZoomImage";

/** At most this share of the window's width and height */
const MAX_SHARE = 0.9;

/**
 * A saved image in a popup over the app: fitted to at most 90% of the window (not enlarged), zoom with the wheel
 * and drag while zoomed. Closes on a click outside, Escape, or when the window loses focus.
 */
export function ImageViewer({ item, onClose }: { item: GalleryItem; onClose: () => void }) {
  const [win, setWin] = useState({ width: window.innerWidth, height: window.innerHeight });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onResize = () => setWin({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onResize);
    };
  }, [onClose]);

  const maxW = win.width * MAX_SHARE;
  const maxH = win.height * MAX_SHARE;
  const known = item.width > 0 && item.height > 0;
  const fit = known ? Math.min(1, maxW / item.width, maxH / item.height) : 1;
  const size = known ? { width: item.width * fit, height: item.height * fit } : { width: maxW, height: maxH };

  return (
    <div
      className="viewer-backdrop"
      // Pointer down outside the image (not the end of a drag that started on it)
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="viewer"
        role="dialog"
        aria-label={item.path ?? "Image"}
        style={size}
        onMouseDown={(e) => e.preventDefault()}
      >
        <ZoomImage src={item.url} alt={item.path ?? ""} />
      </div>
    </div>
  );
}

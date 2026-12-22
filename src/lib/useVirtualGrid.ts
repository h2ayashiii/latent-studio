import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface VirtualGridMetrics {
  startIndex: number;
  endIndex: number;
  offsetTop: number;
  totalHeight: number;
  columns: number;
  cardWidth: number;
  cardHeight: number;
  rowStride: number;
  gap: number;
}

export interface VirtualGridInput {
  containerWidth: number;
  viewportHeight: number;
  scrollTop: number;
  count: number;
  minCardWidth: number;
  gap: number;
  cardHeightForWidth: (cardWidth: number) => number;
  overscanRows: number;
}

/** Pure windowing calculation for a responsive fixed-row-height CSS grid. */
export function computeVirtualWindow({
  containerWidth,
  viewportHeight,
  scrollTop,
  count,
  minCardWidth,
  gap,
  cardHeightForWidth,
  overscanRows,
}: VirtualGridInput): VirtualGridMetrics {
  const width = Math.max(containerWidth, minCardWidth);
  const columns = Math.max(1, Math.floor((width + gap) / (minCardWidth + gap)));
  const cardWidth = (width - gap * (columns - 1)) / columns;
  const cardHeight = Math.max(1, Math.ceil(cardHeightForWidth(cardWidth)));
  const rowStride = cardHeight + gap;
  const totalRows = Math.ceil(count / columns);
  const totalHeight = totalRows > 0 ? totalRows * rowStride - gap : 0;

  if (count === 0) {
    return { startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0, columns, cardWidth, cardHeight, rowStride, gap };
  }

  const effectiveViewport = viewportHeight > 0 ? viewportHeight : 900;
  const clampedScroll = Math.max(0, scrollTop);
  const startRow = Math.max(0, Math.floor(clampedScroll / rowStride) - overscanRows);
  const endRow = Math.min(totalRows, Math.ceil((clampedScroll + effectiveViewport) / rowStride) + overscanRows);
  const startIndex = Math.min(count, startRow * columns);
  const endIndex = Math.min(count, endRow * columns);
  const offsetTop = startRow * rowStride;

  return { startIndex, endIndex, offsetTop, totalHeight, columns, cardWidth, cardHeight, rowStride, gap };
}

function sameMetrics(a: VirtualGridMetrics, b: VirtualGridMetrics): boolean {
  return (
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.offsetTop === b.offsetTop &&
    a.totalHeight === b.totalHeight &&
    a.columns === b.columns &&
    a.cardWidth === b.cardWidth &&
    a.cardHeight === b.cardHeight &&
    a.rowStride === b.rowStride &&
    a.gap === b.gap
  );
}

export function useVirtualGrid({
  scrollRef,
  gridRef,
  count,
  minCardWidth = 170,
  gap = 10,
  cardHeightForWidth,
  overscanRows = 3,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  gridRef: RefObject<HTMLElement | null>;
  count: number;
  minCardWidth?: number;
  gap?: number;
  cardHeightForWidth: (cardWidth: number) => number;
  overscanRows?: number;
}): VirtualGridMetrics {
  const paramsRef = useRef({ count, minCardWidth, gap, cardHeightForWidth, overscanRows });
  paramsRef.current = { count, minCardWidth, gap, cardHeightForWidth, overscanRows };

  const [metrics, setMetrics] = useState<VirtualGridMetrics>(() =>
    computeVirtualWindow({
      containerWidth: 0,
      viewportHeight: 0,
      scrollTop: 0,
      count,
      minCardWidth,
      gap,
      cardHeightForWidth,
      overscanRows,
    }),
  );

  const measureRef = useRef<() => void>(() => {});
  measureRef.current = () => {
    const scrollEl = scrollRef.current;
    const gridEl = gridRef.current;
    const p = paramsRef.current;
    if (!scrollEl || !gridEl) {
      const next = computeVirtualWindow({
        containerWidth: 0,
        viewportHeight: 0,
        scrollTop: 0,
        ...p,
      });
      setMetrics((prev) => (sameMetrics(prev, next) ? prev : next));
      return;
    }
    const width = gridEl.clientWidth;
    const viewportHeight = scrollEl.clientHeight;
    const gridOffset = Math.max(
      0,
      gridEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop,
    );
    const scrollTop = Math.max(0, scrollEl.scrollTop - gridOffset);
    const next = computeVirtualWindow({
      containerWidth: width,
      viewportHeight,
      scrollTop,
      ...p,
    });
    setMetrics((prev) => (sameMetrics(prev, next) ? prev : next));
  };

  const hasItems = count > 0;
  useEffect(() => {
    const scrollEl = scrollRef.current;
    const gridEl = gridRef.current;
    if (!scrollEl || !gridEl) return;

    measureRef.current();

    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measureRef.current();
      });
    };

    const ro = new ResizeObserver(() => measureRef.current());
    ro.observe(scrollEl);
    ro.observe(gridEl);
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      scrollEl.removeEventListener("scroll", onScroll);
    };
  }, [scrollRef, gridRef, hasItems]);

  useLayoutEffect(() => {
    measureRef.current();
  }, [count, minCardWidth, gap, cardHeightForWidth, overscanRows]);

  return metrics;
}

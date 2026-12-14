import { describe, expect, it } from "vitest";
import { computeVirtualWindow } from "../useVirtualGrid";

describe("computeVirtualWindow", () => {
  it("computes responsive columns and visible slice with overscan", () => {
    const win = computeVirtualWindow({
      containerWidth: 900,
      viewportHeight: 600,
      scrollTop: 0,
      count: 1000,
      minCardWidth: 170,
      gap: 10,
      cardHeightForWidth: (w) => w + 28,
      overscanRows: 2,
    });
    // floor((900 + 10) / (170 + 10)) = 5 columns
    expect(win.columns).toBe(5);
    expect(win.startIndex).toBe(0);
    expect(win.offsetTop).toBe(0);
    expect(win.endIndex).toBeGreaterThan(0);
    expect(win.endIndex).toBeLessThan(100);
    expect(win.totalHeight).toBeGreaterThan(20_000);
  });

  it("shifts startIndex and offsetTop when scrolled down", () => {
    const win = computeVirtualWindow({
      containerWidth: 720,
      viewportHeight: 500,
      scrollTop: 2000,
      count: 400,
      minCardWidth: 170,
      gap: 10,
      cardHeightForWidth: (w) => w + 28,
      overscanRows: 1,
    });
    expect(win.columns).toBe(4);
    expect(win.startIndex).toBeGreaterThan(0);
    expect(win.offsetTop).toBeGreaterThan(0);
    expect(win.endIndex).toBeLessThanOrEqual(400);
  });

  it("handles empty lists cleanly", () => {
    const win = computeVirtualWindow({
      containerWidth: 800,
      viewportHeight: 600,
      scrollTop: 0,
      count: 0,
      minCardWidth: 170,
      gap: 10,
      cardHeightForWidth: (w) => w + 28,
      overscanRows: 2,
    });
    expect(win.startIndex).toBe(0);
    expect(win.endIndex).toBe(0);
    expect(win.totalHeight).toBe(0);
  });
});

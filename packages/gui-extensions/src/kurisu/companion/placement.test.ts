import { describe, expect, test } from "bun:test"
import { beside, centre, keepInside, place, taskbarEdge, type DisplayArea } from "./placement"

const size = { width: 160, height: 160 }

// A 1920x1080 display at 100 %, with a 48 DIP taskbar on the given edge.
const display = (edge: "bottom" | "top" | "left" | "right" | "none", origin = { x: 0, y: 0 }): DisplayArea => {
  const bounds = { ...origin, width: 1920, height: 1080 }

  const workArea = {
    bottom: { ...origin, width: 1920, height: 1032 },
    top: { x: origin.x, y: origin.y + 48, width: 1920, height: 1032 },
    left: { x: origin.x + 48, y: origin.y, width: 1872, height: 1080 },
    right: { ...origin, width: 1872, height: 1080 },
    none: bounds,
  }[edge]

  return { bounds, workArea }
}

describe("taskbarEdge", () => {
  test("finds each edge from the work area", () => {
    expect(taskbarEdge(display("bottom"))).toEqual({ edge: "bottom", autoHide: false })
    expect(taskbarEdge(display("top"))).toEqual({ edge: "top", autoHide: false })
    expect(taskbarEdge(display("left"))).toEqual({ edge: "left", autoHide: false })
    expect(taskbarEdge(display("right"))).toEqual({ edge: "right", autoHide: false })
  })

  test("an auto-hiding taskbar takes no space and falls back to the bottom", () => {
    expect(taskbarEdge(display("none"))).toEqual({ edge: "bottom", autoHide: true })
  })
})

describe("place", () => {
  test("sits just above a bottom taskbar, near the notification area", () => {
    expect(place(display("bottom"), size).bounds).toEqual({ x: 1920 - 160 - 12, y: 1032 - 160, ...size })
  })

  test("sits just below a top taskbar", () => {
    expect(place(display("top"), size).bounds).toEqual({ x: 1920 - 160 - 12, y: 48, ...size })
  })

  test("sits beside a left or right taskbar, at the bottom", () => {
    expect(place(display("left"), size).bounds).toEqual({ x: 48, y: 1080 - 160 - 12, ...size })
    expect(place(display("right"), size).bounds).toEqual({ x: 1872 - 160, y: 1080 - 160 - 12, ...size })
  })

  test("keeps clear of an auto-hidden taskbar", () => {
    const placement = place(display("none"), size)

    expect(placement.autoHide).toBe(true)
    expect(placement.bounds).toEqual({ x: 1920 - 160 - 12, y: 1080 - 160 - 48, ...size })
  })

  test("works on a secondary display with a negative origin", () => {
    expect(place(display("bottom", { x: -1920, y: -200 }), size).bounds).toEqual({
      x: -160 - 12,
      y: -200 + 1032 - 160,
      ...size,
    })
  })

  test("uses DIPs at any scale: a 150 % 4K display reports 2560x1440", () => {
    const scaled = {
      bounds: { x: 0, y: 0, width: 2560, height: 1440 },
      workArea: { x: 0, y: 0, width: 2560, height: 1392 },
    }

    expect(place(scaled, size).bounds).toEqual({ x: 2560 - 160 - 12, y: 1392 - 160, ...size })
  })

  test("stays inside a work area smaller than the window, and rounds fractional DIPs", () => {
    const tiny = {
      bounds: { x: 0, y: 0, width: 100.5, height: 100 },
      workArea: { x: 0, y: 0, width: 100.5, height: 90 },
    }

    expect(place(tiny, size).bounds).toEqual({ x: 0, y: 0, ...size })
    expect(place(display("bottom"), { width: 160.4, height: 159.6 }).bounds.width).toBe(160)
  })
})

describe("centre", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1032 }

  test("centres the window in the work area", () => {
    expect(centre(area, { width: 640, height: 76 })).toEqual({ x: 640, y: 478, width: 640, height: 76 })
  })

  test("works on a secondary display with a negative origin", () => {
    expect(centre({ x: -1280, y: 0, width: 1280, height: 984 }, { width: 640, height: 76 })).toEqual({
      x: -960,
      y: 454,
      width: 640,
      height: 76,
    })
  })

  test("shrinks to fit a small work area, keeping a margin", () => {
    expect(centre({ x: 0, y: 0, width: 800, height: 560 }, { width: 960, height: 600 })).toEqual({
      x: 16,
      y: 16,
      width: 768,
      height: 528,
    })
  })
})

describe("keepInside", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1032 }

  test("leaves a window that fits where it is and pulls a dragged-off one back by the least distance", () => {
    expect(keepInside(area, { x: 100, y: 200, width: 300, height: 240 })).toEqual({ x: 100, y: 200, width: 300, height: 240 })
    expect(keepInside(area, { x: 1800, y: -50, width: 300, height: 240 })).toEqual({ x: 1620, y: 0, width: 300, height: 240 })
    expect(keepInside(area, { x: -400, y: 1000, width: 300, height: 240 })).toEqual({ x: 0, y: 792, width: 300, height: 240 })
  })

  test("a window larger than the area is pinned to its top-left", () => {
    expect(keepInside(area, { x: 50, y: 50, width: 4000, height: 2000 })).toEqual({ x: 0, y: 0, width: 4000, height: 2000 })
  })
})

describe("beside", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1032 }
  const bar = { width: 640, height: 76 }

  test("opens above the character with right edges aligned", () => {
    expect(beside(area, { x: 1600, y: 780, width: 300, height: 240 }, bar)).toEqual({ x: 1260, y: 696, width: 640, height: 76 })
  })

  test("opens below a character at the top of the screen, and stays on screen near the left edge", () => {
    expect(beside(area, { x: 10, y: 10, width: 300, height: 240 }, bar)).toEqual({ x: 0, y: 258, width: 640, height: 76 })
  })
})

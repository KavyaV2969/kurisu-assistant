/** A rectangle in DIPs, as Electron's `screen` reports it. */
export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** What placement needs from an Electron `Display`. */
export interface DisplayArea {
  /** The whole display. */
  readonly bounds: Rect
  /** The display minus the taskbar (and other docked bars). */
  readonly workArea: Rect
}

/** The display edge the taskbar is docked to. */
export type Edge = "bottom" | "top" | "left" | "right"

/** Where the companion goes. */
export interface Placement {
  /** The taskbar edge it sits against. */
  readonly edge: Edge
  /** The taskbar takes no space (auto-hide, or none found), so the edge is assumed. */
  readonly autoHide: boolean
  /** The window's bounds, whole DIPs. */
  readonly bounds: Rect
}

/** The taskbar's edge, and whether it was assumed. */
export interface TaskbarEdge {
  /** The edge. */
  readonly edge: Edge
  /** The taskbar takes no space (auto-hide, or none found), so the edge is assumed. */
  readonly autoHide: boolean
}

/** A point in DIPs. */
interface Point {
  readonly x: number
  readonly y: number
}

/** Spacing for placement, DIPs. */
export interface Spacing {
  /** Gap from the screen corner along the taskbar. */
  readonly margin: number
  /** Gap above the bottom edge when the taskbar auto-hides, so the revealed taskbar does not cover the character. */
  readonly autoHideOffset: number
}

/** Default spacing. */
export const spacing: Spacing = { margin: 12, autoHideOffset: 48 }

/**
 * The taskbar's edge, from where the work area is smaller than the display. An auto-hiding taskbar takes no space, so
 * an equal work area falls back to the bottom edge, where Windows docks it by default.
 *
 * @param display - The display.
 * @returns The edge, and whether it was assumed.
 */
export function taskbarEdge(display: DisplayArea): TaskbarEdge {
  const { bounds, workArea } = display
  const top = workArea.y - bounds.y
  const left = workArea.x - bounds.x
  const bottom = bounds.y + bounds.height - (workArea.y + workArea.height)
  const right = bounds.x + bounds.width - (workArea.x + workArea.width)
  const largest = Math.max(top, left, bottom, right)

  const found = (edge: Edge): TaskbarEdge => ({ edge, autoHide: false })

  if (largest <= 0) return { edge: "bottom", autoHide: true }

  if (largest === bottom) return found("bottom")

  if (largest === top) return found("top")

  return found(largest === right ? "right" : "left")
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high))

/**
 * Places a window of `size` in the work area's corner next to the taskbar's notification area: bottom-right for a
 * bottom or right taskbar, top-right for a top one, bottom-left for a left one. The window always stays inside the
 * work area.
 *
 * @param display - The display to place on.
 * @param size - The window's size, DIPs.
 * @param gaps - Spacing; defaults to `spacing`.
 * @returns The placement.
 */
export function place(
  display: DisplayArea,
  size: { readonly width: number; readonly height: number },
  gaps: Spacing = spacing,
): Placement {
  const { edge, autoHide } = taskbarEdge(display)
  const area = display.workArea
  const right = area.x + area.width - size.width
  const bottom = area.y + area.height - size.height

  const corner = (): Point => {
    if (autoHide) return { x: right - gaps.margin, y: bottom - gaps.autoHideOffset }

    switch (edge) {
      case "bottom":
        return { x: right - gaps.margin, y: bottom }
      case "top":
        return { x: right - gaps.margin, y: area.y }
      case "left":
        return { x: area.x, y: bottom - gaps.margin }
      case "right":
        return { x: right, y: bottom - gaps.margin }
    }
  }

  const point = corner()

  return {
    edge,
    autoHide,
    bounds: {
      x: Math.round(clamp(point.x, area.x, right)),
      y: Math.round(clamp(point.y, area.y, bottom)),
      width: Math.round(size.width),
      height: Math.round(size.height),
    },
  }
}

/**
 * Centres a window of `size` in a work area, shrinking it to fit with a margin when the area is smaller.
 *
 * @param area - The display's work area.
 * @param size - The wanted size, DIPs.
 * @param margin - The least gap to the work area's edges.
 * @returns The window's bounds, whole DIPs.
 */
export function centre(area: Rect, size: { readonly width: number; readonly height: number }, margin = 16): Rect {
  const width = Math.round(Math.min(size.width, area.width - margin * 2))
  const height = Math.round(Math.min(size.height, area.height - margin * 2))

  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  }
}

/**
 * Moves `bounds` the least distance that keeps it wholly inside `area` (a dragged character, a restored position after
 * a monitor change). A window larger than the area is pinned to its top-left.
 *
 * @param area - The display's work area.
 * @param bounds - The window's proposed bounds.
 * @returns The bounds, moved inside the area.
 */
export function keepInside(area: Rect, bounds: Rect): Rect {
  const x = Math.min(Math.max(bounds.x, area.x), Math.max(area.x, area.x + area.width - bounds.width))
  const y = Math.min(Math.max(bounds.y, area.y), Math.max(area.y, area.y + area.height - bounds.height))

  return { x: Math.round(x), y: Math.round(y), width: bounds.width, height: bounds.height }
}

/**
 * Places a window of `size` next to `anchor`: above it, right edges aligned, or below it when there is no room above;
 * always kept inside `area`. The command bar opens next to the character that summoned it.
 *
 * @param area - The work area of the anchor's display.
 * @param anchor - The summoning element's screen bounds.
 * @param size - The window's size.
 * @param gap - Space between the anchor and the window.
 * @returns The window's bounds.
 */
export function beside(
  area: Rect,
  anchor: Rect,
  size: { readonly width: number; readonly height: number },
  gap = 8,
): Rect {
  const above = anchor.y - gap - size.height
  const y = above >= area.y ? above : anchor.y + anchor.height + gap

  return keepInside(area, { x: anchor.x + anchor.width - size.width, y, width: size.width, height: size.height })
}

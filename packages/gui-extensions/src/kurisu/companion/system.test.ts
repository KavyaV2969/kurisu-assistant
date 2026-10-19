import { describe, expect, test } from "bun:test"
import { batteryFrom, cpuPercent, cpuTimes, isQuiet, memoryPercent } from "./system"

const core = (user: number, idle: number) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } })

describe("cpu", () => {
  test("sums every core's counters", () => {
    expect(cpuTimes([core(100, 900), core(300, 700)])).toEqual({ idle: 1600, total: 2000 })
  })

  test("is the busy share of the time between two samples", () => {
    const before = cpuTimes([core(100, 900), core(100, 900)])
    const after = cpuTimes([core(400, 1600), core(100, 1900)])

    // 300 + 0 busy of 300 + 700 + 0 + 1000 elapsed.
    expect(cpuPercent(before, after)).toBe(15)
  })

  test("reads 0 when no time passed or counters reset", () => {
    const sample = cpuTimes([core(100, 900)])

    expect(cpuPercent(sample, sample)).toBe(0)
    expect(cpuPercent(sample, cpuTimes([core(10, 5)]))).toBe(0)
  })
})

describe("memory", () => {
  test("is the used share of the total", () => {
    expect(memoryPercent(2 * 1024, 8 * 1024)).toBe(75)
    expect(memoryPercent(0, 0)).toBe(0)
  })
})

describe("battery", () => {
  test("a laptop on battery reports its level, not charging", () => {
    expect(batteryFrom({ ACLineStatus: 0, BatteryFlag: 0, BatteryLifePercent: 12 })).toEqual({ level: 12, charging: false })
  })

  test("on mains it is charging", () => {
    expect(batteryFrom({ ACLineStatus: 1, BatteryFlag: 1, BatteryLifePercent: 100 })).toEqual({ level: 100, charging: true })
  })

  test("a desktop without a battery, or an unknown level, has none", () => {
    expect(batteryFrom({ ACLineStatus: 1, BatteryFlag: 128, BatteryLifePercent: 255 })).toBeUndefined()
    expect(batteryFrom({ ACLineStatus: 255, BatteryFlag: 255, BatteryLifePercent: 255 })).toBeUndefined()
    expect(batteryFrom({ ACLineStatus: 0, BatteryFlag: 0, BatteryLifePercent: 255 })).toBeUndefined()
  })
})

describe("quiet hours", () => {
  test("a daytime window", () => {
    expect([12, 13, 14, 15].map((hour) => isQuiet(hour, { from: 13, until: 15 }))).toEqual([false, true, true, false])
  })

  test("a window that wraps past midnight", () => {
    expect([21, 22, 0, 6, 7].map((hour) => isQuiet(hour, { from: 22, until: 7 }))).toEqual([false, true, true, true, false])
  })

  test("none, or equal bounds, is never quiet", () => {
    expect(isQuiet(3, undefined)).toBe(false)
    expect(isQuiet(3, { from: 5, until: 5 })).toBe(false)
  })
})

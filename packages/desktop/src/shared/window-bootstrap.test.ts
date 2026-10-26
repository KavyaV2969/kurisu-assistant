import { describe, expect, test } from "bun:test"
import { windowBootstrapArgument, windowBootstrapFromArguments } from "./window-bootstrap"

describe("window bootstrap", () => {
  test("round-trips through argv and keeps unknown values absent", () => {
    const bootstrap = { id: "win a/b ü", firstLaunchPending: false, packaged: true }
    expect(windowBootstrapFromArguments(["electron", windowBootstrapArgument(bootstrap)])).toEqual(bootstrap)
    // Absent means "ask over IPC", so a value must not appear on the way through.
    expect(windowBootstrapFromArguments([windowBootstrapArgument({ id: "x" })])).toEqual({ id: "x" })
    expect(() => windowBootstrapFromArguments(["electron"])).toThrow("Window bootstrap argument not found")
  })

  test("a surface window carries the extension surface it shows; app windows carry none", () => {
    const surface = { id: "surface:kurisu:companion", surface: { extension: "kurisu", id: "companion" } }

    expect(windowBootstrapFromArguments([windowBootstrapArgument(surface)])).toEqual(surface)
    expect(windowBootstrapFromArguments([windowBootstrapArgument({ id: "app" })]).surface).toBeUndefined()
  })
})

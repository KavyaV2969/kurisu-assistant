import { describe, expect, test } from "bun:test"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import {
  ExecutionLimits,
  ObservationId,
  RunId,
  ServerId,
  TaskId,
  type Observation,
} from "../contract"
import {
  bounded,
  contentText,
  excerpt,
  fitActivityPage,
  fits,
  fitsPayload,
  phaseOf,
  shorten,
  toolSummary,
} from "./observations"

describe("observations module", () => {
  describe("fitsPayload and fits", () => {
    test("returns true for payloads within size limit and false for oversized payloads", () => {
      const small = { hello: "world" }
      expect(fitsPayload(small)).toBe(true)
      expect(fits(small)).toBe(true)

      const oversized = {
        data: "x".repeat(ExecutionLimits.payloadBytes + 100),
      }
      expect(fitsPayload(oversized)).toBe(false)
      expect(fits(oversized)).toBe(false)
    })
  })

  describe("bounded", () => {
    test("returns original string when within limit", () => {
      expect(bounded("alpha", 10, "fallback")).toBe("alpha")
    })

    test("slices string when exceeding limit", () => {
      expect(bounded("abcdefghij", 5, "fallback")).toBe("abcde")
    })

    test("returns fallback when text is empty", () => {
      expect(bounded("", 10, "fallback")).toBe("fallback")
    })
  })

  describe("excerpt", () => {
    test("marks complete when total is within max limit and length matches total", () => {
      const result = excerpt("hello world")
      expect(result).toEqual({
        text: "hello world",
        complete: true,
      })
    })

    test("marks incomplete and bounds text when total exceeds max limit", () => {
      const text = "x".repeat(100)
      const result = excerpt(text, 100, 50)
      expect(result).toEqual({
        text: "x".repeat(50),
        complete: false,
        total: 100,
      })
    })

    test("marks incomplete when total is within max but text length does not equal total", () => {
      const result = excerpt("short", 20, 50)
      expect(result).toEqual({
        text: "short",
        complete: false,
        total: 20,
      })
    })
  })

  describe("toolSummary", () => {
    test("returns undefined for unsupported tool names", () => {
      expect(toolSummary("unsupported_tool", { command: "ls" })).toBeUndefined()
      expect(toolSummary("fetch", { path: "/api" })).toBeUndefined()
    })

    test("returns undefined for invalid or non-object inputs", () => {
      expect(toolSummary("shell", null)).toBeUndefined()
      expect(toolSummary("shell", undefined)).toBeUndefined()
      expect(toolSummary("shell", "not-an-object")).toBeUndefined()
    })

    test("extracts and excerpts command for shell tool", () => {
      const result = toolSummary("shell", { command: "git status" })
      expect(result).toEqual({
        text: "git status",
        complete: true,
      })

      const emptyCmd = toolSummary("shell", { command: "" })
      expect(emptyCmd).toBeUndefined()

      const nonStringCmd = toolSummary("shell", { command: 12345 })
      expect(nonStringCmd).toBeUndefined()

      const longCmd = "x".repeat(ExecutionLimits.label + 50)
      const boundedCmd = toolSummary("shell", { command: longCmd })
      expect(boundedCmd).toEqual({
        text: "x".repeat(ExecutionLimits.label),
        complete: false,
        total: longCmd.length,
      })
    })

    test("extracts and excerpts path for file system tools", () => {
      const tools = ["read", "write", "edit", "glob", "grep"] as const

      for (const tool of tools) {
        const result = toolSummary(tool, { path: "src/main.ts" })
        expect(result).toEqual({
          text: "src/main.ts",
          complete: true,
        })

        const emptyPath = toolSummary(tool, { path: "" })
        expect(emptyPath).toBeUndefined()
      }

      const missingPath = toolSummary("read", {})
      expect(missingPath).toBeUndefined()
    })
  })

  describe("contentText", () => {
    test("joins text parts separated by newline", () => {
      const content = [
        { type: "text", text: "line 1" },
        { type: "image" },
        { type: "text", text: "line 2" },
        { type: "text", text: "" },
      ]
      expect(contentText(content)).toBe("line 1\nline 2")
    })

    test("returns empty string when no text parts exist", () => {
      expect(contentText([])).toBe("")
      expect(contentText([{ type: "other" }])).toBe("")
    })
  })

  describe("phaseOf", () => {
    test("maps tool statuses to lifecycle phase names", () => {
      expect(phaseOf("completed")).toBe("succeeded")
      expect(phaseOf("error")).toBe("failed")
      expect(phaseOf("running")).toBe("progress")
      expect(phaseOf("streaming")).toBe("called")
    })
  })

  describe("shorten", () => {
    const makeObservation = (content?: { text: string; complete: boolean; total?: number }): Observation => ({
      revision: 1,
      at: 1_700_000_000_000,
      association: {
        task: TaskId.make("ktk_test"),
        run: RunId.make("krn_test"),
        certainty: "exact",
      },
      source: {
        server: ServerId.make("srv_test"),
        session: SessionID.make("ses_test"),
      },
      attribution: { session: SessionID.make("ses_test"), role: "run", certainty: "exact" },
      activity: "unknown",
      delivery: "recovered",
      origin: "kurisu",
      id: ObservationId.make("kob_test_1"),
      kind: "commentary",
      message: SessionMessage.ID.make("msg_test_1"),
      ordinal: 0,
      range: { start: 0, end: 10 },
      phase: "final",
      content: content as any,
    })

    test("returns unchanged observation when content is missing", () => {
      const obs = makeObservation(undefined)
      expect(shorten(obs, 50)).toBe(obs)
    })

    test("returns unchanged observation when content length is within limit", () => {
      const obs = makeObservation({ text: "hello", complete: true })
      expect(shorten(obs, 10)).toBe(obs)
    })

    test("shortens content text and sets incomplete when exceeding limit", () => {
      const obs = makeObservation({ text: "abcdefghij", complete: true, total: 10 })
      const shortened = shorten(obs, 4)

      expect(shortened).toEqual({
        ...obs,
        content: {
          text: "abcd",
          complete: false,
          total: 10,
        },
      })
    })

    test("falls back to text length if total was not specified", () => {
      const obs = makeObservation({ text: "12345678", complete: true })
      const shortened = shorten(obs, 3)

      expect(shortened).toEqual({
        ...obs,
        content: {
          text: "123",
          complete: false,
          total: 8,
        },
      })
    })
  })

  describe("fitActivityPage", () => {
    const run = RunId.make("krn_fit_test")
    const session = SessionID.make("ses_fit_test")

    const makeObservation = (id: string, text: string): Observation => ({
      revision: 1,
      at: 1_700_000_000_000,
      association: {
        task: TaskId.make("ktk_test"),
        run,
        certainty: "exact",
      },
      source: {
        server: ServerId.make("srv_test"),
        session,
      },
      attribution: { session, role: "run", certainty: "exact" },
      activity: "unknown",
      delivery: "recovered",
      origin: "kurisu",
      id: ObservationId.make(`kob_${id}`),
      kind: "commentary",
      message: SessionMessage.ID.make("msg_test_1"),
      ordinal: 0,
      range: { start: 0, end: text.length },
      phase: "final",
      content: { text, complete: true },
    })

    test("constructs valid ActivityPage and preserves cursor within label limit", () => {
      const item1 = makeObservation("item_1", "first note")
      const item2 = makeObservation("item_2", "second note")

      const res = fitActivityPage({
        run,
        session,
        items: [item1, item2],
        next: "cursor_123",
      })

      expect(res).toEqual({
        result: "available",
        page: {
          run,
          session,
          items: [item1, item2],
          omitted: 0,
          complete: true,
          next: "cursor_123",
        },
      })
    })

    test("drops next cursor when cursor exceeds label limit", () => {
      const item = makeObservation("item_1", "note")
      const longCursor = "c".repeat(ExecutionLimits.label + 10)

      const res = fitActivityPage({
        run,
        session,
        items: [item],
        next: longCursor,
      })

      expect(res).toMatchObject({
        result: "available",
        page: {
          next: undefined,
        },
      })
    })

    test("omits items exceeding activityPage limit and marks complete false", () => {
      const totalCount = ExecutionLimits.activityPage + 15
      const items = Array.from({ length: totalCount }, (_, index) => makeObservation(`elem_${index}`, `text ${index}`))

      const res = fitActivityPage({
        run,
        session,
        items,
      })

      expect(res.result).toBe("available")
      if (res.result === "available") {
        expect(res.page.omitted).toBe(15)
        expect(res.page.items.length).toBe(ExecutionLimits.activityPage)
        expect(res.page.complete).toBe(false)
      }
    })

    test("successively shortens items when payload exceeds budget", () => {
      // Create large items that require shortening to fit payload budget
      const largeText = "x".repeat(20_000)
      const items = Array.from({ length: 60 }, (_, index) => makeObservation(`heavy_${index}`, largeText))

      const res = fitActivityPage({
        run,
        session,
        items,
      })

      expect(res.result).toBe("available")
      if (res.result === "available") {
        expect(res.page.complete).toBe(false)
        expect(res.page.items[0]?.content?.complete).toBe(false)
      }
    })

    test("returns failed when page cannot be encoded or fitted", () => {
      // An observation with an invalid schema that fails encoding
      const brokenItem = {
        ...makeObservation("broken", "text"),
        revision: "not-a-number" as unknown as number,
      }

      const res = fitActivityPage({
        run,
        session,
        items: [brokenItem as unknown as Observation],
      })

      expect(res).toEqual({
        result: "failed",
        error: "unsupported-response",
      })
    })
  })
})

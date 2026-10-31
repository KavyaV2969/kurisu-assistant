import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { Event } from "@opencode/schema/event"
import { SessionMessage } from "@opencode/schema/session-message"
import {
  ExecutionLimits,
  type EndReason,
  type Execution,
  type SubmissionID,
} from "../contract"
import type { NativeMessage } from "../native"
import {
  activityOrigins,
  blockStrength,
  continuation,
  derive,
  deriveExecution,
  executionContinuation,
  executionLastObserved,
  idleEnd,
  idleEndReason,
  isActivity,
  isActivityMessage,
  lastOf,
  lifecycleOf,
  nativeError,
  parseNativeError,
  permissionReplies,
  rankBlock,
  terminal,
  terminalEventEnd,
  type BlockReason,
  type LifecycleRunState,
} from "./lifecycle"
import type { SubmissionRecord } from "./references"

describe("lifecycle module", () => {
  describe("rankBlock and blockStrength", () => {
    test("ranks block reasons according to severity strength", () => {
      expect(blockStrength).toEqual([
        "external-activity",
        "creation-rejected",
        "divergent-configuration",
        "identity-changed",
        "missing-session",
      ])

      expect(rankBlock("external-activity")).toBe(0)
      expect(rankBlock("creation-rejected")).toBe(1)
      expect(rankBlock("divergent-configuration")).toBe(2)
      expect(rankBlock("identity-changed")).toBe(3)
      expect(rankBlock("missing-session")).toBe(4)
      expect(rankBlock("unrecognized-block" as BlockReason)).toBe(-1)
    })
  })

  describe("activityOrigins and permissionReplies", () => {
    test("preserves constant maps for origins and replies", () => {
      expect(activityOrigins).toEqual({
        kurisu: "managed",
        unknown: "uncertain",
        external: "external",
      })

      expect(permissionReplies).toEqual({
        once: "allowed-once",
        always: "allowed-always",
        reject: "denied",
      })
    })
  })

  describe("isActivity and isActivityMessage", () => {
    test("detects activity messages and rejects non-activity", () => {
      const activeTypes = [
        "user",
        "assistant",
        "synthetic",
        "shell",
        "compaction",
        "skill",
        "system",
        "idle",
      ] as const

      for (const type of activeTypes) {
        expect(isActivity({ type } as unknown as NativeMessage)).toBe(true)
        expect(isActivityMessage({ type } as unknown as NativeMessage)).toBe(true)
      }

      expect(isActivity({ type: "tool" } as unknown as NativeMessage)).toBe(false)
      expect(isActivity({ type: "notification" } as unknown as NativeMessage)).toBe(false)
      expect(isActivity({ type: "status" } as unknown as NativeMessage)).toBe(false)
    })
  })

  describe("nativeError and parseNativeError", () => {
    test("bounds error types and messages within contract limits", () => {
      const standard = nativeError({ type: "CustomError", message: "Something failed" })
      expect(standard).toEqual({ type: "CustomError", message: "Something failed" })

      const alias = parseNativeError({ type: "CustomError", message: "Something failed" })
      expect(alias).toEqual(standard)

      const emptyType = nativeError({ type: "", message: "Message only" })
      expect(emptyType).toEqual({ type: "error", message: "Message only" })

      const oversizedType = "E".repeat(ExecutionLimits.label + 50)
      const oversizedMsg = "M".repeat(ExecutionLimits.excerpt + 100)
      const bounded = nativeError({ type: oversizedType, message: oversizedMsg })

      expect(bounded.type.length).toBe(ExecutionLimits.label)
      expect(bounded.type).toBe("E".repeat(ExecutionLimits.label))
      expect(bounded.message.length).toBe(ExecutionLimits.excerpt)
      expect(bounded.message).toBe("M".repeat(ExecutionLimits.excerpt))
    })
  })

  describe("idleEnd and idleEndReason", () => {
    test("determines end reason from idle native message outcome", () => {
      const successMsg = { type: "idle" as const, outcome: "succeeded" as const }
      expect(idleEnd(successMsg)).toEqual({ kind: "completed" })
      expect(idleEndReason(successMsg)).toEqual({ kind: "completed" })

      const failedWithDetails = {
        type: "idle" as const,
        outcome: "failed" as const,
        error: { type: "FatalError", message: "Crashed" },
      }
      expect(idleEnd(failedWithDetails)).toEqual({
        kind: "error",
        error: { type: "FatalError", message: "Crashed" },
      })

      const failedWithoutDetails = {
        type: "idle" as const,
        outcome: "failed" as const,
      }
      expect(idleEnd(failedWithoutDetails as unknown as Extract<NativeMessage, { type: "idle" }>)).toEqual({
        kind: "error",
        error: { type: "error", message: "" },
      })

      const interrupted = {
        type: "idle" as const,
        outcome: "interrupted" as const,
      }
      expect(idleEnd(interrupted as unknown as Extract<NativeMessage, { type: "idle" }>)).toEqual({
        kind: "interrupted",
        by: "unknown",
      })
    })
  })

  describe("terminal and terminalEventEnd", () => {
    test("converts session execution events into terminal EndReasons", () => {
      expect(terminal({ type: "session.execution.succeeded", data: {} })).toEqual({ kind: "completed" })
      expect(terminalEventEnd({ type: "session.execution.succeeded", data: {} })).toEqual({ kind: "completed" })

      expect(
        terminal({
          type: "session.execution.failed",
          data: { error: { type: "Crash", message: "Out of memory" } },
        }),
      ).toEqual({
        kind: "error",
        error: { type: "Crash", message: "Out of memory" },
      })

      expect(terminal({ type: "session.execution.failed", data: {} })).toBeUndefined()

      expect(
        terminal({
          type: "session.execution.interrupted",
          data: { reason: "user" },
        }),
      ).toEqual({
        kind: "interrupted",
        by: "user",
      })

      expect(
        terminal({
          type: "session.execution.interrupted",
          data: { reason: "shutdown" },
        }),
      ).toBeUndefined()

      expect(
        terminal({
          type: "session.execution.interrupted",
          data: {},
        }),
      ).toBeUndefined()

      expect(
        terminal({
          type: "session.execution.started",
          data: {},
        }),
      ).toBeUndefined()
    })
  })

  describe("continuation and executionContinuation", () => {
    test("derives continuation state from Execution", () => {
      expect(continuation({ state: "running", since: 100, lastObservedAt: 100 })).toBe("continuing")
      expect(continuation({ state: "starting", since: 100, lastObservedAt: 100 })).toBe("continuing")
      expect(continuation({ state: "suspended", lastObservedAt: 100 })).toBe("suspended")
      expect(continuation({ state: "ended", at: 100, lastObservedAt: 100, end: { kind: "completed" } })).toBe("ended")
      expect(continuation({ state: "not-started", lastObservedAt: 100 })).toBe("unknown")
      expect(continuation({ state: "unknown", since: 100, reason: "not-inspectable", lastObserved: "running", lastObservedAt: 100 })).toBe("unknown")

      expect(executionContinuation({ state: "running", since: 100, lastObservedAt: 100 })).toBe("continuing")
    })
  })

  describe("lastOf and executionLastObserved", () => {
    test("extracts last observed status and timestamp", () => {
      const fromRunning: Execution = { state: "running", since: 1000, lastObservedAt: 1200 }
      expect(lastOf(fromRunning)).toEqual({
        lastObserved: "running",
        lastObservedAt: 1200,
      })
      expect(executionLastObserved(fromRunning)).toEqual({
        lastObserved: "running",
        lastObservedAt: 1200,
      })

      const fromUnknown: Execution = {
        state: "unknown",
        since: 1500,
        reason: "not-inspectable",
        lastObserved: "suspended",
        lastObservedAt: 1100,
      }
      expect(lastOf(fromUnknown)).toEqual({
        lastObserved: "suspended",
        lastObservedAt: 1100,
      })
    })
  })

  describe("derive and deriveExecution", () => {
    const makeState = (execution: Execution, submissions: readonly SubmissionRecord[] = []): LifecycleRunState => ({
      execution,
      record: { submissions },
    })

    test("derives running state when facts.active is true", () => {
      const prevRunning: Execution = { state: "running", since: 500, lastObservedAt: 600 }
      const res1 = derive({ active: true, messages: [] }, makeState(prevRunning), 1000)
      expect(res1).toEqual({
        state: "running",
        since: 500,
        lastObservedAt: 1000,
      })

      const prevNotStarted: Execution = { state: "not-started", lastObservedAt: 400 }
      const res2 = deriveExecution({ active: true, messages: [] }, makeState(prevNotStarted), 1000)
      expect(res2).toEqual({
        state: "running",
        since: 1000,
        lastObservedAt: 1000,
      })
    })

    test("derives not-started when inactive and no activity messages exist", () => {
      const res = derive(
        { active: false, messages: [{ type: "notification" } as unknown as NativeMessage] },
        makeState({ state: "not-started", lastObservedAt: 200 }),
        1000,
      )
      expect(res).toEqual({
        state: "not-started",
        lastObservedAt: 1000,
      })
    })

    test("derives ended when newest activity message is idle and matches an observed submission", () => {
      const eventId = Event.ID.make("evt_123")
      const messageId = SessionMessage.ID.fromEvent(eventId)
      const idleCreated = DateTime.makeUnsafe(1_700_000_000_000)

      const idleMsg = {
        id: messageId,
        type: "idle" as const,
        outcome: "succeeded" as const,
        time: { created: idleCreated },
      }

      const submission: SubmissionRecord = {
        id: "sub_1" as SubmissionID,
        prompt: SessionMessage.ID.make("msg_prompt_1"),
        admission: { state: "admitted" },
        delivery: { state: "delivered" },
        end: {
          end: { kind: "completed" } as EndReason,
          ref: { event: eventId, seq: 1 },
        },
      }

      const res = derive(
        { active: false, messages: [idleMsg as unknown as NativeMessage] },
        makeState({ state: "running", since: 100, lastObservedAt: 200 }, [submission]),
        1_700_000_050_000,
      )

      expect(res).toEqual({
        state: "ended",
        at: 1_700_000_000_000,
        lastObservedAt: 1_700_000_050_000,
        end: { kind: "completed" },
        ref: { event: eventId, seq: 1 },
      })
    })

    test("derives ended with fallback idleEnd when newest idle message has no matching submission", () => {
      const idleCreated = DateTime.makeUnsafe(1_700_000_100_000)
      const idleMsg = {
        id: SessionMessage.ID.make("msg_other_msg"),
        type: "idle" as const,
        outcome: "failed" as const,
        error: { type: "Timeout", message: "Timed out" },
        time: { created: idleCreated },
      }

      const res = derive(
        { active: false, messages: [idleMsg as unknown as NativeMessage] },
        makeState({ state: "running", since: 100, lastObservedAt: 200 }, []),
        1_700_000_200_000,
      )

      expect(res).toEqual({
        state: "ended",
        at: 1_700_000_100_000,
        lastObservedAt: 1_700_000_200_000,
        end: { kind: "error", error: { type: "Timeout", message: "Timed out" } },
        ref: undefined,
      })
    })

    test("preserves suspended state if newest message is not idle", () => {
      const assistantMsg = {
        type: "assistant" as const,
        time: { created: DateTime.makeUnsafe(1_700_000_000_000) },
      }

      const res = derive(
        { active: false, messages: [assistantMsg as unknown as NativeMessage] },
        makeState({ state: "suspended", lastObservedAt: 500 }),
        1000,
      )

      expect(res).toEqual({
        state: "suspended",
        lastObservedAt: 1000,
      })
    })

    test("derives unknown state when newest message is non-idle and previous was not suspended", () => {
      const userMsg = {
        type: "user" as const,
        time: { created: DateTime.makeUnsafe(1_700_000_000_000) },
      }

      const res = derive(
        { active: false, messages: [userMsg as unknown as NativeMessage] },
        makeState({ state: "running", since: 300, lastObservedAt: 400 }),
        1000,
      )

      expect(res).toEqual({
        state: "unknown",
        since: 1000,
        reason: "not-inspectable",
        lastObserved: "running",
        lastObservedAt: 400,
      })
    })
  })

  describe("lifecycleOf", () => {
    const makeState = (execution: Execution): LifecycleRunState => ({
      execution,
      record: { submissions: [] },
    })

    test("returns derived execution when current submission is undefined or cancelled", () => {
      const facts = { active: true, messages: [], inbox: [] }
      const state = makeState({ state: "not-started", lastObservedAt: 100 })

      expect(lifecycleOf(facts, state, undefined, 200)).toEqual({
        state: "running",
        since: 200,
        lastObservedAt: 200,
      })

      const cancelledSub: SubmissionRecord = {
        id: "sub_1" as SubmissionID,
        prompt: SessionMessage.ID.make("msg_prompt_1"),
        admission: { state: "admitted" },
        delivery: { state: "cancelled" },
      }

      expect(lifecycleOf(facts, state, cancelledSub, 200)).toEqual({
        state: "running",
        since: 200,
        lastObservedAt: 200,
      })
    })

    test("returns derived execution when submission is already delivered or derived state is not idle", () => {
      const activeFacts = { active: true, messages: [], inbox: [] }
      const state = makeState({ state: "not-started", lastObservedAt: 100 })

      const pendingSub: SubmissionRecord = {
        id: "sub_1" as SubmissionID,
        prompt: SessionMessage.ID.make("msg_prompt_1"),
        admission: { state: "admitted" },
        delivery: { state: "pending" },
      }

      // derived is running (not idle)
      expect(lifecycleOf(activeFacts, state, pendingSub, 200)).toEqual({
        state: "running",
        since: 200,
        lastObservedAt: 200,
      })

      // derived is idle (not-started), but submission is delivered
      const idleFacts = { active: false, messages: [], inbox: [] }
      const deliveredSub: SubmissionRecord = {
        ...pendingSub,
        delivery: { state: "delivered" },
      }

      expect(lifecycleOf(idleFacts, state, deliveredSub, 200)).toEqual({
        state: "not-started",
        lastObservedAt: 200,
      })
    })

    test("derives unknown state when admission is uncertain and prompt not in inbox", () => {
      const promptId = SessionMessage.ID.make("msg_prompt_uncertain")
      const idleFacts = { active: false, messages: [], inbox: [] }
      const state = makeState({ state: "running", since: 50, lastObservedAt: 80 })

      const uncertainSub: SubmissionRecord = {
        id: "sub_uncertain" as SubmissionID,
        prompt: promptId,
        admission: { state: "uncertain", at: 90 },
        delivery: { state: "pending" },
      }

      const res = lifecycleOf(idleFacts, state, uncertainSub, 200)
      expect(res).toEqual({
        state: "unknown",
        since: 200,
        reason: "uncertain-submission",
        lastObserved: "running",
        lastObservedAt: 80,
      })
    })

    test("derives starting state when idle and undelivered submission is verified or in inbox", () => {
      const promptId = SessionMessage.ID.make("msg_prompt_in_inbox")
      const idleFactsWithInbox = { active: false, messages: [], inbox: [promptId] }
      const state = makeState({ state: "not-started", lastObservedAt: 50 })

      const uncertainSubInInbox: SubmissionRecord = {
        id: "sub_in_inbox" as SubmissionID,
        prompt: promptId,
        admission: { state: "uncertain", at: 90 },
        delivery: { state: "pending" },
      }

      expect(lifecycleOf(idleFactsWithInbox, state, uncertainSubInInbox, 200)).toEqual({
        state: "starting",
        since: 200,
        lastObservedAt: 200,
      })

      const admittedSub: SubmissionRecord = {
        id: "sub_admitted" as SubmissionID,
        prompt: promptId,
        admission: { state: "admitted" },
        delivery: { state: "pending" },
      }

      const idleFactsEmpty = { active: false, messages: [], inbox: [] }
      expect(lifecycleOf(idleFactsEmpty, state, admittedSub, 300)).toEqual({
        state: "starting",
        since: 300,
        lastObservedAt: 300,
      })
    })
  })
})

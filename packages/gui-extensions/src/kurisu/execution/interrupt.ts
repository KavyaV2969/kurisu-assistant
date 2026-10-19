import { Schema } from "effect"
import type { ServerEndpoints } from "../../sdk/main"
import type { InterruptReply, InterruptRequest, Interruption } from "../contract"
import { NativeSession, association, call, connect, decoded, type Call } from "../native"
import type { DispatchGuard, createObserver } from "./observer"
import type { RunRecord, createReferences } from "./references"

// Main-owned interruption of a run's current submission. The intent is durable before the native call, a repeated
// operation key returns the record without another call, and a reload never replays one. Native interruption targets
// the session, not an execution: the service offers no "only if this busy period is still running" precondition, so
// the target is checked immediately before the request starts and the outcome is observed, not assumed.

const Acknowledgement = Schema.Struct({ interrupted: Schema.Boolean })

export function createInterrupter(input: {
  readonly references: ReturnType<typeof createReferences>
  readonly observer: ReturnType<typeof createObserver>
  readonly endpoints: ServerEndpoints
  readonly signal: AbortSignal
}) {
  const settle = (
    run: RunRecord["run"],
    key: InterruptRequest["operationKey"],
    next: Interruption["acknowledgement"],
  ) => {
    if (input.signal.aborted) return

    const written = input.references.update(run, (latest) => ({
      ...latest,
      interruptions: latest.interruptions.map((item) =>
        item.operationKey === key ? { ...item, acknowledgement: next } : item,
      ),
    }))

    if (!written) return input.observer.unrecorded(run)
    input.observer.changed(run)
  }

  // Validates the association read-only, then starts the native stop in the same tick as the final target check.
  const drive = async (record: RunRecord, request: InterruptRequest, guard: DispatchGuard) => {
    const target = connect(input.endpoints, record.configuration.target.server)

    if (!target)
      return settle(record.run, request.operationKey, {
        state: "not-sent",
        at: Date.now(),
        reason: "endpoint-unavailable",
      })

    const read = decoded(
      await call((signal) => target.client.session.get({ sessionID: record.session }, { signal }), input.signal),
      NativeSession,
    )

    if (input.signal.aborted) return

    if (!read.ok && !read.missing)
      return settle(record.run, request.operationKey, {
        state: "not-sent",
        at: Date.now(),
        reason: "endpoint-unavailable",
      })
    const current = input.observer.control(record.run, request.submission)

    const unchanged =
      read.ok &&
      read.value.id === record.session &&
      association(record, read.value).kind === "match" &&
      current.ok &&
      current.guard.generation === guard.generation &&
      current.guard.association === guard.association

    if (!unchanged)
      return settle(record.run, request.operationKey, { state: "not-sent", at: Date.now(), reason: "target-changed" })

    const started = input.observer.dispatch(
      guard,
      (client) =>
        call(
          (signal) => client.session.interrupt({ sessionID: record.session, resume: false }, { signal }),
          input.signal,
        ),
      "interrupt",
    )

    if (started.result !== "started")
      return settle(record.run, request.operationKey, { state: "not-sent", at: Date.now(), reason: "target-changed" })
    acknowledge(record.run, request.operationKey, await started.value)
  }

  // A lost or refused acknowledgement stays uncertain; the ending is only ever learned by observation.
  const acknowledge = (run: RunRecord["run"], key: InterruptRequest["operationKey"], answer: Call<unknown>) => {
    const reply = decoded(answer, Acknowledgement)

    settle(
      run,
      key,
      reply.ok
        ? { state: "acknowledged", at: Date.now(), interrupted: reply.value.interrupted }
        : {
            state: "unknown",
            reason: !answer.ok && (answer.rejected || answer.missing) ? "rejected" : "connection-lost",
          },
    )
    void input.observer.reconcile(run)
  }

  /** Records the stop action and returns at once; the native request continues in main whatever the window does. */
  return (request: InterruptRequest): InterruptReply => {
    const loaded = input.references.load()

    if (!loaded) return { result: "rejected", reason: "store-invalid" }

    const known = loaded.runs
      .flatMap((record) => record.interruptions.map((interruption) => ({ record, interruption })))
      .find((entry) => entry.interruption.operationKey === request.operationKey)

    if (known)
      return known.record.run === request.run && known.interruption.submission === request.submission
        ? { result: "recorded", interruption: known.interruption, duplicate: true }
        : { result: "rejected", reason: "key-conflict" }
    const record = loaded.runs.find((item) => item.run === request.run)

    if (!record) return { result: "rejected", reason: "run-not-found" }

    if (record.submissions.at(-1)?.id !== request.submission) return { result: "rejected", reason: "stale-target" }
    const control = input.observer.control(record.run, request.submission)

    if (!control.ok) return { result: "rejected", reason: control.reason }

    const interruption: Interruption = {
      operationKey: request.operationKey,
      submission: request.submission,
      requestedAt: Date.now(),
      acknowledgement: { state: "pending" },
      ending: { state: "not-observed" },
      residual: "not-inspectable",
    }

    // Every record stays, so a retried operation key is always recognised.
    const written = input.references.update(record.run, (latest) => ({
      ...latest,
      interruptions: [...latest.interruptions, interruption],
    }))

    if (!written) return { result: "rejected", reason: "recording-failed" }
    input.observer.changed(record.run)

    void drive(record, request, control.guard).catch(() =>
      settle(record.run, request.operationKey, { state: "unknown", reason: "connection-lost" }),
    )

    return { result: "recorded", interruption, duplicate: false }
  }
}

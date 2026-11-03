import { expect, test } from "bun:test"
import { quitCompanion, stopIfIdle, type QuitChoice } from "./quit"

const run = async (options: {
  busy?: boolean | undefined
  fails?: boolean
  endFails?: boolean
  stopFails?: boolean
  working?: boolean
  choice?: QuitChoice
  noService?: boolean
}) => {
  const calls: string[] = []

  await quitCompanion({
    working: options.working ?? false,
    service: options.noService
      ? undefined
      : {
          busy: async () => {
            calls.push("busy")

            if (options.fails) throw new Error("no answer")

            return options.busy
          },
          end: async () => {
            calls.push("end")

            if (options.endFails) throw new Error("would not end")
          },
          stop: async () => {
            calls.push("stop")

            if (options.stopFails) throw new Error("would not stop")
          },
        },
    ask: async () => {
      calls.push("ask")

      return options.choice ?? "cancel"
    },
    quit: (last) => {
      calls.push("quit")
      void last?.()
    },
    failed: () => calls.push("failed"),
  })
  await Promise.resolve()

  return calls
}

test("idle: the service stops with the app, without a question, after the app has begun quitting", async () => {
  expect(await run({ busy: false })).toEqual(["busy", "end", "quit", "stop"])
})

test("working: keeping it running quits and leaves the service alone", async () => {
  expect(await run({ busy: true, choice: "keep" })).toEqual(["busy", "ask", "quit"])
})

test("working: stopping it ends the work while the app is open, and stops the process last", async () => {
  expect(await run({ busy: true, choice: "stop" })).toEqual(["busy", "ask", "end", "quit", "stop"])
})

test("working: cancelling does nothing", async () => {
  expect(await run({ busy: true, choice: "cancel" })).toEqual(["busy", "ask"])
})

test("work this window knows of is asked about without trusting the service", async () => {
  expect(await run({ busy: false, working: true, choice: "keep" })).toEqual(["ask", "quit"])
})

test("a service that cannot say is left running", async () => {
  expect(await run({ busy: undefined })).toEqual(["busy", "quit"])
  expect(await run({ fails: true })).toEqual(["busy", "quit"])
})

test("work or a service that will not stop never keeps the app open", async () => {
  expect(await run({ busy: false, endFails: true })).toEqual(["busy", "end", "failed", "quit", "stop"])

  const calls = await run({ busy: false, stopFails: true })

  await Promise.resolve()
  expect(calls).toEqual(["busy", "end", "quit", "stop", "failed"])
})

test("without a service to own, Quit only quits", async () => {
  expect(await run({ noService: true })).toEqual(["quit"])
})

test("a quit nobody was asked about stops the service only when it says it is idle", async () => {
  const stops = async (busy: () => Promise<boolean | undefined>) => {
    let stopped = false

    await stopIfIdle({
      busy,
      end: async () => undefined,
      stop: async () => {
        stopped = true
      },
    })

    return stopped
  }

  expect(await stops(async () => false)).toBe(true)
  expect(await stops(async () => true)).toBe(false)
  expect(await stops(async () => undefined)).toBe(false)
  expect(await stops(() => Promise.reject(new Error("no answer")))).toBe(false)
})

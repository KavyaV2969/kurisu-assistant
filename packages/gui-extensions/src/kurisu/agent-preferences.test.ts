import { expect, test } from "bun:test"
import { Schema } from "effect"
import type { Persisted } from "../sdk/core"
import {
  createAgentPreferences,
  defaultAgentPreferences,
  validateAgentSelection,
} from "./agent-preferences"
import { AgentPreferences, type AgentChoices } from "./contract"

type RawPreferences = { value: unknown }

test("preferences round-trip, reject stale writes and preserve unreadable envelopes", () => {
  const state: RawPreferences = { value: null }

  const store: Persisted<unknown, unknown> = {
    get value() {
      return state.value
    },
    ready: () => true,
    set: (next) => {
      state.value = next
    },
    update: () => {
      throw new Error("unused")
    },
  }

  const preferences = createAgentPreferences(store)
  expect(preferences.load()).toEqual(defaultAgentPreferences)
  expect(preferences.save(defaultAgentPreferences)).toMatchObject({ result: "saved", preferences: { revision: 1 } })
  expect(createAgentPreferences(store).load()?.revision).toBe(1)
  expect(preferences.save(defaultAgentPreferences)).toEqual({ result: "rejected", reason: "stale-revision" })
  const unreadable = { version: 99, preferences: "future" }
  state.value = unreadable
  expect(preferences.load()).toBeUndefined()
  expect(preferences.save(defaultAgentPreferences)).toEqual({ result: "rejected", reason: "store-unreadable" })
  expect(state.value).toBe(unreadable)
  state.value = { version: 1, preferences: {} }
  expect(preferences.load()).toBeUndefined()
  store.set = () => {
    throw new Error("disk full")
  }

  state.value = null
  expect(preferences.save(defaultAgentPreferences)).toEqual({ result: "rejected", reason: "storage-failure" })
})

test("agent, model and variant belong to the workspace inventory", () => {
  const choices: AgentChoices = {
    workspace: "/w",
    projects: [],
    defaults: { agent: "build" },
    agents: [{ id: "build", name: "Build" }],
    models: [{ providerID: "mock", id: "scripted", name: "Mock", variants: ["fast"] }],
  }

  const preferences = Schema.decodeUnknownSync(AgentPreferences)({
    ...defaultAgentPreferences,
    agent: "build",
    model: { providerID: "mock", id: "scripted", variant: "fast" },
  })

  expect(validateAgentSelection(preferences, choices)).toBeUndefined()
  expect(validateAgentSelection(preferences, { ...choices, agents: [] })).toBe("invalid-agent")
  expect(validateAgentSelection(preferences, { ...choices, models: [] })).toBe("invalid-model")
  expect(validateAgentSelection(preferences, { ...choices, models: [{ ...choices.models[0]!, variants: [] }] })).toBe(
    "invalid-model",
  )
})

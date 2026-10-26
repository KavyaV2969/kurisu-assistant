import type { Accessor } from "solid-js"
import { createKeyed, type IpcClient, type Live } from "../sdk"
import type {
  CharacterGenerationStatus,
  CharacterPackRef,
  CharacterProviderConfig,
  Dialogue,
  ExecutionSnapshot,
  Kurisu,
  Observation,
} from "./contract"

// Bridge acceptance harness, loaded only in development builds (renderer.tsx imports it behind `import.meta.env.DEV`).
// It is not a product interface: it exposes this window's production Ipc client to a test driver (the isolated smoke
// reaches it through the dev build's remote debugging port), so submission, interruption and reports cross the same
// renderer → main path A's interface will use. It decides nothing and renders nothing.

/** Events kept for the driver to read, newest last. */
const EVENTS = 512

type Client = IpcClient<typeof Kurisu.spec>

type Received =
  | { readonly at: number; readonly name: "executionChanged"; readonly data: ExecutionSnapshot }
  | { readonly at: number; readonly name: "observation"; readonly data: Observation }
  | {
      readonly at: number
      readonly name: "characterGenerationChanged"
      readonly data: {
        readonly requestId: string
        readonly conversation: string
        readonly pack: CharacterPackRef
        readonly status: CharacterGenerationStatus
        readonly revision: number
        readonly reason?: string
      }
    }
  | {
      readonly at: number
      readonly name: "characterDialogue"
      readonly data: {
        readonly requestId: string
        readonly conversation: string
        readonly revision: number
        readonly pack: CharacterPackRef
        readonly dialogue: Dialogue
      }
    }
  | { readonly at: number; readonly name: "characterConfigChanged"; readonly data: CharacterProviderConfig }
  | {
      readonly at: number
      readonly name: "characterConversationsChanged"
      readonly data: { readonly reason: string; readonly conversation?: string }
    }
  | {
      readonly at: number
      readonly name: "characterMemoryChanged"
      readonly data: { readonly reason: string; readonly id?: string }
    }

/** Publishes `window.kurisuHarness` while the Ipc is active, and withdraws it with the extension. */
export function install(kurisu: Accessor<Live<Client>>, signal: AbortSignal) {
  const received: Received[] = []

  const keep = (event: Received) => {
    received.push(event)

    if (received.length > EVENTS) received.splice(0, received.length - EVENTS)
  }

  createKeyed(kurisu, (client) => {
    client.on("executionChanged", (data) => keep({ at: Date.now(), name: "executionChanged", data }))
    client.on("observation", (data) => keep({ at: Date.now(), name: "observation", data }))
    client.on("characterGenerationChanged", (data) =>
      keep({ at: Date.now(), name: "characterGenerationChanged", data }),
    )
    client.on("characterDialogue", (data) => keep({ at: Date.now(), name: "characterDialogue", data }))
    client.on("characterConfigChanged", (data) => keep({ at: Date.now(), name: "characterConfigChanged", data }))
    client.on("characterConversationsChanged", (data) =>
      keep({ at: Date.now(), name: "characterConversationsChanged", data }),
    )
    client.on("characterMemoryChanged", (data) => keep({ at: Date.now(), name: "characterMemoryChanged", data }))

    Object.assign(window, {
      kurisuHarness: {
        submit: client.submit,
        interrupt: client.interrupt,
        getReport: client.getReport,
        getExecution: client.getExecution,
        listRuns: client.listRuns,
        reconcile: client.reconcile,
        getActivity: client.getActivity,
        mode: client.mode,
        setMode: client.setMode,
        getCharacterConfig: client.getCharacterConfig,
        setCharacterConfig: client.setCharacterConfig,
        getCharacterCapabilities: client.getCharacterCapabilities,
        listCharacterPacks: client.listCharacterPacks,
        selectCharacterPack: client.selectCharacterPack,
        getCharacterAsset: client.getCharacterAsset,
        listCharacterMemory: client.listCharacterMemory,
        upsertCharacterPreference: client.upsertCharacterPreference,
        rememberCharacterFact: client.rememberCharacterFact,
        deleteCharacterMemory: client.deleteCharacterMemory,
        pinCharacterReport: client.pinCharacterReport,
        unpinCharacterReport: client.unpinCharacterReport,
        listCharacterConversations: client.listCharacterConversations,
        getCharacterConversation: client.getCharacterConversation,
        createCharacterConversation: client.createCharacterConversation,
        selectCharacterConversation: client.selectCharacterConversation,
        deleteCharacterConversation: client.deleteCharacterConversation,
        submitCharacterChat: client.submitCharacterChat,
        cancelCharacterGeneration: client.cancelCharacterGeneration,
        /** Received events since `after` (epoch milliseconds). */
        events: (after = 0) => received.filter((item) => item.at > after),
      },
    })
  })

  signal.addEventListener("abort", () => Object.assign(window, { kurisuHarness: undefined }), { once: true })
}

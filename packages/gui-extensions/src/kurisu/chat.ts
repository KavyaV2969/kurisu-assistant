import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { createKeyed, type SetupContext } from "../sdk"
import {
  SubmissionKey,
  type CharacterConversationSummary,
  type CharacterFailure,
  type CharacterMessage,
  type CharacterProviderConfig,
  type ListCharacterPacksReply,
  type PendingCharacterSend,
} from "./contract"
import type definition from "./index"
import type { Connection, DialogueEntry } from "./model"
import { packOf, type Pack } from "./pack"

/** How many messages the window keeps in memory; earlier pages are re-fetched from main. */
const CACHE = 96

/** How many expression images one window caches. */
const ASSETS = 24

/** How long conversation-change notifications are coalesced before one bounded refresh, ms. */
const REFRESH_COALESCE = 40

type Client = Extract<ReturnType<SetupContext<typeof definition>["uses"]["kurisu"]>, { status: "active" }>["value"]

type Asset = { readonly url?: string; readonly failed?: boolean }

/**
 * The window's one Conversation-mode controller: main-owned conversation selection and pages, durable send identity,
 * event reconciliation and bounded portrait assets. The panel, the Home dialog and the companion render the same
 * instance, so there is one admission path and one answer per exchange.
 */
export interface Chat {
  /** Whether main answers. */
  readonly connection: Accessor<Connection>
  /** The selected character provider/model/pack, or undefined while it loads. */
  readonly config: Accessor<CharacterProviderConfig | undefined>
  /** The pack listing with the current selection, or undefined while it loads. */
  readonly packs: Accessor<ListCharacterPacksReply | undefined>
  /** The selected pack's presentation identity. */
  readonly pack: Accessor<Pack>
  /** Bounded conversation summaries from main. */
  readonly summaries: Accessor<readonly CharacterConversationSummary[]>
  /** Main-owned active conversation id. */
  readonly active: Accessor<string | undefined>
  /** The rendered history, oldest first. */
  readonly entries: Accessor<readonly DialogueEntry[]>
  /** Whether an older page can be fetched. */
  readonly hasEarlier: Accessor<boolean>
  /** An earlier page is being fetched. */
  readonly loadingEarlier: Accessor<boolean>
  /** The active conversation is generating. */
  readonly generating: Accessor<boolean>
  /** A deliberate send is awaiting its admission reply. */
  readonly sending: Accessor<boolean>
  /** The send whose reply was lost, kept for an exact retry. */
  readonly pending: Accessor<PendingCharacterSend | undefined>
  /** A message for the last failed action. */
  readonly error: Accessor<string | undefined>
  /** Main could see an ownerless pending record but could not write its settlement. */
  readonly degraded: Accessor<boolean>
  /** The one entry a foreground view may reveal and play, if any. */
  readonly fresh: Accessor<string | undefined>
  /** This window's view owns fresh presentation cues and sound. */
  readonly owned: Accessor<boolean>
  /** Registers a mounted view and claims presentation for it. */
  mount(): void
  /** Withdraws one mounted view; presentation stays if another view in this window remains. */
  unmount(): void
  /** Claims presentation for the mounted view, or refreshes its selected target. */
  claim(): void
  /** Withdraws presentation when the view hides. */
  release(): void
  /**
   * Sends text through main, creating and selecting a conversation first when none exists.
   *
   * @param text - The message.
   * @returns A message when it was not accepted, else undefined.
   */
  send(text: string): Promise<string | undefined>
  /** Repeats the unconfirmed send with its original key and target. */
  retry(): Promise<string | undefined>
  /** Forgets the unconfirmed send; if main recorded it, it still runs. */
  discard(): void
  /** Cancels the active conversation's response. */
  stop(): Promise<void>
  /**
   * Selects a main-owned conversation.
   *
   * @param conversation - Its id.
   */
  select(conversation: string): Promise<void>
  /** Creates and selects a conversation. */
  create(): Promise<string | undefined>
  /**
   * Deletes a conversation and its character history.
   *
   * @param conversation - Its id.
   */
  remove(conversation: string): Promise<string | undefined>
  /** Fetches the immediately preceding page. */
  earlier(): Promise<void>
  /** Clears the fresh marker so a later mount never replays a reveal. */
  clearFresh(): void
  /**
   * Saves the character provider/model.
   *
   * @param providerID - The provider id.
   * @param modelID - The model id.
   */
  setConfig(providerID: string, modelID: string): Promise<string | undefined>
  /**
   * Validates and selects a pack.
   *
   * @param id - The pack id.
   * @param version - The pack version.
   */
  selectPack(id: string, version: string): Promise<string | undefined>
  /** The data URL for one expression of the selected pack, once loaded. */
  asset(expression: string): string | undefined
  /** Whether one expression's image failed to decode in this view. */
  failed(expression: string): boolean
  /** Asks main for one expression's bounded image; repeats are coalesced. */
  ensureAsset(expression: string): void
  /** Records a decode failure so this expression is not requested again. */
  failAsset(expression: string): void
}

/**
 * Creates the window's chat controller. Call once per window, in setup, so it lives and ends with the instance.
 *
 * @param ctx - The KURISU window context.
 * @returns The controller.
 */
export function createChat(ctx: SetupContext<typeof definition>): Chat {
  const kurisu = ctx.uses.kurisu
  const pendingStore = ctx.stores.characterPending

  const [config, setConfigValue] = createSignal<CharacterProviderConfig>()
  const [packs, setPacks] = createSignal<ListCharacterPacksReply>()
  const [summaries, setSummaries] = createSignal<readonly CharacterConversationSummary[]>([])
  const [active, setActive] = createSignal<string>()
  const [messages, setMessages] = createSignal<readonly CharacterMessage[]>([])
  const [next, setNext] = createSignal<string>()
  const [loadingEarlier, setLoadingEarlier] = createSignal(false)
  const [generating, setGenerating] = createSignal<ReadonlyMap<string, string>>(new Map())
  const [sending, setSending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [degraded, setDegraded] = createSignal(false)
  const [fresh, setFresh] = createSignal<string>()
  const [owned, setOwned] = createSignal(false)
  const [assets, setAssets] = createSignal<ReadonlyMap<string, Asset>>(new Map())
  const viewID = `view_${crypto.randomUUID()}`
  let mounts = 0

  // Reads are invalidated by a newer read or a selection change, so a late page never replaces newer state.
  let reads = 0
  let selection = 0
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let refreshing = false
  let again = false
  const assetsLoading = new Set<string>()
  /** A dialogue event that arrived before the page read could show its message. */
  const completed = new Map<string, NonNullable<CharacterMessage["segments"]>>()
  let freshRequest: string | undefined
  let activeRequest: { readonly id: string; readonly conversation: string } | undefined

  const client = (): Client | undefined => {
    const live = kurisu()

    return live.status === "active" ? live.value : undefined
  }

  const connection = (): Connection => {
    const live = kurisu()

    if (live.status === "pending") return "loading"

    if (live.status === "inactive") return live.reason === "restarting" ? "reconnecting" : "unavailable"

    if (config() !== undefined) return "ready"

    return error() === undefined ? "loading" : "error"
  }

  const visible = () => globalThis.document?.visibilityState !== "hidden"

  const claim = () => {
    const live = client()

    if (!live) return

    void live
      .claimCharacterPresentation(
        { view: viewID, conversation: active(), visible: visible() },
        { signal: ctx.signal },
      )
      .then((value) => setOwned(value.owner === viewID))
      .catch(() => setOwned(false))
  }

  const release = () => {
    const live = client()

    setOwned(false)

    if (live)
      void live.releaseCharacterPresentation({ view: viewID }, { signal: ctx.signal }).catch(() => undefined)
  }

  const mount = () => {
    mounts += 1
    claim()
  }

  const unmount = () => {
    mounts = Math.max(0, mounts - 1)

    if (mounts > 0) claim()
    else release()
  }

  const onVisibility = () => {
    if (mounts === 0) return

    if (visible()) claim()
    else release()
  }

  globalThis.document?.addEventListener("visibilitychange", onVisibility)
  onCleanup(() => {
    globalThis.document?.removeEventListener("visibilitychange", onVisibility)
    release()
  })

  const reason = (value: CharacterFailure) => ctx.t(`character.reason.${value}`)

  const pack = createMemo(() => {
    const selected = config()
    const listing = packs()

    return packOf(
      selected && listing
        ? listing.packs.find((entry) => entry.id === selected.pack.id && entry.version === selected.pack.version)
        : undefined,
    )
  })

  const entries = createMemo(() => {
    const selected = config()
    const names = packs()?.packs ?? []

    return messages().flatMap((message): DialogueEntry[] => {
      if (message.role === "user")
        return [{ kind: "user", id: message.id, text: message.text ?? "" }]

      if (message.status === "pending") return []

      if (message.status === "failed" || message.status === "cancelled" || message.status === "interrupted")
        return [{ kind: "notice", id: message.id, failure: message.status }]

      if (message.segments && message.segments.length > 0) {
        const identity = message.config

        const summary = identity
          ? names.find((entry) => entry.id === identity.pack.id && entry.version === identity.pack.version)
          : undefined

        const current =
          identity !== undefined &&
          selected !== undefined &&
          identity.pack.id === selected.pack.id &&
          identity.pack.version === selected.pack.version

        const entry = {
          kind: "character" as const,
          id: message.id,
          segments: message.segments.map((segment) => ({
            id: segment.id,
            text: segment.text,
            expression: segment.expression,
          })),
          current,
          name: summary?.name,
        }

        return [entry]
      }

      // Legacy B1 text is historical plain text, never replayed as validated dialogue.
      if (message.text)
        return [
          {
            kind: "character",
            id: message.id,
            segments: [{ id: `${message.id}_legacy`, text: message.text, expression: pack().fallback }],
            legacy: true,
            current: false,
          },
        ]

      return []
    })
  })

  /** Applies one page: replace on selection, merge newest otherwise, deduplicated by message id. */
  const apply = (page: readonly CharacterMessage[], mode: "replace" | "merge") => {
    const resolved = page.map((message) => {
      if (message.role !== "character" || !message.requestId) return message
      const done = completed.get(message.requestId)

      return done ? { ...message, status: "complete" as const, segments: done } : message
    })

    setMessages((current) => {
      if (mode === "replace") return resolved.slice(-CACHE)

      const byId = new Map(current.map((message) => [message.id, message]))

      for (const message of resolved) byId.set(message.id, message)

      return [...byId.values()].slice(-CACHE)
    })

    // A reply that completed before its page was readable is fresh only now, and only once.
    if (freshRequest) {
      const message = resolved.find((item) => item.role === "character" && item.requestId === freshRequest)

      if (message) {
        setFresh(message.id)
        freshRequest = undefined
      }
    }

    if (mode === "replace") setNext(undefined)
  }

  const resetView = () => {
    completed.clear()
    freshRequest = undefined
    setFresh(undefined)
  }

  const load = async (target: string | undefined, mode: "replace" | "merge") => {
    const live = client()

    if (!live) return
    const epoch = reads
    const selected = selection

    if (!target) {
      setMessages([])
      setNext(undefined)

      return
    }

    const reply = await live.getCharacterConversation({ conversation: target }, { signal: ctx.signal })

    if (epoch !== reads || selected !== selection || active() !== target) return

    if (reply.result !== "available") {
      setError(reason(reply.reason))

      return
    }

    apply(reply.page.messages, mode)
    setNext(reply.page.next)
    setDegraded(reply.degraded !== undefined)
  }

  const refresh = async () => {
    const live = client()

    if (!live) return

    if (refreshing) {
      again = true

      return
    }

    refreshing = true
    setError(undefined)

    try {
      const epoch = ++reads
      const selected = selection
      const list = await live.listCharacterConversations({ signal: ctx.signal })

      if (epoch !== reads || selected !== selection) return

      if (list.result !== "available") {
        setError(reason(list.reason))

        return
      }

      setSummaries(list.conversations)
      setDegraded(list.degraded !== undefined)

      const target = list.activeConversationId
      const switched = target !== active()
      setActive(target)
      await load(target, switched ? "replace" : "merge")

      if (switched && mounts > 0) claim()
    } finally {
      refreshing = false

      if (again) {
        again = false
        void refresh()
      }
    }
  }

  const coalesce = () => {
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
    }, REFRESH_COALESCE)
  }

  const hydrate = async (live: Client) => {
    const epoch = ++reads
    const selected = selection

    // Subscribe first so a change arriving during these reads is not lost.
    const [cfg, listing, list] = await Promise.all([
      live.getCharacterConfig({ signal: ctx.signal }),
      live.listCharacterPacks({ signal: ctx.signal }),
      live.listCharacterConversations({ signal: ctx.signal }),
    ])

    if (epoch !== reads || selected !== selection) return

    const before = config()

    if (before === undefined || cfg.revision >= before.revision) setConfigValue(cfg)
    setPacks(listing)

    if (list.result !== "available") {
      setError(reason(list.reason))

      return
    }

    setSummaries(list.conversations)
    setDegraded(list.degraded !== undefined)
    setActive(list.activeConversationId)

    if (mounts > 0) claim()
    await load(list.activeConversationId, "replace")
  }

  // One subscription per active main generation; hydration reruns when the coordinator reconnects.
  createKeyed(kurisu, (live) => {
    // A new provider generation invalidates reads from the old one.
    reads += 1
    setError(undefined)

    if (mounts > 0) claim()
    void hydrate(live)

    const remove = [
      live.on("characterConfigChanged", (next) => {
        const before = config()

        if (before === undefined || next.revision >= before.revision) setConfigValue(next)
        resetView()
      }),
      live.on("characterConversationsChanged", (change) => {
        if (change.reason === "selected") {
          resetView()
          selection += 1
          setActive(change.conversation)

          if (change.conversation) void load(change.conversation, "replace")
          else {
            setMessages([])
            setNext(undefined)
          }
        }

        if (change.reason === "deleted") {
          // Invalidate every in-flight page read so a deleted conversation cannot be reinserted by a late answer.
          selection += 1

          if (change.conversation === active()) {
            resetView()
            setMessages([])
          }
        }

        coalesce()
      }),
      live.on("characterDialogue", (event) => {
        if (event.conversation !== active()) return
        completed.set(event.requestId, event.dialogue.segments)
        freshRequest = event.requestId
        setGenerating((current) => without(current, event.requestId))
        coalesce()
      }),
      live.on("characterGenerationChanged", (event) => {
        setGenerating((current) =>
          event.status === "generating"
            ? new Map(current).set(event.requestId, event.conversation)
            : without(current, event.requestId),
        )

        if (event.status !== "generating") {
          if (activeRequest?.id === event.requestId) activeRequest = undefined

          if (event.conversation === active()) coalesce()
        } else if (event.conversation === active()) {
          activeRequest = { id: event.requestId, conversation: event.conversation }
        }
      }),
      live.on("characterPresentationChanged", (value) => setOwned(value.owner === viewID)),
    ]

    onCleanup(() => remove.forEach((off) => off()))
  })

  const dispatch = async (live: Client, send: PendingCharacterSend): Promise<string | undefined> => {
    setSending(true)
    setError(undefined)

    try {
      const reply = await live.submitCharacterChat(
        { requestKey: send.requestKey, text: send.text, conversation: send.conversation },
        { signal: ctx.signal },
      )

      // Answered: either recorded (main owns it) or refused before anything was recorded.
      pendingStore.set({ send: null })

      if (reply.result === "rejected") return reason(reply.reason)

      activeRequest = { id: reply.requestId, conversation: reply.conversation }
      setGenerating((current) => new Map(current).set(reply.requestId, reply.conversation))

      // A settled original outcome is durable; the page read shows it and no retry creates a new key.
      if (reply.result === "settled" && reply.status !== "complete" && reply.reason) setError(reason(reply.reason))

      coalesce()

      return reply.result === "joined" ? ctx.t("chat.joined") : undefined
    } catch {
      // The reply was lost or the window is closing. Main may have recorded it: keep the exact identity for a retry.
      return ctx.signal.aborted ? undefined : ctx.t("chat.lost")
    } finally {
      setSending(false)
    }
  }

  const send = async (text: string): Promise<string | undefined> => {
    const live = client()

    if (!live) return ctx.t("connection.unavailable")

    if (sending()) return ctx.t("chat.sending")

    if (text.trim().length === 0) return undefined

    const current = config()

    if (!current || current.providerID === "" || current.modelID === "")
      return ctx.t("character.reason.not-configured")

    let conversation = active()

    if (!conversation) {
      const created = await live.createCharacterConversation({}, { signal: ctx.signal })

      if (created.result !== "created") return reason(created.reason)
      conversation = created.conversation
      selection += 1
      setActive(conversation)
      setMessages([])
      setNext(undefined)

      if (mounts > 0) claim()
    }

    const pending: PendingCharacterSend = {
      requestKey: SubmissionKey.make(crypto.randomUUID()),
      text,
      conversation,
      revision: current.revision,
    }

    // Recorded before the call, so a crash or lost reply leaves the exact key, text and target to retry.
    pendingStore.set({ send: pending })

    return dispatch(live, pending)
  }

  return {
    connection,
    config,
    packs,
    pack,
    summaries,
    active,
    entries,
    hasEarlier: () => next() !== undefined,
    loadingEarlier,
    generating: () => [...generating().values()].includes(active() ?? ""),
    sending,
    pending: () => pendingStore.value.send ?? undefined,
    error,
    degraded,
    fresh,
    owned,
    mount,
    unmount,
    claim,
    release,
    send,
    async retry() {
      const live = client()
      const pending = pendingStore.value.send

      if (!live) return ctx.t("connection.unavailable")

      if (!pending) return undefined

      return dispatch(live, pending)
    },
    discard: () => pendingStore.set({ send: null }),
    async stop() {
      const live = client()
      const request = activeRequest

      if (!live || !request || request.conversation !== active()) return

      try {
        await live.cancelCharacterGeneration({ requestId: request.id }, { signal: ctx.signal })
      } catch {
        if (!ctx.signal.aborted) setError(ctx.t("chat.stopFailed"))
      }
    },
    async select(conversation) {
      const live = client()

      if (!live) return
      setError(undefined)

      try {
        const reply = await live.selectCharacterConversation({ conversation }, { signal: ctx.signal })

        if (reply.result === "rejected") {
          setError(reason(reply.reason))

          return
        }

        selection += 1
        resetView()
        setActive(conversation)
        setMessages([])
        await load(conversation, "replace")

        if (mounts > 0) claim()
      } catch {
        if (!ctx.signal.aborted) setError(ctx.t("chat.selectFailed"))
      }
    },
    async create() {
      const live = client()

      if (!live) return ctx.t("connection.unavailable")
      setError(undefined)

      try {
        const reply = await live.createCharacterConversation({}, { signal: ctx.signal })

        if (reply.result !== "created") return reason(reply.reason)
        selection += 1
        resetView()
        setActive(reply.conversation)
        setMessages([])
        setNext(undefined)
        void refresh()

        if (mounts > 0) claim()

        return undefined
      } catch {
        return ctx.signal.aborted ? undefined : ctx.t("chat.createFailed")
      }
    },
    async remove(conversation) {
      const live = client()

      if (!live) return ctx.t("connection.unavailable")
      setError(undefined)

      try {
        const reply = await live.deleteCharacterConversation({ conversation }, { signal: ctx.signal })

        if (reply.result === "rejected") return reason(reply.reason)

        if (conversation === active()) {
          resetView()
          setMessages([])
        }

        void refresh()

        return undefined
      } catch {
        return ctx.signal.aborted ? undefined : ctx.t("chat.deleteFailed")
      }
    },
    async earlier() {
      const live = client()
      const target = active()
      const before = next()

      if (!live || !target || !before || loadingEarlier()) return
      setLoadingEarlier(true)

      try {
        const epoch = reads
        const selected = selection

        const reply = await live.getCharacterConversation(
          { conversation: target, before },
          { signal: ctx.signal },
        )

        if (epoch !== reads || selected !== selection || active() !== target) return

        if (reply.result !== "available") {
          setError(reason(reply.reason))

          return
        }

        apply(reply.page.messages, "merge")
        setNext(reply.page.next)
        setDegraded(reply.degraded !== undefined)
      } catch {
        if (!ctx.signal.aborted) setError(ctx.t("chat.pageFailed"))
      } finally {
        if (!ctx.signal.aborted) setLoadingEarlier(false)
      }
    },
    clearFresh: () => setFresh(undefined),
    async setConfig(providerID, modelID) {
      const live = client()

      if (!live) return ctx.t("connection.unavailable")
      setError(undefined)

      try {
        const next = await live.setCharacterConfig({ providerID, modelID }, { signal: ctx.signal })

        if (next.revision >= (config()?.revision ?? 0)) setConfigValue(next)

        return undefined
      } catch {
        return ctx.signal.aborted ? undefined : ctx.t("settings.saveFailed")
      }
    },
    async selectPack(id, version) {
      const live = client()

      if (!live) return ctx.t("connection.unavailable")
      setError(undefined)

      try {
        const reply = await live.selectCharacterPack({ id, version }, { signal: ctx.signal })

        if (reply.result === "rejected") return ctx.t(`settings.pack.rejected.${reply.reason}`)
        setConfigValue(reply.config)
        setPacks(await live.listCharacterPacks({ signal: ctx.signal }))

        return undefined
      } catch {
        return ctx.signal.aborted ? undefined : ctx.t("settings.saveFailed")
      }
    },
    asset: (expression) => assets().get(assetKey(config(), expression))?.url,
    failed: (expression) => assets().get(assetKey(config(), expression))?.failed === true,
    ensureAsset(expression) {
      const live = client()
      const selected = config()

      if (!live || !selected) return
      const key = assetKey(selected, expression)

      if (assets().has(key) || assetsLoading.has(key)) return
      assetsLoading.add(key)

      void live
        .getCharacterAsset({ pack: selected.pack, expression }, { signal: ctx.signal })
        .then((reply) => {
          const asset: Asset =
            reply.result === "available"
              ? { url: `data:${reply.mimeType};base64,${reply.data}` }
              : { failed: true }

          setAssets((current) => {
            const next = new Map(current)
            next.set(key, asset)

            while (next.size > ASSETS) next.delete(next.keys().next().value ?? "")

            return next
          })
        })
        .catch(() => {
          if (ctx.signal.aborted) return
          setAssets((current) => new Map(current).set(key, { failed: true }))
        })
        .finally(() => assetsLoading.delete(key))
    },
    failAsset(expression) {
      const key = assetKey(config(), expression)
      setAssets((current) => new Map(current).set(key, { failed: true }))
    },
  }
}

const assetKey = (config: CharacterProviderConfig | undefined, expression: string) =>
  config ? `${config.pack.id}@${config.pack.version}:${expression}` : `none:${expression}`

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) => {
  const next = new Map(map)
  next.delete(key)

  return next
}

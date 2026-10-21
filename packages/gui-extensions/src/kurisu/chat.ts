import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { createKeyed, type SetupContext } from "../sdk"
import {
  SubmissionKey,
  type CharacterConversationSummary,
  type CharacterFailure,
  type CharacterMessage,
  type CharacterProviderConfig,
  type CharacterGenerationStatus,
  type CharacterRequestStatus,
  type ListCharacterPacksReply,
  type PendingCharacterSend,
  type RunId,
  type SubmissionId,
} from "./contract"
import type definition from "./index"
import type { Connection, DialogueEntry, DialogueSegment } from "./model"
import { pageWindow } from "./character/paging"
import { packOf, type Pack } from "./pack"

/** How many messages the window keeps in memory; earlier pages are re-fetched from main. */
const CACHE = 96

/** How many expression images one window caches. */
const ASSETS = 24

/** How long conversation-change notifications are coalesced before one bounded refresh, ms. */
const REFRESH_COALESCE = 40

/** How many settled request ids are remembered to stop a late page or reply reviving them. */
const SETTLED = 64

type Client = Extract<ReturnType<SetupContext<typeof definition>["uses"]["kurisu"]>, { status: "active" }>["value"]

type Asset = { readonly url?: string; readonly failed?: boolean }

type PageMode = "replace" | "prepend" | "newest"

type PresentedTarget = {
  readonly mode: "chat" | "agent"
  readonly run?: RunId
  readonly submission?: SubmissionId
}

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
  /** The reading window is detached from the newest page; `latest` returns to it. */
  readonly hasLatest: Accessor<boolean>
  /** The active conversation is generating. */
  readonly generating: Accessor<boolean>
  /** A deliberate send is awaiting its admission reply. */
  readonly sending: Accessor<boolean>
  /** The exact unresolved send main holds, kept for a retry. */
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
  /** Sets the typed foreground target (Chat or an exact Agent run/submission). */
  present(target: PresentedTarget): void
  /** Claims presentation for the mounted view, or refreshes its selected target. */
  claim(): void
  /** Withdraws presentation when the view hides. */
  release(): void
  /**
   * Sends text through main, recording the exact admission key first and creating a conversation when none exists.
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
  /** Returns to the newest page and follows new replies again. */
  latest(): Promise<void>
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

  const [config, storeConfig] = createSignal<CharacterProviderConfig>()
  const [packs, setPacks] = createSignal<ListCharacterPacksReply>()
  const [summaries, setSummaries] = createSignal<readonly CharacterConversationSummary[]>([])
  const [active, setActive] = createSignal<string>()
  const [messages, setMessages] = createSignal<readonly CharacterMessage[]>([])
  const [next, setNext] = createSignal<string>()
  const [loadingEarlier, setLoadingEarlier] = createSignal(false)
  const [hasLatest, setHasLatest] = createSignal(false)
  const [generating, setGenerating] = createSignal<ReadonlyMap<string, string>>(new Map())
  const [sending, setSending] = createSignal(false)
  const [pending, setPending] = createSignal<PendingCharacterSend>()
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
  // Expressions a portrait asked for before this window knew the selected pack; fetched once the configuration arrives.
  const deferredAssets = new Set<string>()

  // A portrait that mounts before the configuration loads asks once; its request is retried when the configuration
  // arrives. Called where the configuration is set, so the retry never depends on an effect re-running.
  const setConfigValue = (value: CharacterProviderConfig) => {
    storeConfig(value)
    const waiting = [...deferredAssets]
    deferredAssets.clear()
    waiting.forEach((expression) => ensureAsset(expression))
  }

  /** A dialogue event that arrived before the page read could show its message. */
  const completed = new Map<string, NonNullable<CharacterMessage["segments"]>>()
  /** Requests whose durable outcome already arrived; a late page or admission reply never revives them. */
  const settled = new Map<string, CharacterRequestStatus>()
  let freshRequest: string | undefined
  let activeRequest: { readonly id: string; readonly conversation: string } | undefined
  /** A local synchronous guard acquired before the first await of a send. */
  let dispatching = false
  /** The typed foreground target this window last presented. */
  let presented: PresentedTarget = { mode: "chat" }
  /** The presentation generation this window last observed; an older claim reply cannot restore ownership. */
  let presentationGeneration = 0
  /** Local order of claim calls, so a late reply for an older claim is ignored. */
  let claims = 0

  const client = (): Client | undefined => {
    const live = kurisu()

    return live.status === "active" ? live.value : undefined
  }

  /** The active provider generation; a reply from an older one never mutates current view state. */
  const providerGeneration = () => {
    const live = kurisu()

    return live.status === "active" ? live.generation : -1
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

    const serial = ++claims

    void live
      .claimCharacterPresentation(
        {
          view: viewID,
          mode: presented.mode,
          conversation: presented.mode === "chat" ? active() : undefined,
          run: presented.mode === "agent" ? presented.run : undefined,
          submission: presented.mode === "agent" ? presented.submission : undefined,
          visible: visible(),
        },
        { signal: ctx.signal },
      )
      .then((value) => {
        if (serial !== claims || value.generation < presentationGeneration) return
        presentationGeneration = value.generation
        setOwned(value.owner === viewID)
      })
      .catch(() => setOwned(false))
  }

  const release = () => {
    const live = client()

    claims += 1
    setOwned(false)

    if (live)
      void live.releaseCharacterPresentation({ view: viewID }, { signal: ctx.signal }).catch(() => undefined)
  }

  const present = (target: PresentedTarget) => {
    if (
      presented.mode === target.mode &&
      presented.run === target.run &&
      presented.submission === target.submission
    )
      return

    presented = target

    if (mounts > 0) claim()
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

    if (refreshTimer !== undefined) clearTimeout(refreshTimer)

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

  let entryCache = new Map<string, DialogueEntry>()

  const entries = createMemo(() => {
    const selected = config()
    const names = packs()?.packs ?? []
    const next = new Map<string, DialogueEntry>()

    const stable = (entry: DialogueEntry) => {
      const previous = entryCache.get(entry.id)
      const value = previous && sameEntry(previous, entry) ? previous : entry
      next.set(entry.id, value)

      return value
    }

    const result = messages().flatMap((message): DialogueEntry[] => {
      if (message.role === "user") return [stable({ kind: "user", id: message.id, text: message.text ?? "" })]

      if (message.status === "pending") return []

      if (message.status === "failed" || message.status === "cancelled" || message.status === "interrupted")
        return [stable({ kind: "notice", id: message.id, failure: message.status, reason: message.reason })]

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

        return [
          stable({
            kind: "character" as const,
            id: message.id,
            segments: message.segments.map((segment) => ({
              id: segment.id,
              text: segment.text,
              expression: segment.expression,
            })),
            current,
            name: summary?.name,
          }),
        ]
      }

      // Legacy B1 text is historical plain text, never replayed as validated dialogue.
      if (message.text)
        return [
          stable({
            kind: "character",
            id: message.id,
            segments: [{ id: `${message.id}_legacy`, text: message.text, expression: pack().fallback }],
            legacy: true,
            current: false,
          }),
        ]

      return []
    })

    entryCache = next

    return result
  })

  const rememberSettled = (requestId: string, status: CharacterRequestStatus) => {
    settled.set(requestId, status)

    if (settled.size > SETTLED) {
      const oldest = settled.keys().next().value

      if (oldest !== undefined) settled.delete(oldest)
    }
  }

  /**
   * Reconciles request activity from an authoritative page. A terminal outcome always wins over a stale page or a
   * late admission reply, and the newest pending message is the exact Stop target after a reconnect.
   */
  const reconcile = (conversation: string, page: readonly CharacterMessage[]) => {
    const pendingRequests = page.flatMap((message) =>
      message.role === "character" && message.status === "pending" && message.requestId ? [message.requestId] : [],
    )

    const live = pendingRequests.filter((requestId) => !settled.has(requestId))

    setGenerating((current) => {
      const merged = new Map(current)

      for (const [requestId, owner] of merged) if (owner === conversation && !live.includes(requestId)) merged.delete(requestId)

      for (const requestId of live) merged.set(requestId, conversation)

      return merged
    })

    const newest = page.findLast(
      (message) => message.role === "character" && message.status === "pending" && message.requestId,
    )

    if (newest?.requestId) activeRequest = { id: newest.requestId, conversation }
    else if (activeRequest?.conversation === conversation) activeRequest = undefined
  }

  const resolve = (page: readonly CharacterMessage[]) =>
    page.map((message) => {
      if (message.role !== "character" || !message.requestId) return message

      if (message.status === "pending") {
        if (!settled.has(message.requestId)) return message

        return { ...message, status: settled.get(message.requestId) ?? "interrupted" }
      }

      const done = completed.get(message.requestId)

      return done ? { ...message, status: "complete" as const, segments: done } : message
    })

  /**
   * Applies one page in its own direction. Older pages prepend; the newest page merges in canonical order and updates
   * known ids without reordering. Each direction evicts the opposite edge, and the paging cursor belongs to the
   * retained window rather than being reset to the newest page's cursor.
   */
  const apply = (conversation: string, page: readonly CharacterMessage[], mode: PageMode, cursor: string | undefined) => {
    const resolved = resolve(page)

    const window = pageWindow({
      current: messages(),
      page: resolved,
      mode,
      cursor,
      next: next(),
      detached: hasLatest(),
      cache: CACHE,
    })

    setMessages(window.messages)
    setNext(window.next)
    setHasLatest(window.detached)
    reconcile(conversation, resolved)

    // A reply that completed before its page was readable is fresh only now, and only once.
    if (freshRequest) {
      const message = resolved.find((item) => item.role === "character" && item.requestId === freshRequest)

      if (message) {
        setFresh(message.id)
        freshRequest = undefined
      }
    }
  }

  const resetView = () => {
    completed.clear()
    freshRequest = undefined
    setFresh(undefined)
  }

  const load = async (target: string | undefined, mode: PageMode) => {
    const live = client()

    if (!live) return
    const epoch = reads
    const selected = selection

    if (!target) {
      setMessages([])
      setNext(undefined)
      setHasLatest(false)

      return
    }

    const reply = await live.getCharacterConversation({ conversation: target }, { signal: ctx.signal })

    if (epoch !== reads || selected !== selection || active() !== target) return

    if (reply.result !== "available") {
      setError(reason(reply.reason))

      return
    }

    apply(target, reply.page.messages, mode, reply.page.next)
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
      reconcileSummaries(list.conversations)

      const target = list.activeConversationId
      const switched = target !== active()
      setActive(target)

      if (switched)
        await load(target, "replace")
      else if (target && !hasLatest())
        await load(target, "newest")

      if (switched && mounts > 0) claim()
    } finally {
      refreshing = false

      if (again) {
        again = false
        void refresh()
      }
    }
  }

  /** A summary's `pending` is authoritative for request activity even when no page carries the request any more. */
  const reconcileSummaries = (list: readonly CharacterConversationSummary[]) => {
    const idle = new Set(list.flatMap((item) => (item.pending ? [] : [item.id])))

    if (idle.size === 0) return

    setGenerating((current) => {
      const merged = new Map(current)

      for (const [requestId, conversation] of merged) if (idle.has(conversation)) merged.delete(requestId)

      return merged
    })
  }

  const coalesce = () => {
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
    }, REFRESH_COALESCE)
  }

  const recoverPending = async (live: Client) => {
    try {
      const value = await live.getCharacterPendingSend({ signal: ctx.signal })
      setPending(value ?? undefined)

      return value ?? undefined
    } catch {
      return pending()
    }
  }

  const hydrate = async (live: Client) => {
    const epoch = ++reads
    const selected = selection

    // A new provider generation invalidates local request activity; authoritative pages and summaries restore it.
    setGenerating(new Map())
    settled.clear()
    activeRequest = undefined

    // Subscribe first so a change arriving during these reads is not lost.
    const [cfg, listing, list, unresolved] = await Promise.all([
      live.getCharacterConfig({ signal: ctx.signal }),
      live.listCharacterPacks({ signal: ctx.signal }),
      live.listCharacterConversations({ signal: ctx.signal }),
      live.getCharacterPendingSend({ signal: ctx.signal }).catch(() => null),
    ])

    if (epoch !== reads || selected !== selection) return

    const before = config()

    if (before === undefined || cfg.revision >= before.revision) setConfigValue(cfg)
    setPacks(listing)
    setPending(unresolved ?? undefined)

    if (list.result !== "available") {
      setError(reason(list.reason))

      return
    }

    setSummaries(list.conversations)
    setDegraded(list.degraded !== undefined)
    reconcileSummaries(list.conversations)
    setActive(list.activeConversationId)

    if (mounts > 0) claim()
    await load(list.activeConversationId, "replace")
  }

  // One subscription per active main generation; hydration reruns when the coordinator reconnects.
  createKeyed(kurisu, (live) => {
    // A new provider generation invalidates reads from the old one.
    reads += 1
    dispatching = false
    setSending(false)
    setError(undefined)

    if (mounts > 0) claim()
    void hydrate(live)

    const remove = [
      live.on("characterConfigChanged", (changed) => {
        // A configuration change invalidates reads from the previous revision immediately, not only on the next event.
        reads += 1
        selection += 1

        const before = config()

        if (before === undefined || changed.revision >= before.revision) setConfigValue(changed)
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
            setHasLatest(false)
          }
        }

        if (change.reason === "deleted") {
          // Invalidate every in-flight page read so a deleted conversation cannot be reinserted by a late answer.
          selection += 1

          if (change.conversation === active()) {
            resetView()
            setMessages([])
            setNext(undefined)
            setHasLatest(false)
          }
        }

        coalesce()
      }),
      live.on("characterDialogue", (event) => {
        if (event.conversation !== active()) return
        completed.set(event.requestId, event.dialogue.segments)
        rememberSettled(event.requestId, "complete")
        freshRequest = event.requestId
        setGenerating((current) => without(current, event.requestId))
        coalesce()
      }),
      live.on("characterGenerationChanged", (event) => {
        if (event.status === "generating") {
          if (settled.has(event.requestId)) return

          if (!generating().has(event.requestId))
            setGenerating((current) => new Map(current).set(event.requestId, event.conversation))

          if (event.conversation === active()) activeRequest = { id: event.requestId, conversation: event.conversation }

          return
        }

        rememberSettled(event.requestId, statusOf(event.status))
        setGenerating((current) => without(current, event.requestId))

        if (activeRequest?.id === event.requestId) activeRequest = undefined

        if (event.conversation === active()) coalesce()
      }),
      live.on("characterPresentationChanged", (value) => {
        if (value.generation < presentationGeneration) return
        presentationGeneration = value.generation
        setOwned(value.owner === viewID)
      }),
    ]

    onCleanup(() => remove.forEach((off) => off()))
  })

  const confirm = async (live: Client, requestKey: SubmissionKey) => {
    if (pending()?.requestKey !== requestKey) return
    setPending(undefined)
    await live.confirmCharacterSend({ requestKey }, { signal: ctx.signal }).catch(() => undefined)
  }

  const dispatch = async (live: Client, send: PendingCharacterSend): Promise<string | undefined> => {
    const epoch = providerGeneration()

    setSending(true)
    setError(undefined)

    try {
      const reply = await live.submitCharacterChat(
        { requestKey: send.requestKey, text: send.text, conversation: send.conversation },
        { signal: ctx.signal },
      )

      // A reply from a departed provider generation never mutates the current view state; hydration restores it.
      if (epoch !== providerGeneration()) return undefined

      // Answered: main owns either a recorded request or a refusal. Clear only this key's pending record.
      await confirm(live, send.requestKey)

      if (reply.result === "rejected") return reason(reply.reason)

      if (reply.result === "settled") {
        rememberSettled(reply.requestId, reply.status)
        setGenerating((current) => without(current, reply.requestId))

        if (reply.status !== "complete" && reply.reason) setError(reason(reply.reason))

        coalesce()

        return undefined
      }

      // Terminal evidence always beats a later admission reply: a completed request is never generating again.
      if (settled.has(reply.requestId)) {
        setGenerating((current) => without(current, reply.requestId))
        coalesce()

        return reply.result === "joined" ? ctx.t("chat.joined") : undefined
      }

      activeRequest = { id: reply.requestId, conversation: reply.conversation }
      setGenerating((current) => new Map(current).set(reply.requestId, reply.conversation))
      coalesce()

      return reply.result === "joined" ? ctx.t("chat.joined") : undefined
    } catch {
      if (epoch !== providerGeneration()) return undefined

      // The reply was lost or the window is closing. Main may have recorded it: recover its exact identity for a retry.
      if (!ctx.signal.aborted) await recoverPending(live)

      return ctx.signal.aborted ? undefined : ctx.t("chat.lost")
    } finally {
      if (epoch === providerGeneration()) setSending(false)
    }
  }

  const ensureAsset = (expression: string) => {
    const live = client()
    const selected = config()

    if (!live || !selected) {
      deferredAssets.add(expression)

      return
    }

    const key = assetKey(selected, expression)

    if (assets().has(key) || assetsLoading.has(key)) return
    assetsLoading.add(key)

    void live
      .getCharacterAsset({ pack: selected.pack, expression }, { signal: ctx.signal })
      .then((reply) => {
        const asset: Asset =
          reply.result === "available" ? { url: `data:${reply.mimeType};base64,${reply.data}` } : { failed: true }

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
    hasLatest,
    generating: () => [...generating().values()].includes(active() ?? ""),
    sending,
    pending,
    error,
    degraded,
    fresh,
    owned,
    mount,
    unmount,
    present,
    claim,
    release,
    async send(text) {
      const live = client()

      if (!live) return ctx.t("connection.unavailable")

      // The guard is local and synchronous: concurrent sends cannot both pass before the first await.
      if (dispatching || sending()) return ctx.t("chat.sending")

      // An unresolved admission keeps its exact key until the user retries or discards it.
      if (pending()) return ctx.t("chat.unresolved")

      if (text.trim().length === 0) return undefined

      const current = config()

      if (!current || current.providerID === "" || current.modelID === "")
        return ctx.t("character.reason.not-configured")

      dispatching = true
      setSending(true)

      const epoch = providerGeneration()

      try {
        const reply = await live.beginCharacterSend({ text }, { signal: ctx.signal })

        if (epoch !== providerGeneration()) return undefined

        if (reply.result === "rejected") return reason(reply.reason)

        setPending(reply.send)

        if (reply.result === "pending") return ctx.t("chat.unresolved")

        if (reply.send.conversation && reply.send.conversation !== active()) {
          selection += 1
          resetView()
          setActive(reply.send.conversation)
          setMessages([])
          setNext(undefined)
          setHasLatest(false)

          if (mounts > 0) claim()
        }

        return dispatch(live, reply.send)
      } catch {
        if (epoch !== providerGeneration()) return undefined

        if (!ctx.signal.aborted) await recoverPending(live)

        return ctx.signal.aborted ? undefined : ctx.t("chat.lost")
      } finally {
        dispatching = false

        if (epoch === providerGeneration()) setSending(false)
      }
    },
    async retry() {
      const live = client()
      const send = pending()

      if (!live) return ctx.t("connection.unavailable")

      if (!send || dispatching) return undefined
      dispatching = true

      try {
        return await dispatch(live, send)
      } finally {
        dispatching = false
      }
    },
    discard() {
      const live = client()
      const send = pending()

      if (!send) return

      setPending(undefined)

      if (live) void live.abandonCharacterSend({ requestKey: send.requestKey }, { signal: ctx.signal }).catch(() => undefined)
    },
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
        setNext(undefined)
        setHasLatest(false)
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
        setHasLatest(false)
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

        const reply = await live.getCharacterConversation({ conversation: target, before }, { signal: ctx.signal })

        if (epoch !== reads || selected !== selection || active() !== target) return

        if (reply.result !== "available") {
          setError(reason(reply.reason))

          return
        }

        apply(target, reply.page.messages, "prepend", reply.page.next)
        setDegraded(reply.degraded !== undefined)
      } catch {
        if (!ctx.signal.aborted) setError(ctx.t("chat.pageFailed"))
      } finally {
        if (!ctx.signal.aborted) setLoadingEarlier(false)
      }
    },
    async latest() {
      setHasLatest(false)
      await load(active(), "replace")
    },
    clearFresh: () => setFresh(undefined),
    async setConfig(providerID, modelID) {
      const live = client()

      if (!live) return ctx.t("connection.unavailable")
      setError(undefined)

      try {
        const changed = await live.setCharacterConfig({ providerID, modelID }, { signal: ctx.signal })

        if (changed.revision >= (config()?.revision ?? 0)) setConfigValue(changed)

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
    ensureAsset,
    failAsset(expression) {
      const key = assetKey(config(), expression)
      setAssets((current) => new Map(current).set(key, { failed: true }))
    },
  }
}

const statusOf = (status: CharacterGenerationStatus): CharacterRequestStatus => {
  switch (status) {
    case "generating":
      return "pending"
    case "ready":
      return "complete"
    case "cancelled":
      return "cancelled"
    case "interrupted":
      return "interrupted"
    case "failed":
    case "unavailable":
      return "failed"
  }
}

const sameSegments = (left: readonly DialogueSegment[], right: readonly DialogueSegment[]) =>
  left.length === right.length &&
  left.every((segment, index) => {
    const other = right[index]

    return (
      other !== undefined &&
      segment.id === other.id &&
      segment.text === other.text &&
      segment.expression === other.expression
    )
  })

/**
 * Whether two entries render identically, so a periodic refresh can reuse the previous object. Solid keys its list by
 * object identity: rebuilding an unchanged entry would remount the reveal and replay cues that were already consumed.
 */
const sameEntry = (left: DialogueEntry, right: DialogueEntry) => {
  if (left.kind !== right.kind || left.id !== right.id) return false

  if (left.kind === "user" && right.kind === "user") return left.text === right.text

  if (left.kind === "notice" && right.kind === "notice")
    return left.failure === right.failure && left.reason === right.reason

  if (left.kind === "character" && right.kind === "character")
    return (
      left.legacy === right.legacy &&
      left.current === right.current &&
      left.name === right.name &&
      sameSegments(left.segments, right.segments)
    )

  return false
}

const assetKey = (config: CharacterProviderConfig | undefined, expression: string) =>
  config ? `${config.pack.id}@${config.pack.version}:${expression}` : `none:${expression}`

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) => {
  const next = new Map(map)
  next.delete(key)

  return next
}

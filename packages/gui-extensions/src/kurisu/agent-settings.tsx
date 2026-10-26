import { Button } from "@opencode/ui/button"
import { Schema } from "effect"
import { createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { createKeyed, createLatest, useExtension } from "../sdk"
import { readAgentPreferences } from "./agent-preference-reader"
import { AgentPreferences } from "./contract"
import { CharacterModelSelect } from "./character-model"
import type definition from "./index"

/** Independent companion settings, backed by main's revisioned future-task preferences. */
export default function AgentSettings() {
  const ctx = useExtension<typeof definition>()
  const preferences = readAgentPreferences(ctx)
  const [draft, setDraft] = createSignal<typeof AgentPreferences.Encoded>()
  const [notice, setNotice] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)
  const [characterSaving, setCharacterSaving] = createSignal(false)
  const [characterRevision, setCharacterRevision] = createSignal(0)
  const selected = () => draft() ?? preferences.latest ?? undefined

  const client = () => {
    const live = ctx.uses.kurisu()

    return live.status === "active" ? live.value : undefined
  }

  const source = createMemo(
    () => {
      const current = client()
      const value = selected()

      return current && value ? { client: current, workspace: value.workspace } : undefined
    },
    undefined,
    { equals: (a, b) => a?.client === b?.client && a?.workspace === b?.workspace },
  )

  const choices = createLatest(source, (value, signal) =>
    value.client.listAgentChoices({ workspace: value.workspace }, { signal }),
  )

  const listed = () => (choices.latest?.result === "listed" ? choices.latest.choices : undefined)

  const characterSource = createMemo(
    () => {
      const current = client()

      return listed() && current ? { client: current, revision: characterRevision() } : undefined
    },
    undefined,
    { equals: (a, b) => a?.client === b?.client && a?.revision === b?.revision },
  )

  const characterConfig = createLatest(characterSource, (value, signal) => value.client.getCharacterConfig({ signal }))

  const characterModels = createLatest(characterSource, (value, signal) => value.client.listCharacterModels({ signal }))

  // The companion and the full settings page edit the same character selection.
  createKeyed(client, (current) => {
    onCleanup(current.on("characterConfigChanged", () => setCharacterRevision((revision) => revision + 1)))
  })

  const saveCharacter = async (providerID: string, modelID: string) => {
    const current = client()

    if (!current || characterSaving()) return
    setCharacterSaving(true)
    setNotice(undefined)

    const reply = await current
      .setCharacterConfig({ providerID, modelID }, { signal: ctx.signal })
      .catch(() => undefined)

    if (ctx.signal.aborted) return
    setCharacterSaving(false)
    setNotice(ctx.t(reply ? "settings.character.saved" : "settings.saveFailed"))
  }

  const chosenModel = () => selected()?.model
  const models = () => listed()?.models ?? []

  const variants = () =>
    models().find((model) => model.providerID === chosenModel()?.providerID && model.id === chosenModel()?.id)
      ?.variants ?? []

  const field =
    "w-72 max-w-full rounded border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"

  const edit = (patch: Partial<typeof AgentPreferences.Encoded>) => {
    const value = selected()

    if (value) setDraft({ ...value, ...patch })
    setNotice(undefined)
  }

  const chooseFolder = async () => {
    const current = client()

    if (!current) return
    const folder = await current.chooseWorkspaceFolder({ signal: ctx.signal }).catch(() => undefined)

    if (ctx.signal.aborted) return

    if (folder) edit({ workspace: folder, agent: undefined, model: undefined })
  }

  const save = async () => {
    const current = client()
    const value = selected()

    if (!current || !value || saving()) return
    setSaving(true)

    const reply = await current
      .setAgentPreferences(
        Schema.decodeUnknownSync(AgentPreferences)(
          Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)),
        ),
        { signal: ctx.signal },
      )
      .catch(() => undefined)

    if (ctx.signal.aborted) return
    setSaving(false)

    if (!reply) return void setNotice(ctx.t("settings.saveFailed"))

    if (reply.result === "rejected") return void setNotice(ctx.t(`agent.settings.rejected.${reply.reason}`))
    setDraft(reply.preferences)
    setNotice(ctx.t("agent.settings.saved"))
  }

  const hide = () =>
    void client()
      ?.closeAgentSettings()
      .catch(() => undefined)

  // The Hide button promises Esc; a select's own Esc (closing its list) never reaches here.
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) hide()
  }

  document.addEventListener("keydown", onKey)
  onCleanup(() => document.removeEventListener("keydown", onKey))

  return (
    <div class="flex h-screen flex-col bg-v2-background-bg-base text-v2-text-text-base">
      <header class="kurisu-drag flex shrink-0 items-center border-b border-v2-border-border-base p-4">
        <h2 class="text-16-medium">{ctx.t("agent.settings.heading")}</h2>
        <Button class="ml-auto" variant="ghost" onClick={hide}>
          {ctx.t("companion.launcher.close")}
        </Button>
      </header>
      <main class="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
        <p class="text-12-regular text-v2-text-text-muted">{ctx.t("agent.settings.description")}</p>
        <Show when={preferences.latest === null || preferences.error}>
          <p role="alert">{ctx.t("agent.settings.rejected.store-unreadable")}</p>
        </Show>
        <Show when={choices.latest?.result === "rejected"}>
          <p role="alert">{ctx.t("agent.settings.choicesFailed")}</p>
        </Show>
        <fieldset disabled={saving() || !selected() || !client()} class="flex flex-col gap-4">
          <Row title={ctx.t("agent.settings.workspace")}>
            <select
              class={field}
              aria-label={ctx.t("agent.settings.workspace")}
              onChange={(event) =>
                edit({ workspace: event.currentTarget.value || undefined, agent: undefined, model: undefined })
              }
            >
              <option value="" selected={!selected()?.workspace}>
                {ctx.t("agent.settings.default")}
              </option>
              <Show
                when={
                  selected()?.workspace &&
                  !listed()?.projects.some((project) => project.directory === selected()?.workspace)
                }
              >
                <option value={selected()?.workspace} selected>
                  {selected()?.workspace}
                </option>
              </Show>
              <For each={listed()?.projects ?? []}>
                {(project) => (
                  <option value={project.directory} selected={project.directory === selected()?.workspace}>
                    {project.name}
                  </option>
                )}
              </For>
            </select>
            <span class="text-11-regular text-v2-text-text-muted">{listed()?.workspace}</span>
            <Button size="small" variant="ghost" onClick={() => void chooseFolder()}>
              {ctx.t("agent.settings.folder")}
            </Button>
          </Row>
          <Row title={ctx.t("agent.settings.target")}>
            <select
              class={field}
              aria-label={ctx.t("agent.settings.target")}
              onChange={(event) => edit({ target: event.currentTarget.value === "new" ? "new" : "continue" })}
            >
              <option value="continue" selected={selected()?.target === "continue"}>
                {ctx.t("agent.continue")}
              </option>
              <option value="new" selected={selected()?.target === "new"}>
                {ctx.t("agent.new")}
              </option>
            </select>
          </Row>
          <Row title={ctx.t("agent.settings.agent")}>
            <select
              class={field}
              aria-label={ctx.t("agent.settings.agent")}
              onChange={(event) => edit({ agent: event.currentTarget.value || undefined })}
            >
              <option value="" selected={!selected()?.agent}>
                {ctx.t("agent.settings.default")}: {listed()?.defaults.agent}
              </option>
              <For each={listed()?.agents ?? []}>
                {(agent) => (
                  <option value={agent.id} selected={agent.id === selected()?.agent}>
                    {agent.name}
                  </option>
                )}
              </For>
            </select>
          </Row>
          <Row title={ctx.t("agent.settings.model")}>
            <select
              class={field}
              aria-label={ctx.t("agent.settings.model")}
              onChange={(event) => {
                const model = event.currentTarget.value === "" ? undefined : models()[Number(event.currentTarget.value)]

                edit({ model: model ? { providerID: model.providerID, id: model.id } : undefined })
              }}
            >
              <option value="" selected={!chosenModel()}>
                {ctx.t("agent.settings.default")}: {listed()?.defaults.model?.id}
              </option>
              <For each={models()}>
                {(model, index) => (
                  <option
                    value={index()}
                    selected={model.providerID === chosenModel()?.providerID && model.id === chosenModel()?.id}
                  >
                    {model.name} · {model.providerID}
                  </option>
                )}
              </For>
            </select>
          </Row>
          <Row title={ctx.t("agent.settings.characterModel")}>
            <CharacterModelSelect
              class={field}
              label={ctx.t("agent.settings.characterModel")}
              config={characterConfig.latest}
              models={characterModels.latest?.result === "listed" ? characterModels.latest.models : undefined}
              disabled={characterSaving() || !client()}
              onChange={(providerID, modelID) => void saveCharacter(providerID, modelID)}
            />
            <span class="max-w-72 text-11-regular text-v2-text-text-muted">
              {ctx.t("agent.settings.characterModel.description")}
            </span>
            <Show
              when={characterModels.latest?.result === "unavailable" || characterModels.error || characterConfig.error}
            >
              <span role="alert">{ctx.t("settings.character.unavailable")}</span>
            </Show>
          </Row>
          <Row title={ctx.t("agent.settings.variant")}>
            <select
              class={field}
              aria-label={ctx.t("agent.settings.variant")}
              disabled={!chosenModel()}
              onChange={(event) => {
                const model = chosenModel()

                if (model)
                  edit({
                    model: event.currentTarget.value
                      ? { ...model, variant: event.currentTarget.value }
                      : { providerID: model.providerID, id: model.id },
                  })
              }}
            >
              <option value="" selected={!chosenModel()?.variant}>
                {ctx.t("agent.settings.default")}
              </option>
              <For each={variants()}>
                {(variant) => (
                  <option value={variant} selected={variant === chosenModel()?.variant}>
                    {variant}
                  </option>
                )}
              </For>
            </select>
          </Row>
          <Row title={ctx.t("agent.settings.permissions")}>
            <select
              class={field}
              aria-label={ctx.t("agent.settings.permissions")}
              onChange={(event) => edit({ permissions: event.currentTarget.value === "project" ? "project" : "ask" })}
            >
              <option value="ask" selected={selected()?.permissions === "ask"}>
                {ctx.t("agent.settings.permissions.ask")}
              </option>
              <option value="project" selected={selected()?.permissions === "project"}>
                {ctx.t("agent.settings.permissions.project")}
              </option>
            </select>
          </Row>
          <div class="flex gap-2">
            <Button variant="neutral" onClick={() => void save()}>
              {ctx.t("agent.settings.save")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(undefined)
                setNotice(undefined)
              }}
            >
              {ctx.t("agent.settings.reset")}
            </Button>
          </div>
        </fieldset>
        <Show when={notice()}>
          {(message) => (
            <p role="status" class="text-12-regular">
              {message()}
            </p>
          )}
        </Show>
        <Button
          variant="ghost"
          onClick={() => {
            const live = ctx.uses.companion()

            if (live.status === "active")
              void live.value.openSettings().catch(() => setNotice(ctx.t("settings.saveFailed")))
          }}
        >
          {ctx.t("agent.settings.opencode")}
        </Button>
      </main>
    </div>
  )
}

function Row(props: { title: string; children: JSX.Element }) {
  return (
    <div class="flex flex-wrap items-start justify-between gap-3 border-b border-v2-border-border-base pb-3">
      <span class="text-12-medium">{props.title}</span>
      <div class="flex flex-col items-start gap-1">{props.children}</div>
    </div>
  )
}

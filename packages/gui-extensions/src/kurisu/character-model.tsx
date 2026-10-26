import { For, Show } from "solid-js"
import { useExtension } from "../sdk"
import type { CharacterModelOption, CharacterProviderConfig } from "./contract"
import type definition from "./index"

const separator = "\u0000"

/** The character model selector shared by the companion and the full settings page. */
export function CharacterModelSelect(props: {
  config: CharacterProviderConfig | undefined
  models: readonly CharacterModelOption[] | undefined
  disabled: boolean
  label: string
  class: string
  onChange(providerID: string, modelID: string): void
}) {
  const ctx = useExtension<typeof definition>()

  const selected = (model: CharacterModelOption) =>
    model.providerID === props.config?.providerID && model.modelID === props.config?.modelID

  const missing = () => (props.config?.providerID && !props.models?.some(selected) ? props.config : undefined)

  return (
    <select
      class={props.class}
      aria-label={props.label}
      disabled={props.disabled || props.models === undefined || props.config === undefined}
      onChange={(event) => {
        const [providerID, modelID] = event.currentTarget.value.split(separator)

        if (providerID && modelID) props.onChange(providerID, modelID)
      }}
    >
      <Show when={!props.config?.providerID}>
        <option value="" selected>
          {ctx.t("settings.character.model.choose")}
        </option>
      </Show>
      <Show when={missing()}>
        {(current) => (
          <option value="" selected>
            {ctx.t("settings.character.model.missing", { model: current().modelID, provider: current().providerID })}
          </option>
        )}
      </Show>
      <For each={props.models ?? []}>
        {(model) => (
          <option value={`${model.providerID}${separator}${model.modelID}`} selected={selected(model)}>
            {model.name || model.modelID} · {model.providerID}
          </option>
        )}
      </For>
    </select>
  )
}

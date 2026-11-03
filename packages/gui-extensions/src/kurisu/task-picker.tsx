import { Select } from "@opencode/ui/select"
import type { Accessor } from "solid-js"
import { createMemo } from "solid-js"
import { useExtension } from "../sdk"
import type definition from "./index"
import type { RunId } from "./contract"
import type { TaskEntry } from "./tasks"

/** The picker's first choice follows the newest task; the others pin one. */
type Choice = { readonly kind: "follow" } | { readonly kind: "task"; readonly entry: TaskEntry }

const follow: Choice = { kind: "follow" }

// The project's folder name, from a Windows or POSIX path.
const folder = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

/**
 * Picks which task this window shows: the newest (followed, the default) or one of the recent tasks, each named by when
 * it was created, its project folder and its status.
 */
export function TaskPicker(props: {
  tasks: Accessor<readonly TaskEntry[]>
  selected: RunId | undefined
  following: boolean
  onPick(run: RunId): void
  onFollow(): void
}) {
  const ctx = useExtension<typeof definition>()
  const time = (at: number) => new Date(at).toLocaleString(ctx.locale.locale(), { dateStyle: "short", timeStyle: "short" })

  const options = createMemo((): Choice[] => [follow, ...props.tasks().map((entry): Choice => ({ kind: "task", entry }))])

  const current = () =>
    props.following ? follow : options().find((choice) => choice.kind === "task" && choice.entry.run === props.selected)

  const label = (choice: Choice) => {
    if (choice.kind === "follow") return ctx.t("tasks.follow")
    const { entry } = choice

    return [
      time(entry.created),
      entry.workspace ? folder(entry.workspace) : undefined,
      entry.status ? ctx.t(`run.status.${entry.status}`) : undefined,
    ]
      .filter((part) => part !== undefined)
      .join(" · ")
  }

  return (
    <div class="mx-4 mt-3 flex shrink-0 items-center gap-2" data-component="kurisu-task-picker">
      <span class="text-12-regular text-v2-text-text-muted">{ctx.t("tasks.label")}</span>
      <Select
        options={options()}
        current={current()}
        value={(choice) => (choice.kind === "follow" ? "follow" : choice.entry.run)}
        label={label}
        placement="bottom-start"
        gutter={6}
        aria-label={ctx.t("tasks.label")}
        onSelect={(choice) => {
          if (!choice) return

          if (choice.kind === "follow") props.onFollow()
          else props.onPick(choice.entry.run)
        }}
      />
    </div>
  )
}

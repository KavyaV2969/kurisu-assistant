import { lazy, Suspense } from "solid-js"
import { Panel, type PanelTab, type Setup } from "../sdk"
import type definition from "./index"

const setup: Setup<typeof definition> = (ctx) => {
  const View = lazy(() => import("./view"))

  // One stable pinned tab, so the host never remounts its trigger.
  const tabs: readonly PanelTab[] = [
    {
      id: "main",
      get title() {
        return ctx.t("title")
      },
      pinned: true,
    },
  ]

  ctx.add(Panel, {
    id: "main",
    region: "side",
    list: () => tabs,
    render: () => (
      <Suspense>
        <View />
      </Suspense>
    ),
  })
}

export default setup

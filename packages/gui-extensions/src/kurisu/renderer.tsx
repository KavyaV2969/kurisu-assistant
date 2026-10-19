import { lazy, Suspense } from "solid-js"
import { Panel, type PanelTab, type Setup } from "../sdk"
import { install } from "./harness"
import type definition from "./index"

const setup: Setup<typeof definition> = (ctx) => {
  const View = lazy(() => import("./view"))

  // Development builds only (production bundles drop it): the bridge acceptance harness, see harness.ts.
  if (import.meta.env.DEV) install(ctx.uses.kurisu, ctx.signal)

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

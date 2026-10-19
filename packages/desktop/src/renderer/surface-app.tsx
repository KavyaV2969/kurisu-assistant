/// <reference path="./env.d.ts" />

import { AppBaseProviders, ExtensionSurface, PlatformProvider } from "@opencode/app/desktop"
import { createResource, Show } from "solid-js"
import type { ElectronAPI } from "./api-types"
import { createDesktopPlatform } from "./platform"
import { preloadStoredLocale } from "./startup/locale"

/**
 * A surface window's renderer (gui-extensions `Surfaces`): the base providers, which mount the extension host, and
 * the one extension `Surface` the window was opened for. No app shell, router, onboarding or splash; the document
 * background is transparent so a transparent window shows only what the surface draws.
 */
export function DesktopSurfaceApp(props: {
  api: ElectronAPI
  version: string
  surface: { readonly extension: string; readonly id: string }
}) {
  const platform = createDesktopPlatform(props.api, { id: props.api.getWindowID(), version: props.version })
  const [locale] = createResource(() => preloadStoredLocale(platform))

  document.documentElement.dataset.surface = ""

  return (
    <PlatformProvider value={platform}>
      <Show when={!locale.loading}>
        <AppBaseProviders locale={locale.latest}>
          <ExtensionSurface extension={props.surface.extension} id={props.surface.id} />
        </AppBaseProviders>
      </Show>
    </PlatformProvider>
  )
}

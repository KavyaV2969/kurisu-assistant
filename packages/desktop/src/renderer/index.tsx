// @refresh reload

import "./diagnostics"
import "./styles.css"
import { render } from "solid-js/web"
import { api } from "./api"
import { DesktopApp } from "./desktop-app"
import { DesktopSurfaceApp } from "./surface-app"
import { startDesktopMenu } from "./platform/menu"
import { startDeepLinks } from "./startup/deep-links"
import { requireRendererRoot } from "./startup/root"
import { desktopVersion, initializeSentry } from "./startup/sentry"

const root = requireRendererRoot()

const version = desktopVersion()

// A surface window shows one extension surface and nothing of the app: it neither binds the app menu nor consumes
// deep links, which belong to app windows.
const surface = api.getWindowBootstrap().surface

if (surface) render(() => <DesktopSurfaceApp api={api} version={version} surface={surface} />, root)
else {
  startDesktopMenu(api)
  startDeepLinks(api)
  render(() => <DesktopApp api={api} version={version} />, root)
}

void initializeSentry(version)

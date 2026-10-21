# Phase 2 manual tests: taskbar companion

Run the isolated dev app (`bun run kurisu:dev --mock`, see `docs/kurisu/desktop-shell-notes.md`). The companion is a
small character in the corner next to the taskbar's clock. Unless a step says otherwise, start with the companion
visible and idle.

Commands are in the command palette (Ctrl+Shift+P): "Hide/Show desktop companion" and "Companion: turn on/off do not
disturb".

| # | Case | Steps | Expected |
|---|---|---|---|
| 1 | Bottom taskbar (default) | Start the app | Character sits just above the taskbar, about 12 px left of the screen's right edge |
| 2 | Top taskbar | Move the taskbar to the top (Windows 10, or a taskbar tool on 11), then restart the app or change display scale | Character sits just below the taskbar at the right; the peek card opens below it |
| 3 | Left / right taskbar | Dock the taskbar left, then right | Character sits beside the taskbar at the bottom of that edge; the card opens above it |
| 4 | Auto-hide taskbar | Settings > Personalisation > Taskbar > Automatically hide | Character moves up about 48 px, so the revealed taskbar never covers it |
| 5 | Taskbar moved while running | Toggle auto-hide or move the taskbar with the app open | Character re-places within a second (work area change) |
| 6 | Second monitor added / removed | Plug in or unplug a monitor | Character stays on the primary display at the right place |
| 7 | DPI | Change display scale 100 % → 125 % → 150 % while running | Character keeps its size in DIPs and re-places correctly |
| 8 | Resolution change | Change the resolution while running | Character re-places correctly |
| 9 | Fullscreen | Play a video fullscreen, start a fullscreen game, or a PowerPoint slideshow | Character hides within ~2 s and returns within ~2 s after leaving fullscreen |
| 10 | Do not disturb | Right-click > Do not disturb, or the palette command | Character hides; turning it off (palette) brings it back; the choice survives a restart |
| 11 | Click-through | Click on the desktop or a window right next to the character (inside its window but outside the face) | The click reaches what is below |
| 12 | Hover peek | Rest the pointer on the character for ~0.3 s | Card shows "Kurisu · <state>", the last task's status, and waiting requests if any; moving off closes it |
| 13 | Peek near the edge | Repeat 12 for each taskbar edge | The card stays fully on screen |
| 14 | No focus stealing | Type in another app, then hover and click the character | Typing focus stays in the other app |
| 15 | Right-click menu | Right-click the character | Menu: Open full window, Do not disturb, Settings, Hide companion, Quit |
| 16 | Open full window / Settings | Choose each from the menu | The OpenCode window comes to the front and opens KURISU, or KURISU's settings |
| 17 | Task states | In KURISU (Agent mode) send a task | thinking → working while tools run → success for 2 s → idle; a waiting permission shows ✋ |
| 18 | Hide / show | Menu > Hide companion, then the palette's Show command | Window closes, then reopens at the same place; the choice survives a restart |
| 19 | Quit while a task runs | Start a long task, then menu > Quit | The desktop app quits; the background service keeps the task running; on restart KURISU shows it |
| 20 | koffi missing | Temporarily rename `packages/desktop/node_modules/koffi`, restart | A "kurisu companion native unavailable" warning in the log; everything else works, only fullscreen hiding is off |

Automated checks already cover placement (`placement.test.ts`), observation mapping (`source-execution.test.ts`) and
the state machine (`machine.test.ts`).

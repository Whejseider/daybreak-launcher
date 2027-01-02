# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

<!-- Tauri v2 desktop shell (WebView2 on Windows; WebKitGTK on Linux) wrapping a React UI; recorded as `web` per the skill's web-wrapped-shell rule. Primary runtime is a Windows desktop app. -->

## Users

Confirmed by the owner: the author (Whejseider) and a small circle of friends who play ELDEN RING NIGHTREIGN with the DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul modpack on Windows PCs. They are **non-technical players**, not modders: the job is to open the launcher and get into a modded game quickly without hand-editing `.me3` profiles, launch `.bat` files, or hunting crash dumps. Copy and controls should make sense to someone who just wants to press «Jugar».

Secondary user (evidenced by `tools/publish.py` and the tagged release workflow): the maintainer publishing incremental mod patches and launcher updates.

## Product Purpose

A single-window desktop launcher that turns a fragile manual mod setup into a few clicks: it detects the game, the DAYBREAK folder and `me3.exe`; verifies the mod files against a remote `manifest.json` (size + SHA-256, with a cached quick check on startup); downloads only the files that are missing or different; launches the game through `me3 launch` and confirms the process stays alive; and keeps the launcher itself up to date.

Success means a friend opens the launcher, sees the real state of their install, presses «Jugar» (or «Actualizar y jugar»), and the modded game starts — and when it does not, the launcher says in plain Spanish what failed, offers a safe mode and points to the logs/crash dump.

## Positioning

Confirmed by the owner: a **purpose-built companion launcher for one specific modpack** rather than a generic mod manager or a batch script. The patch is content-addressed (per-file SHA-256, assets of at most ~73 MB hosted as GitHub Release assets, `manifest.json` served from the repo), so a skin or text fix downloads a few MB instead of the full ~3.5–3.7 GB. The launcher also self-updates, exposes optional-mod toggles/safe mode and diagnoses launch failures (Seamless Coop `nrsc.dll` aborts) instead of silently doing nothing.

## Operating Context

- Windows desktop (per-user NSIS installer built in GitHub Actions; normal distribution to friends). Linux is used only for development/testing.
- Interoperates with a Steam install of ELDEN RING NIGHTREIGN, Mod Engine 3 (`me3.exe`), a DAYBREAK folder containing a `.me3` profile, required natives and `mod/`, and optional Seamless Coop (`nrsc.dll`, crash dumps under `SeamlessCoop\crashdumps`).
- Patch hosting and self-update both run through GitHub Releases of `Whejseider/daybreak-launcher` (`manifest.json` on `raw.githubusercontent.com`, `latest.json` for the Tauri updater).
- Rituals: player opens the launcher before a session; maintainer publishes a mod patch with `tools/publish.py` or a launcher release by pushing an `app-vX.Y.Z` tag; `CHANGELOG.md`, `src/whatsNew.ts` and the version fields are updated per launcher version.

## Capabilities and Constraints

Confirmed in code and README (v0.2.4):

- Detects (or lets the user pick) game folder, DAYBREAK folder and `me3.exe`; validates game files (`nightreign.exe`, `regulation.bin`, `data0.bhd`), the `.me3` profile, required natives and base mod files/folders.
- Robust auto-detection (v0.2.4): Steam libraries from HKCU/HKLM registry, modern/old `libraryfolders.vdf`, typical Steam folders on every drive; bounded fallback scan for `nightreign.exe` on other drives/home/weird folder names; DAYBREAK discovered by `.me3` profile/sibling folders + fallback scan; `me3.exe` from more paths/PATH/daybreak + fallback scan. «Buscar instalación» re-runs detection; `me3 --version` is shown in the DAYBREAK card and Diagnóstico.
- Mod update progress shows speed and ETA; keyboard shortcuts: Enter = Jugar / Cerrar juego (when not typing), Escape = close modals.
- Mod verification against the manifest by size + SHA-256; quick cached check on startup; «Verificar mod (completo)» always recomputes every hash.
- Incremental update: only missing/changed files, 4 parallel downloads, retries, temp file, SHA-256 verification and atomic replace; real-time progress.
- **Actualizar y jugar**: the primary action applies pending mod updates and launches in one step.
- **Mods opcionales**: toggles for optional `.me3` natives (Seamless Coop, Unlock The FPS, FPS/FOV, Ultrawide Fix, etc.) and **Modo seguro** (disables Seamless Coop + optional mods). Disabled natives are removed from a temporary `.daybreak-launcher.me3` profile written next to the original; the original profile is never edited. The generated profile also deduplicates repeated native paths (keeps first) and ensures `load_early = true` on Seamless Coop.
- **Perfil oficial**: canonical working profile committed at `profiles/daybreak-2.1.9-hotfix-1.me3`; «Restaurar perfil» downloads it into the DAYBREAK folder (backup `.me3.bak`) and clears disabled natives.
- Async runtime status: game running/PID and Steam open, polled in the UI; «Cerrar juego» with two-step confirmation.
- Steam check: topbar chip/button to open Steam; `launch_game` auto-starts Steam if closed and waits for it before launching.
- Launch: runs `me3 launch`, warns if `nightreign.exe` is already running, watches the process ~5 s before confirming «Juego iniciado», writes `me3-launch.log`, detects Seamless Coop crash dumps and the latest me3 log on early exit. Minimizes the launcher on launch by default (configurable).
- **Diagnóstico**: modal with game/Steam/launcher state, launcher log, me3 output log, latest me3 log, latest Seamless Coop crash dump and log folders, with open/copy actions and «Copiar diagnóstico». Launch-error banners expose quick actions (diagnostics, open me3 log, try safe mode, copy diagnostic).
- Launcher self-update via the official Tauri v2 updater (auto by default), «Novedades» modal after update/from Configuración, and updater notes read from `CHANGELOG.md`.
- UI: Spanish Rioplatense; topbar status chips (Steam, juego, versión del mod), hero de estado general, tarjetas de instalación (Juego, DAYBREAK + me3, Mod, Mods opcionales), columna derecha con tarjeta de lanzamiento + consola «Actividad», modales de Configuración/Diagnóstico/Novedades.
- Window defaults: 1080×820, minimum 940×700, resizable, single window.
- Full-install snapshot (v0.3.0): `full-manifest.json` describes the maintainer's complete DAYBREAK folder (profile, dlls, tools, Seamless Coop and all of `mod/`, ~32k files / ~10 GB) grouped into ZIP parts (≤384 MiB, GitHub Release `full-<version>`, each asset <2 GiB). The launcher compares by size (fast) or SHA-256 (on demand), downloads only the parts containing missing/different files, verifies each extracted file by SHA-256, preserves existing `.ini`/`.me3` configs, and backs up replaced files under `.daybreak-backup/`. «Reparar y jugar» chains full repair → skin patch → launch. Diagnostics surface the exact missing/different file list.
- Constraints: the launcher manages the Skin Overhaul patch incrementally and can repair the full DAYBREAK install from the snapshot; it still requires the game (Steam) and `me3.exe` installed. Manifest paths that are absolute, contain `..`, or duplicate are rejected; every download is checked before replacement. GitHub caps each release asset at 2 GB. Stack: Tauri v2 + Rust backend (`src-tauri/src/*.rs`), React 19 + TypeScript + Vite frontend (`src/App.tsx`, `src/styles.css`, `src/types.ts`, `src/whatsNew.ts`).

## Brand Commitments

- Product name: **Daybreak Launcher**; in-app wordmark «DAYBREAK» / «LAUNCHER · NIGHTREIGN»; package/bundle id `com.whejseider.daybreak-launcher`; author Whejseider.
- Modpack identity: «DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul» for ELDEN RING NIGHTREIGN.
- Language: **Spanish only** (Rioplatense, informal — «Guardá», «podés», «Buen viaje, Nocturno», «¡A jugar!»); error messages and UI copy in Spanish.
- Confirmed by the owner: **no visual/brand restrictions** beyond Spanish-only language. Existing assets: `app-icon.png`, `src-tauri/icons/*`, and the inline amber/gold sunburst brand mark in `src/App.tsx` (dark night + warm dawn palette is the current visual world, not a binding rule).

## Evidence on Hand

- Public repo: https://github.com/Whejseider/daybreak-launcher (code, `manifest.json`, releases `app-v*` and `mod-*`, `latest.json`).
- Local working clone: `C:\Users\frann\AppData\Local\Temp\opencode\daybreak-launcher\daybreak-launcher-main` (`README.md`, `CHANGELOG.md`, `PRODUCT.md`, `src/whatsNew.ts`, `manifest.json`).
- Releases `app-v0.2.2`, `app-v0.2.3` and later `app-v0.2.4` published from tags; installed copy auto-updates on Windows.
- Owner machine paths observed during the launch investigation: game at `C:\ELDEN RING NIGHTREIGN`, mod at `C:\daybreak`, `me3` at `%LOCALAPPDATA%\Programs\garyttierney\me3\bin\me3.exe`, launcher log at `%LOCALAPPDATA%\com.whejseider.daybreak-launcher\logs\launcher.log`.
- No testimonials, press, benchmarks, user counts or pricing exist; do not fabricate them.

## Product Principles

All five confirmed by the owner as directionally right:

1. **Open, press Jugar, play.** Every screen exists to get the player from launch to a running modded game with as few decisions and clicks as possible.
2. **Tell the truth about the install.** State is always explicit: installed / to review / outdated / up to date / failed, with counts and sizes, never a vague spinner.
3. **Only move what changed.** Content-verified, incremental downloads and cached verification; never re-fetch 3.5 GB for a small fix.
4. **Fail in plain Spanish with the next step.** Errors name what happened and where to look (log, crash dump, missing base files), written for a friend, not a developer; offer safe mode when a mod may be the cause.
5. **Zero-maintenance for a small circle.** The launcher updates itself, surfaces what changed on its own, and avoids manual config-file editing for non-technical players.

## Roadmap Notes

Already shipped in v0.2.3 (top 3 QOL + extras): optional-mod toggles + safe mode, «Actualizar y jugar», live game status + close game + minimize-on-launch, Steam check/open/auto-start, diagnostics modal + error quick actions, mod notes/date in the card, GUI refresh.

Shipped in v0.2.4: robust auto-detection for other drives/weird paths (Steam registry/VDF on all drives, bounded fallback scans for game/DAYBREAK/me3, DAYBREAK by `.me3` profile), «Buscar instalación» copy, download speed/ETA, keyboard shortcuts (Enter/Escape), me3 version display.

Remaining ideas the owner liked (not yet scheduled): `.me3` profile selector/quick profiles, me3 update offer, cancel/resume big downloads, remember window size/position, option to close launcher on launch.

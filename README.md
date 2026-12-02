# Build Pipeline for Vice

A [Vice Terminal](https://github.com/Heavyworks-Games/vice) module that takes a game from code to
players in one click: **version → Unity build → tests / your own commands → patch notes from git →
Steam upload → Discord post → notification**, as one run you watch on a single activity card and
can stop at any time.

```
 ✓ Version ── ✓ Unity build ── ◉ Patch notes ── ○ Steam upload ── ○ Discord ── ○ Notify
   v1.4.0       1.2 GB · 5m      waiting for you
```

- **Pipelines** are lists of steps; switch steps on or off, reorder them, mark a step *optional*
  (the run continues when it fails, as a warning). Templates: *Steam release*, *Build & test*,
  *Release notes only*, *Empty*.
- **One run at a time**, step by step, with a live log per step, durations and a clear error at the
  step that failed. **Stop** cancels the running step (the Unity build or the Steam upload too).
- **Activity card**: the run shows on a Vice activity card (steps, Stop, Open); the patch-note
  review can be approved right on the card. The tab never opens by itself.
- **History**: the last 50 runs with their logs.
- **AI agents** can list and run pipelines through [Agent Tools](https://github.com/Heavyworks-Games/vice-agent-tools).

No npm dependencies.

## Works with

| Module | For | Needed version |
| --- | --- | --- |
| [Unity](https://github.com/Heavyworks-Games/vice-unity) | *Unity build*, *Unity tests*, *Version from the Unity project* | 0.2.0+ (module exports) |
| [SteamPipe Uploader](https://github.com/TaskStudios/vice-steampipe-uploader) | *Steam upload*, *Version from SteamPipe*, *build into the depot folder* | 1.1.0+ (module exports) |
| [Agent Tools](https://github.com/Heavyworks-Games/vice-agent-tools) | AI tools | any |

All three are optional (`uses`): without one, its steps are marked and fail with "install it from
the Module Library"; everything else works.

## Steps

| Step | What it does |
| --- | --- |
| **Version** | Sets `{version}` for the run: the last successful run's version bumped (patch / minor / major), SteamPipe Uploader's suggestion, the Unity project's Player Settings version, or a fixed one. *Run with…* overrides it for one run. |
| **Unity build** | Builds a Unity project in the background through the Unity module (target, development build). Output: the project default (`Builds/{target}/{version}`), **the depot folder of a SteamPipe game** (so the upload step ships exactly this build), or a folder of your own (`{version}` allowed). If the project doesn't have Vice's build helper yet, the Unity module asks you on its card first — nothing is added silently. |
| **Unity tests** | Runs Edit Mode or Play Mode tests; failing tests stop the run. |
| **Command** | Any `cmd` or PowerShell command (zip, copy, sign, a script…) in a working folder, with a time limit. Exit code 0 = success. `{version}`, `{outputDir}`, `{game}`, `{buildId}`, `{project}` are filled in; the environment has `PIPELINE_VERSION`, `PIPELINE_OUTPUT_DIR`, `PIPELINE_GAME`, `PIPELINE_BUILD_ID`, `PIPELINE_PROJECT_DIR` and `PIPELINE_NOTES_FILE` (the notes as a text file — notes are never pasted into the command line). |
| **Patch notes** | Collects the commits since the last successful run (falls back to the latest tag), since the latest tag, or the last N, and turns them into a list. `feat:` / `fix:` / `perf:` become *New* / *Fixes* / *Improvements*; `chore`/`ci`/`refactor`/`docs`, merges, WIP and `[skip notes]` commits are left out. With **review** on, the run waits until you approve (and maybe edit) them — in the tab or on the card. *Run with…* can give the notes directly. |
| **Steam upload** | Uploads the game's depots through SteamPipe Uploader with the run's version and notes and waits for the BuildID. **Never sets a branch live** (do that in Steamworks). *Preview only* checks without uploading. |
| **Discord post** | Posts a message to a Discord channel webhook: `**{game} v{version}** is out!\n\n{notes}` by default. The message is kept within Discord's 2000 characters (the notes are shortened first), pings are off unless you allow user/role mentions (`@everyone` never), and rate limits (429) are waited out and retried. |
| **Notify** | A desktop notification, optionally also to your phone (Vice's webhook). |

Templates use `{pipeline}`, `{game}`, `{version}`, `{notes}`, `{buildId}`, `{outputDir}`,
`{project}`, `{target}`, `{commit}`, `{date}`, `{status}`, `{duration}`; `{{` / `}}` are literal braces.

## AI tools (optional)

With Agent Tools installed, agents get:

| Tool | Arguments | Result |
| --- | --- | --- |
| `build-pipeline_pipelines` | — | the pipelines (name, steps, last version, last run) |
| `build-pipeline_run` | `pipeline` (name or id), `version?`, `notes?` | runs it and waits (up to ~29 min): status, version, BuildID, output folder, each step's result |
| `build-pipeline_status` | — | the running pipeline and the last 5 runs |

The run's card sits next to the agent's terminal. Patch-note reviews still wait for **you**; Stop on
Agent Tools' card stops the run. The agents' own permission prompts apply as usual.

## Settings & data

*Settings* (gear in the sidebar): notify when a run finishes or fails (and when notes wait for a
review), also to the phone, show the activity card.

Everything lives in the module's data folder (`%APPDATA%\Vice Terminal\module-data\build-pipeline\`):
`pipelines.json`, `runs.json` + `runs\<id>.json` (logs), `notes\` (notes files for commands).
Discord webhook URLs are encrypted with Windows DPAPI (Electron `safeStorage`) in the module's
storage; pipelines only keep a reference, and the tab only ever shows a masked label.

## Development

`npm test` (or `node --test`) runs the unit tests: templates, git patch notes (against a temporary
git repository), the Discord client (payload, URL checks, 429 / 5xx retries — with a fake transport,
nothing is posted), the run engine (order, failure, optional steps, Stop, review), every step
executor with fake Unity / SteamPipe modules, a real `cmd` command (output, exit code, Stop kills
the process tree) and the backend loaded with a fake `vice` / `electron` (full runs, card, review on
the card, agent tools, persistence, secret pruning).

Load it in Vice with **Modules → Load unpacked** and pick this folder.

## License

MIT

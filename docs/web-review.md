# Shared guest UI browser review

Use the pinned Node version from `.nvmrc` and the locked dependencies:

```sh
nvm use
npm ci --ignore-scripts --no-audit --no-fund
npm run export:guest:web -- --output-dir <private-review-directory>
```

On Windows, use `npm.cmd` if PowerShell blocks the npm script shim. The export command selects the offline guest profile, disables Expo telemetry and dotenv loading, and runs the installed SDK 52 CLI with one Metro worker. It uses the checked-in entry and Metro configuration directly. No resolver adapter or dependency edits are needed. Add `--source-maps` when inspecting the platform graph; keep those maps private too.

Serve the output locally, for example with Python:

```sh
python -m http.server 8765 --bind 127.0.0.1 --directory <private-review-directory>
```

Open `http://127.0.0.1:8765`. Check Home, Learn and article sources, saving/reloading a guide and Back from Saved, Visit questions and checklist state, and the fictional Find care directory. Repeat at narrow widths and with enlarged browser text. Check the browser console and requests. Saving uses this browser origin's local storage; use the same host and port when checking reload behavior.

The export contains the guest app's retained drafts, illustrations and fictional records for private review. Keep it outside public hosting and Git. The separate [public content exporter](android-guest.md) enforces publication and cleared-image selection; this browser command exports the complete review app.

`index.js` installs the guest policy before loading the app. Metro resolves `src/guest/initializeRuntime.native.js` on Android/iOS and `initializeRuntime.js` on web. Only the native module references React Native's core initializer. A valid debug Metro configuration initializes native timers/transports before the existing transport wrappers; browsers already supply those globals. The offline review profile installs the same network and external-action denial as the offline Android profile. A runtime condition around a native `require` alone would still leave that dependency in Metro's web graph.

This verifies the shared React Native screens in a browser. Android cold launch, system Back, OS font scaling, Recents, TalkBack and native Fast Refresh need an actual responsive Android target. Use [the Android development loop](android-development.md) for native development and [the offline build](android-guest.md) for signed device review.

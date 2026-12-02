# Mobile store materials

`listing.md` holds the App Store copy. `gallery.json` holds the gallery's panels in upload order: the capture each one shows, its label, headline, detail line and theme. The screens are real captures of the app's built-in demo, so no private project appears in them. Preparing these materials changes nothing in App Store Connect; the owner reviews them before uploading.

The captures and the rendered panels are PNGs in the git-ignored `output/app-store/`, so they stay out of the repository. Only the README's overview (`docs/features/mobile.webp`) and the website's screens are committed.

## Refresh the native screenshots

Prerequisites: Xcode with the desired iPhone simulators, the Codeshi development app already installed on them, and the mobile dependencies already installed. The script does not install dependencies, build the app, boot simulators, or upload anything. It navigates the open demo and replaces raw PNG captures under `output/app-store/`.

1. Boot the intended 6.9-inch and 6.3-inch simulators and find their UDIDs with `xcrun simctl list devices booted`. Use devices that capture at 1320 × 2868 and 1206 × 2622 respectively. Open Codeshi in both, leave any real pairing through Settings, and use the dark appearance for this gallery.
2. Start Metro from `mobile/` with the development-only demo, clean screenshot, and driver options:

   ```sh
   EXPO_PUBLIC_CODESHI_DEMO=1 EXPO_PUBLIC_CODESHI_SHOTS=1 EXPO_PUBLIC_CODESHI_DRIVER=http://127.0.0.1:8099 npm start
   ```

   Reload the development app on both simulators so it receives those options. `DEMO` opens sample workspaces only when unpaired; `SHOTS` hides the demo banner and development notices. These options do not affect release builds.

3. From the repository root, run:

   ```sh
   node mobile/store/capture.mjs --iphone-69 '<6.9-inch UDID>' --iphone-63 '<6.3-inch UDID>'
   ```

   You can use `CODESHI_SHOTS_69` and `CODESHI_SHOTS_63` instead, or specify only one device to refresh one size. `--port` must match the driver URL passed to Metro. `--output` changes the raw capture directory.

4. Inspect the PNGs in `output/app-store/screens/` and `output/app-store/screens-6.3/`. Check that Home has loaded, Chat has finished its transition, text and the status bar are legible, and the terminal contains output. The driver waits for each app to acknowledge navigation and then settles before capture; visual review is still required.

The Preview capture is the app's **Pictures** view of a sample simulator checkout. It is not a live Wi-Fi or tunnel connection: the demo deliberately does not start those connections. Terminal captures show the existing sample `term-1` session, including its command output. The GitHub, Plan and Changes captures aren't in the gallery; they're there to swap in.

Keep the computer running with Metro until capture completes. Stop Metro and the script when finished; they are local development processes.

## Render the gallery

The renderer lives with the website's other image scripts, since it uses the site's fonts, Playwright and Sharp. From the website checkout:

```sh
CODESHI_APP=/path/to/codeshi node scripts/mobile/render.mjs
```

It reads the captures `gallery.json` names and writes:

- `output/app-store/gallery/6.9/`: the numbered upload images, 1320 × 2868 opaque PNGs. Apple requires this size for an iPhone app and scales it down for smaller iPhones.
- `output/app-store/gallery/6.3/`: the same at 1206 × 2622, only when every 6.3-inch capture exists. It's optional.
- `output/app-store/gallery-review.png`: every 6.9-inch panel on one sheet, to check them side by side before uploading.
- `docs/features/mobile.webp`: the README's overview of the first four screens.
- The website's chat, tools, preview and terminal screens (`public/mobile/` there).

To change a headline or the order, edit `gallery.json` and render again. Commit the overview and the website's screens with the copy that describes them.

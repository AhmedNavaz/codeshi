# Codeshi app

The Codeshi companion app, available for iPhone on the [App Store](https://apps.apple.com/us/app/codeshi/id6840995268). Continue your coding conversations, run commands, use terminals, browse files, preview your app, and review and merge work from the same projects on your computer.

![Codeshi on iPhone: conversation, All tools, preview and terminal](../docs/features/mobile.webp)

**All tools** brings together **Build & inspect**, **Plan & ship**, and **Workspace context**. Chat and **Up next** keep the conversation moving; Run, Terminal, Files and Preview let you inspect the result; Changes, Tasks, Plan, GitHub and Brief keep the rest of the project in reach. The agents and files stay on your computer, which must remain awake with Codeshi running.

This folder contains the React Native / Expo TypeScript source for iOS and Android; the public release is currently iPhone only. The app connects through the end-to-end encrypted relay (`src/phone-remote.mjs`) or directly on the same Wi-Fi with the same message encryption. [User guide](../docs/guide.md#codeshi-for-iphone) · [App Store copy and gallery](store/listing.md).

It has its own `package.json`, so installing the desktop app never pulls it in, and desktop packaging leaves this folder out.

## What's here

- **Pairing:** scan the QR code from **Remote access → Same Wi-Fi** (local network only, no internet needed) or **Away from home** (works anywhere and connects directly on the same Wi-Fi). The app shows the six-digit number to check, and the computer chooses **Allow**. It also makes its Face ID key then (see below).
- **Straight to the computer on the same network:** with one pairing, the app goes through the relay from anywhere, and straight to the computer when both are on the same Wi-Fi or Tailscale network (`src/phone-direct.mjs`). The computer gives its local addresses and port inside a sealed check-in reply. The app asks each address, uses the first that answers, and sends the same sealed requests there, which the computer answers with every check it uses for the relay. If an address doesn't answer within moments, the request goes through the relay with the same ID, so it never runs twice, and the app looks again after 30 seconds or when it comes back to the front. **Settings › Connection** says **On this Wi-Fi** while it's used. You can also pair directly via **Same Wi-Fi** in **Remote access** using the same end-to-end encryption without using the internet relay. Android doesn't use the direct way yet, since it allows plain HTTP only when an app opts in.
- **Loading:** every request waits its turn in the one mailbox, so the app asks for little. Only the screen in front reloads when the computer says something changed, a screen opens with what it showed last time while it asks again, a conversation asks only for what's new, and something you do (send, answer, approve, stop) goes ahead of reloads still waiting.
- **Try the demo:** on the pairing screen, for anyone without Codeshi on a computer, App Review included. `src/demo/` answers the app's requests on the phone with three made-up workspaces: a run in progress, a command to approve, a task to merge, a Plan, Git changes, files, a terminal, Activity, and a sample GitHub project and Preview (`src/demo/preview.ts`). What you do in it changes only that copy in memory; nothing reaches the relay or a computer, and changes don't ask for Face ID. A line on each page says it's the demo, and **Settings → Leave the demo** goes back to pairing.
- **Home, the control room:** your computer (online or not, its name, Codeshi's version, uptime and battery) with a **Keep awake** switch; tiles for what's working, what needs you, what's ready to merge and today's tokens; a live card for each run, with its step, timer, **Open** and **Stop**; what needs you; and your workspaces. The tab shows a badge while something needs you.
- **Workspaces:** every workspace, searchable.
- **A workspace's conversation:**
  - messages with Markdown and code blocks, and the images a reply mentions (a Markdown image, a link or a path in the workspace), which open full screen
  - what the agent is doing, with its timer and a two-tap **Stop**
  - approvals, questions, handoff and retry offers
  - **Continue** after a stopped run
  - the message box: **Send**, queueing while a run works, **Add to this run**, voice dictation, and photos from the library or camera
  - **Up next**: read queued prompts in full; edit their text, agent, model and access; reorder, remove, pause or resume the queue
  - agent, model, effort and access
  - a quick tools strip and **All tools**, grouped into **Build & inspect**, **Plan & ship**, and **Workspace context**
- **A workspace's pages:**
  - **Tasks**, and **Review and merge**: each file and its lines, conflicts, the tests on the combined result, **Merge**, **Keep as a branch**, **Discard** and **Resolve with an agent**
  - **Plan**: List and Columns, **Run Ready**, drafts, schedules, and a card's details edited in full, with its answer and comments
  - **Changes**: staged and unstaged files with their diffs, staging, **Commit**, **Open pull request** and the latest commits
  - **Files**: every folder and file, read only, with line numbers
  - **Run**: the workspace's commands, started and stopped, with their output. A running dev server's output links to **Preview**, and an app link Expo prints offers **Open in Expo Go** or **Open on this phone**
  - **Preview**: the workspace's running dev servers, and the iOS simulators and Android emulators running on the computer. Only addresses the workspace's own commands printed can be opened (`src/phone-preview.mjs`):
    - **Pictures**, from anywhere: the desktop app opens the page in a hidden window at phone, tablet or laptop size, and the phone gets a picture. A tap, swipe or typing on the picture is done on the page, and a new picture comes back, only when something changed. Pictures go through the relay, whose free allowance everyone shares, so there are at most 150 for each page or simulator opened and 600 a day for the computer.
    - **Point and tell** on a picture: draw a box, add a note, and the element under it, where it is in the code and a cropped picture go into the message box.
    - **Live on Wi-Fi**: the dev server itself, with hot reload, in the app's web view or Safari on the same network or Tailscale. Codeshi opens a share in front of the dev server that only this phone has the key to (`src/lan-preview.mjs`); it needs no Face ID and closes after 15 minutes without use. iOS asks for Local Network access the first time.
    - **Live Tunnel (Away)**: a temporary Cloudflare Quick Tunnel opens the running app when away from the local network. The Preview screen lets you open or stop it.
    - **Live video**: the page, or a simulator's window, streamed over WebRTC from the desktop app straight to the phone, for up to 30 minutes; the relay only carries the setup. Streaming a simulator needs Screen Recording permission for Codeshi on a Mac.
    - **Simulators**: pictures through `xcrun simctl` and `adb`. Taps, swipes and typing work in Android emulators, and in iOS simulators only when [idb](https://fbidb.io) is installed on the computer; iOS simulators can always open a link and switch light or dark.
  - **GitHub**: the workspace's open issues, open pull requests with their checks, what was finished lately and the latest Actions runs, read through the computer's own `gh` login (`src/github-overview.mjs`). An issue or pull request opens in full, with a failing check's log cut to the part that explains it, and **Ask the agent** puts it in the message box.
  - **Terminal**: the workspace's terminals and the agent CLI tab, live in xterm.js. Watching needs nothing more; opening or unlocking one asks for Face ID, and then you can type, with Esc, Tab, ^C and arrow keys, until it's been quiet for 15 minutes
  - **Timeline**: each run, with **Undo** after a preview of every file
  - **Brief**: memory with suggestions to keep, skills and task limits
  - **Workspace settings**: folders and the rules saved by **Always allow**, which can be revoked
- **Tasks** and **Activity** tabs, across every workspace.
- **Settings:** each agent's sign-in and usage; the computer's General, Routing & handoffs, Testing, Alerts and Experimental settings; the app's own appearance (System, Light, Dark, Graphite); Face ID; and **Disconnect**.
- **Notifications (opt in):** Settings › This app can turn on lock-screen notifications. The computer encrypts the alert title and workspace name with a per-pairing AES-256-GCM key before sending through the stateless push service (`push-service/`). On iOS, `CodeshiNotificationService` decrypts it on-device using a narrowly scoped shared Keychain access group (`$(AppIdentifierPrefix)com.codeshi.remote.notifications`) and falls back to generic text if locked or unavailable. On Android, encrypted data messages are decrypted on-device. Tapping opens that workspace; nothing is approved from a notification.
- **Live Activity & widget (iPhone, opt in):** Settings › This app can show aggregate working and attention counts on the Lock Screen, Dynamic Island and Home Screen widget, with no workspace names or messages. The app observes ActivityKit push-to-start and update tokens and registers them over the sealed connection for remote updates when the push service is configured, and also updates locally while open. Needs a signed build provisioned for `group.com.codeshi.remote`, `com.codeshi.remote.NotificationService` and the shared Keychain group.
- **Ongoing status (Android, opt in):** Settings › This app can keep a silent ongoing status notification showing aggregate working/attention counts on Android, separate from iOS Live Activities.

## Face ID

Merging, keeping or discarding a task's work, committing, pushing, undoing, raising limits, full auto-approval and the computer's settings ask for Face ID. At pairing the app makes a P-256 key, keeps its private half in the Keychain where only Face ID on this phone can read it, and sends its public half with the pairing request you allow. Each of those requests is then signed, and the computer checks the signature (`src/phone-remote.mjs`). A phone without Face ID still pairs, and can look and act but not change. To enroll Face ID in a simulator:

```sh
xcrun simctl spawn booted notifyutil -s com.apple.BiometricKit.enrollmentChanged 1
xcrun simctl spawn booted notifyutil -p com.apple.BiometricKit.enrollmentChanged
xcrun simctl spawn booted notifyutil -p com.apple.BiometricKit_Sim.pearl.match   # when it asks, to match a face
```

## How it talks to the computer

`src/relay/connection.ts` speaks exactly what the phone page speaks (`public/phone-remote.mjs`), and imports the protocol from the phone page's own files instead of copying them:

- `public/phone-firebase.mjs`: pairing, sealing and the relay client
- `public/phone-transfer.mjs`: conversation updates
- `public/phone-logic.js`: reading Markdown, naming steps
- `public/routing.js`: Flow's routing
- `remote/firebase-public.json`: the relay's public settings

`metro.config.js` lets the bundler read those two folders, and only this folder's own `node_modules`. The computer treats the app as one more paired browser, through the same allowlist (`src/phone-remote.mjs`), so every check stays on the computer. WebCrypto comes from `react-native-quick-crypto`. The room key is kept in the Keychain, on this device only.

## Running it

Needs Node 22.13 or later, Xcode and CocoaPods for iPhone, and Android Studio for Android.

```sh
cd mobile
npm install
npm run ios                     # builds and opens it in the iPhone simulator
npm run typecheck
```

`npm run ios` runs `expo prebuild`, which generates `ios/` from `app.json`. `ios/` and `android/` are never committed. Later runs only need `npm start` while the app is installed.

### Pairing a simulator

A simulator can't scan a QR code, so give the bundler the link instead. To get the link, either copy the link under **Can't scan?** in **Remote access → Away from home**, or call the API of a Codeshi you run from source.

```sh
EXPO_PUBLIC_CODESHI_PAIR_LINK='https://remote.codeshi.dev/#remote=…' npm start -- --clear
```

The app pairs with it on launch if it isn't paired already. Then choose **Allow** on the computer. Development builds only; release builds drop it.

To try it without touching your own workspaces, run a separate Codeshi from source with its own data:

```sh
AI_RELAY_DATA_DIR=/tmp/codeshi-try/data AI_RELAY_MUTATIONS_DIR=/tmp/codeshi-try/locks AI_RELAY_PORT=4399 node src/server.mjs --workspace /path/to/scratch-repo
curl -X POST http://127.0.0.1:4399/api/phone -H 'X-AI-Relay: 1' -H 'Origin: http://127.0.0.1:4399' -H 'Content-Type: application/json' -d '{"connection":"remote","action":"start"}'
```

The reply's `remote.invite.url` is the pairing link. A waiting device appears under `remote.devices` with its number, and `{"connection":"remote","action":"allow","id":"<device id>"}` allows it.

### Moving between screens from a script

For screenshots of a simulator with no window, start the bundler with `EXPO_PUBLIC_CODESHI_DRIVER` set to a local address. A development build then fetches that address every second and opens the route it returns, such as `/workspaces` or `/workspace/<id>`. It only ever navigates; it never runs code. Release builds drop it.

For App Store screenshots, add `EXPO_PUBLIC_CODESHI_DEMO=1`, which opens the demo on launch, and `EXPO_PUBLIC_CODESHI_SHOTS=1`, which hides the demo line and development notices. Its workspaces are `demo-storefront`, `demo-api` and `demo-docs`. Both are development-only too.

## Screenshots

The [App Store listing](store/listing.md) has seven gallery panels, each a real capture of the current app: conversation, All tools, preview, terminal, review, an approval and Home. The sample workspaces come from the built-in demo.

- `store/capture.mjs` saves the simulator captures in the git-ignored `output/app-store/screens/` (6.9-inch) and `output/app-store/screens-6.3/`.
- `store/gallery.json` names each panel's capture, headline and order. The website's renderer turns them into the numbered upload images in `output/app-store/gallery/`, also git-ignored.
- `../docs/features/mobile.webp` is the README's overview; the website shows the screens one by one.

Capture with the development-only demo and screenshot flags above. Check every capture for loading states, clipped content and development notices before rendering the gallery, and review the rendered images before replacing the App Store set; making screenshots never uploads anything. The steps are in [store/README.md](store/README.md).

## Layout

```
src/app/            screens (Expo Router): tabs for Home, Workspaces, Tasks, Activity and Settings; a workspace's
                    conversation and pages; pairing
src/relay/          the connection, the shared logic and the computer's types
src/state/          what screens share: connection, workspaces, Needs you, agents
src/components/     Markdown, diffs, images, the terminal view, the cards for what needs you, and shared controls
src/demo/           Try the demo: sample content, and the stand-in that answers the app's requests on the phone
src/theme.tsx       Codeshi's colours, from public/editor-theme.css
```

## Not yet

- **Not built yet:** Android home-screen widgets; Canvas. Voice dictation, starting a new task from the phone, live preview from anywhere via Cloudflare Quick Tunnel, queue editing, and deployed encrypted push notifications / Live Activities (`push-service/`) have shipped; Android ongoing status and physical-device Android verification remain open.
- **iPad:** the first App Store version is iPhone only (`supportsTablet` is off in `app.json`). Turn it on in a later version once the layout has been checked on iPad; a version that supports iPad can't drop it later.
- **Android:** not tried yet.
- **App icons:** iOS uses the layered `assets/codeshi.icon`; Android has no adaptive icon yet.

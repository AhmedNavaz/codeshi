# Privacy policy

_Last updated: December 1, 2026_

This policy covers the Codeshi desktop app, the Codeshi app for iPhone, the phone page at remote.codeshi.dev, and the
website codeshi.dev.

**In short:** Codeshi has no accounts, no advertising and no tracking, and the apps include no analytics. Your code,
prompts and your agents' replies stay on your computer. They leave it only when your agents send them to their own
providers, or when you send them to your phone through remote access, which encrypts them first.

## The desktop app

- **Your work stays on your computer.** Workspaces, conversations, settings and Activity are kept in Codeshi's data
  folder on your computer. Activity counts your prompts, runs, tokens and working time there, and never sends them
  anywhere.
- **Your agents use your own accounts.** Codeshi starts the agents' own command-line tools, such as Claude Code, Codex
  and Gemini, signed in with your accounts. What an agent sends to its provider is covered by that provider's privacy
  policy. Codeshi has no API keys of its own and doesn't copy your sign-ins.
- **Update checks.** The app asks GitHub whether a new version is out. GitHub sees your IP address, as with any visit,
  under [GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).
- **Sharing is opt-in.** If you set up a sharing service yourself, what you choose to share goes to that service.
- **Public help requests are opt-in.** **Post publicly** in Ask a friend sends the request you approve to GitHub with
  your own `gh` login, as a public gist and, if you choose, an issue. Anyone can read them, and copies can outlast
  taking them down. Codeshi reads the comments on them only when you choose **Check for solutions**, and runs no
  server for any of it. GitHub's handling is under
  [GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

## Remote access and the Codeshi app for iPhone

Remote access lets your phone talk to Codeshi on your computer when you're away from it.

- **End-to-end encrypted.** The QR code you scan carries a room ID and a secret. Prompts, replies, approvals, files
  and photos are encrypted on your phone or your computer with a key made from that secret, before they leave the
  device. Nobody else, including Codeshi's maintainers and Google, can read them.
- **The relay.** The encrypted messages pass through a Firebase Realtime Database run by Google in Europe
  (europe-west1), used as a mailbox. It sees an anonymous Firebase sign-in ID for each device, the room ID, the size and
  timing of encrypted messages, and IP addresses, as any web service does. This is covered by
  [Google's privacy policy](https://policies.google.com/privacy). Messages are replaced as new ones arrive, and a
  room is deleted when you disconnect. After a crash or a network outage, encrypted leftovers can remain until that
  computer turns remote access on again or they are cleaned up.
- **On the same network.** When your phone and computer are on the same Wi-Fi, or the same Tailscale network, the
  iPhone app sends its requests straight to your computer instead of through the relay, encrypted with the same key.
  Your computer tells the app its local address inside an encrypted message, and while remote access is on it answers
  on your local network only, and only requests made with that key. Nothing goes to Google that way. iOS asks for Local
  Network access the first time.
- **On your iPhone.** The app keeps its connection key and a device ID in the iPhone's Keychain, on that device only.
  **Disconnect this app** in Settings removes them.
- **Face ID.** When you pair, the app makes a signing key that only Face ID or your passcode can unlock, kept in the
  Keychain. Merges, commits, pushes, undos and settings changes are signed with it. Face ID itself is handled by iOS,
  and Codeshi never sees your face data.
- **Camera and photos.** The camera scans the pairing QR code and takes photos you choose to attach. Photos you attach
  go to your computer, encrypted, and nowhere else.
- **Notifications.** The phone page can show lock-screen notifications sent by your computer with Web Push. They are
  encrypted for your phone, and your browser's push service (Apple, Google or Mozilla) delivers them. The iPhone app
  doesn't use push notifications yet.
- **Preview and GitHub.** These pages show what your computer sees, and add no Codeshi server:
  - Pictures of your dev site or a simulator are encrypted like everything else and pass through the relay.
  - **Live on this Wi-Fi** opens your dev site straight from your computer over your own network, or your Tailscale
    network, with a key only your phone gets. On that network it travels as plain HTTP, as your dev server's own
    address would. iOS asks for Local Network access the first time.
  - **Live video** goes straight between your phone and your computer, encrypted by WebRTC. To find each other, both ask
    a public STUN server, run by Google or Cloudflare, for their public IP address; those servers see your IP addresses,
    under their own privacy policies, but no video or content.
  - The GitHub page is read by your computer with your own `gh` sign-in, as any `gh` command would, under
    [GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).
- **The demo.** **Try the demo** shows sample workspaces made up on your phone. Nothing in it is sent anywhere.
- **No analytics or advertising.** The app has no analytics or crash-reporting libraries and no advertising
  identifier. If you choose in iOS Settings to share crash reports with app developers, Apple sends them to us as Apple
  describes.

## codeshi.dev

The website is hosted by Vercel. Vercel Web Analytics counts visits without cookies and without identifying you, under
[Vercel's privacy policy](https://vercel.com/legal/privacy-policy).

## Children

Codeshi is a tool for software developers and isn't directed at children under 13.

## Deleting your data

Your data is on your own devices. Removing Codeshi's data folder deletes what the desktop app keeps. **Remove device**
on the computer, or **Disconnect this app** on the phone, ends a remote connection and deletes its room.

## Changes and contact

Changes to this policy are published here, with a new date at the top. Questions are welcome as an issue at
[github.com/AhmedNavaz/codeshi/issues](https://github.com/AhmedNavaz/codeshi/issues). To report a security problem
privately, use **Report a vulnerability** on the repository's **Security** tab.

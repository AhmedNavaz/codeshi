# Codeshi for iPhone — App Store materials

Prepared from the current native app, using sample workspaces. These files are for local review; preparing them does not update App Store Connect.

## Listing

| Field | Copy |
|---|---|
| Name | Codeshi |
| Subtitle | Your coding agents, on the go |
| Marketing URL | https://codeshi.dev |
| Support URL | https://github.com/AhmedNavaz/codeshi/issues |

### Promotional text

Chat with your coding agents, run commands, use terminals, preview your app, and review changes from your iPhone. Connected to the projects on your own computer.

### Description

Your coding workspace, on iPhone.

Codeshi connects your iPhone to the coding agents and projects running on your Mac or Windows PC. Continue the same conversation, inspect the result, and decide what happens next.

KEEP THE WORK MOVING
Send prompts to Claude Code, Codex and Gemini on your computer. Start tasks, attach photos, dictate, or add to a run in progress. Read, edit and reorder queued prompts. Answer questions and approve commands with the request in view.

YOUR WORKSPACE TOOLS
Open All tools for Run, Terminal, Files, Preview and more. Start project commands and read their output, use a live shell or agent CLI, and browse project code. Preview running apps on Wi-Fi or through a temporary live tunnel when away. Point and tell lets you mark a preview picture and send feedback to the agent.

REVIEW AND MOVE FORWARD
Inspect changed files and diffs, run tests on a task's combined result, then merge or keep its branch. Stage and commit changes, and open pull requests. Read GitHub issues, pull requests and checks, manage Plan cards and schedules, and keep workspace memory and skills in reach with Brief.

KNOW WHAT NEEDS YOU
Home brings together running tasks, approvals, questions and work ready to merge. Optional notifications and Live Activities keep you informed outside the app.

CONNECTED TO YOUR COMPUTER
Scan a QR code to pair. Away from home works over the internet and switches to a direct connection on the same Wi-Fi. Same Wi-Fi pairing works locally without the internet relay. The app's messages are encrypted end to end. Face ID confirms merges, commits, pushes and terminal typing.

Your computer must stay awake with Codeshi running. The desktop app is free and open source, and uses your own agent accounts. No computer handy? Try the demo to explore sample projects.

### Keywords

coding,agents,developer,terminal,git,code,review,preview,remote,Claude,Codex,Gemini,workspace

## Screenshot gallery

Upload the seven numbered images in this order. The first three show the breadth before anything else: continue a conversation, reach every workspace tool, and see what is being built. Approvals come later, as one feature among the rest.

| Order | File | Headline | What it shows |
|---|---|---|---|
| 1 | `01-chat.png` | Keep coding from your iPhone. | Conversation, agent controls and the prompt queue |
| 2 | `02-tools.png` | Every tool in the workspace. | All tools: Build & inspect, Plan & ship, Workspace context |
| 3 | `03-preview.png` | See what you’re building. | A simulator preview in Pictures, with Point and tell |
| 4 | `04-terminal.png` | Your terminal, away from your desk. | A live workspace terminal, with Face ID to type |
| 5 | `05-review.png` | Review, test and merge. | A task's files, the tests on the combined result and the merge controls |
| 6 | `06-approval.png` | Answer approvals as they come in. | A command waiting for approval, with Deny, Approve and More ways to allow |
| 7 | `07-home.png` | Know what needs you. | Computer status, live runs and requests that need attention |

The panel copy and order live in [`gallery.json`](gallery.json). The rendered images aren't kept in the repository: they're written to the git-ignored `output/app-store/gallery/6.9/` (1320 × 2868 PNG) and `output/app-store/gallery/6.3/` (1206 × 2622 PNG), with every 6.9-inch panel on one sheet in `output/app-store/gallery-review.png`. Apple requires only the 6.9-inch set for an iPhone app and scales it down for smaller iPhones; the 6.3-inch set is optional. How to capture and render them is in [README.md](README.md).

The panels use the same typography, color and frame at both sizes. The screens come from Codeshi's built-in demo; the projects and terminal output are sample data.

Display sizes follow [Apple's screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications). Choose the corresponding display set in App Store Connect. The owner reviews the materials before uploading or publishing them.

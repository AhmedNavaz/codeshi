# Task execution policy

Shipped in 0.34.1 ([#131](https://github.com/AhmedNavaz/codeshi/issues/131)). `src/execution-policy.mjs` records authority in each conversation's existing JSONL journal. Task IDs are shared with the task ledger and budget; a policy change does not reset usage, counters or request deduplication.

## New work and existing tasks

New work defaults to **Normal**. Selecting Smart, Saver or Ultra delegates **Flow for new tasks**. Existing tasks retain their own policy. Flow has no manual mode: entering the Flow view turns routing on with the mode that workspace last used in Flow, or Smart, and leaving turns it off, so the normal view chooses the agent and model by hand. Each of those changes goes through the same routing route and policy revision as a choice made in Agent settings. Since 0.57.0 no policy strip shows above the message box on the desktop or the phone.

Normal permits explicit provider/model selection, fixed queues, accepted handoff/retry offers, a selected agent's reset wait, and an approved exact build/review sequence. The native agent retains its own tools, planning and compaction. Flow additionally permits only the automatic actions enabled in that task's policy. Routing, handoff, retry, review, check, wait selection and child creation each have an independent flag. Existing routing selection and task budgets still supply the choices and limits.

A policy contains `version: 1`, `taskId`, `revision`, `mode`, `routingMode`, `automation`, `allowedProviders`, `allowedModels`, `override`, and timestamped `authorization` provenance. Overrides bind provider, model and effort for one step (`scope: "step"`) or every subsequent step (`"pinned"`). A step override is consumed at provider startup. Restrictions also apply to assessors, reviewers and continuations. Tool access, approval mode, account billing consent and publication permission remain separate.

## Safe takeover

**Take manual control** increments the task policy revision and revokes pending decisions. In the desktop app, leaving Flow takes manual control (the button was removed in 0.57.0), and Flow can be left once the workspace is idle or its queue is paused. The phone has no takeover control, but **Stop** works there. An already running native turn, reviewer or test command may finish; **Stop** remains the immediate cancellation action. Before a native turn has started, revocation prevents startup even if account checks or checkpoint preparation were already underway.

Pending handoff/retry offers and reset waits are invalidated. Routed queue decisions are revoked and paused for inspection; fixed queued prompts retain their explicit settings. Edit a routed prompt to choose a fixed model or clear its routing before resuming. Completed output, file changes and accounting stay available. No repair, reassignment, assessment or reviewer can start under the old revision.

Taking control, or turning routing off, also ends what Flow started by itself: the cards of a Run Ready started in Flow (`flowEnded` in `src/board.mjs`). Those not yet started are cancelled with the reason and return to Ready. Each one working is taken over in its own lane and in the workspace record, and its task token moves to the new revision (`leaveFlow` in `src/task-coordinator.mjs`): its native turn finishes, its card tests and Plan review still run as an approved sequence, and later subtasks run with the agent it's on, while handoffs, reset waits and routing stop. A run still starting, while it is routed or before its process is up, is taken over once its process is up, because revoking it there would only fail the card. Cards run in Normal keep their own policies.

## Shared API

`GET /api/conversations/:id` returns `execution.defaults`, `execution.active` and recent `execution.policies`. Lane conversations expose their own task policy. Desktop, paired phone and encrypted remote phone use the same backend routes.

- `POST /api/conversations/:id/execution-policy`: `{ taskId, revision, action: "takeover" }` revokes a task. `{ taskId, revision, policy: {...} }` explicitly replaces its policy. Omit `taskId` to change new-work defaults, using their current revision.
- `POST /api/tasks/:id/execution-policy` addresses an independent task before or after its lane starts.
- Routing changes include `executionRevision` for the new-work defaults. Routed messages and queue additions also require it through the HTTP API. Clients send it on all new submissions. A stale revision returns 409 and requires refresh; it never grants billing consent.

Internal dispatch carries a `{ taskId, revision }` token and rechecks it before assessment, queue execution, handoff, reset resumption, retries, reviews and child creation, including after asynchronous checks and immediately before native provider startup. Explicit automatic-review sequences use their existing preview authorization and still obey policy revisions. Duplicate accepted requests return the existing submission.

## Upgrade and recovery

Existing saved work receives a policy labeled `legacy-recovery`, `legacy-queue` or `legacy-task`, preserving the previously recorded routing and automatic handoff authorization for that work. Saved reset waits retain their existing selection; new Normal waits snapshot the chosen provider, model and effort. New work defaults to Normal until explicitly delegated. The composer displays this transition rather than using a browser's saved layout as consent.

Queue restart holds, interrupted-run recovery and background-review recovery retain their existing behavior. A restart never replays a potentially submitted prompt or automatically reopens an interrupted build/review cycle. Policy and ownership records survive alongside the ledger; no additional task store or routing engine is introduced.

Task splitting, board/schedule execution (#132), specialist teams and the CLI remain separate follow-ups. New automation must carry and revalidate these same policy tokens.

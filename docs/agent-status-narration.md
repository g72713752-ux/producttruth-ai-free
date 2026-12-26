# Agent Status Narration & Live Progress Streaming

EMPIRIC narrates real backend agent activity over the existing authenticated SSE pipeline.

## Architecture

```text
executeResearch / AgentRuntimeService / ToolRegistry / WorkflowTools
  → AgentEventEmitter (typed events, unique event_id, sequence, sanitisation, dedupe)
    → SSE POST /api/v1/assistant/ask/stream (live client)
    → AgentRunHub in-memory subscribers (live reconnect)
    → journal run record `events` (activity recovery after refresh/restart)
  → Frontend AgentStreamManager (fetch SSE + Last-Event-ID resume + backoff)
    → agent-activity reducer (status/tool/content/done/error + legacy compatibility)
    → AgentStatusPill / AgentActivityDrawer / AgentActivityTimeline
```

No chain-of-thought, credentials, raw tool arguments, or internal payload dumps are emitted.
Status generation is deterministic (`agent-status.service.ts`) and only reflects actual phases/tools.

## Event protocol

New typed events are emitted alongside backward-compatible legacy events (`run_started`,
`tool_call_started`, `tool_call_finished`, `assistant_delta`, `assistant_completed`,
`run_failed`, `run_cancelled`). New frontend clients use the typed protocol and ignore duplicate
legacy events after the new protocol is seen.

Every SSE frame includes `id: <event_id>` where available.

### Status

```json
{
  "type": "status",
  "event_id": "evt_1a2b3c4d_0006",
  "runId": "1a2b3c4d-...",
  "conversationId": "7e8f9a0b-...",
  "state": "running",
  "phase": "search",
  "text": "Searching the web...",
  "timestamp": "2026-12-26T00:00:01.000Z",
  "sequence": 6
}
```

States: `pending`, `running`, `completed`, `failed`, `cancelled`.
Text is sanitised (control chars/URLs/tokens stripped) and capped at 50 characters.

### Tool

```json
{
  "type": "tool",
  "event_id": "evt_1a2b3c4d_0007",
  "runId": "1a2b3c4d-...",
  "conversationId": "7e8f9a0b-...",
  "tool_id": "call-123",
  "tool_name": "web_search",
  "display_name": "Web Search",
  "state": "running",
  "timestamp": "2026-12-26T00:00:02.000Z",
  "sequence": 7
}
```

Completion adds `state: "completed"` (or `"failed"`) and `duration_ms`.

### Content / Done / Error

```json
{ "type": "content", "event_id": "evt_...", "runId": "...", "delta": "Here is...", "timestamp": "..." }
{ "type": "done", "event_id": "evt_...", "runId": "...", "conversationId": "...", "message_id": "msg-1", "timestamp": "..." }
{ "type": "error", "event_id": "evt_err_...", "code": "AGENT_EXECUTION_ERROR", "message": "The operation could not be completed.", "timestamp": "..." }
```

## Reconnection & cancellation

- `POST /api/v1/assistant/ask/stream` — authenticated initial stream (existing route).
- `GET /api/v1/assistant/runs/:id/stream?lastEventId=evt_...` — authenticated, owner-scoped resume
  stream. Supports `Last-Event-ID` header and query parameter. Replays persisted activity events
  after the last seen event, subscribes to live events via `AgentRunHub`, and closes on terminal
  events. Unknown/other-user runs return `404`; unauthenticated requests return `401`.
- The frontend automatically reconnects with exponential backoff (capped at 8s, 5 attempts) using the
  resume endpoint. Duplicate event IDs are ignored by the activity reducer.
- Browser refresh recovery reads run metadata/events and resumes the SSE stream instead of polling
  only; server restarts with no active execution produce an `AGENT_EXECUTION_INTERRUPTED` error.
- `POST /api/v1/assistant/runs/:id/stop` — owner-scoped real cancellation; aborts the run controller,
  emits `status(cancelled)` + `run_cancelled`, and closes resumable subscribers.

## Persistence and observability

- No new database tables/migrations were required. Activity metadata is stored in the existing
  owner-scoped journal run record (`events`, `lastEventId`, `state`, `trace`, `tools`) and capped
  at 200 activity events per run. Content deltas are not persisted in the journal.
- Completed assistant messages store bounded `activityEvents` in `model_metadata` for history
  rendering (direct simple conversations omit activity history).
- Structured logs cover `agent.run.started`, `agent.tool.started`, `agent.tool.completed`,
  `agent.tool.failed`, `agent.response.completed`, `agent.run.cancelled`, `agent.run.failed`,
  `agent.stream.connected`, `agent.stream.disconnected`, `agent.stream.resumed`,
  `agent.stream.closed`, and `agent.cancel.requested`.

## Frontend components

- `AgentStatusPill` — compact single-line status with animated icon, timer, expand/cancel controls.
- `AgentActivityDrawer` — collapsible activity history with completed/running/failed states.
- `AgentActivityTimeline` — full multi-step stepper for complex workflows.
- `AgentActivityItem`, `AgentStatusIcon`, `AgentExecutionTimer`, `AgentActivityProvider`.
- `apps/web/lib/agent-stream.ts` — SSE parser, `streamAgentRequest`, `resumeAgentRunStream`.
- `apps/web/lib/agent-activity.ts` — deterministic state reducer with event dedupe/out-of-order guards.

Animations respect `prefers-reduced-motion`; mobile uses full-width drawers/pills without horizontal
overflow; status regions use `aria-live="polite"`/`role="status"` without token-by-token announcements.

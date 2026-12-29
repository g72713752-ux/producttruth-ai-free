# EMPIRIC Real-Time Agent Narration

EMPIRIC narrates **actual backend execution events**. The frontend renders those events; it does
not run a timer, rotate placeholder messages, or generate activity locally.

## Architecture

```text
Real agent execution
  AgentRuntimeService / ToolRegistry / WorkflowTools / ResearchWorkflow
    → AgentEventEmitter
        ├─ typed status / tool / content / done / error events
        ├─ unique event_id + monotonic sequence
        ├─ deterministic narration (agent-status.service.ts)
        ├─ validated real progress callbacks (operation_id + progress)
        ├─ active-operation tracking + cancellation/failure settlement
        └─ legacy event compatibility
    → POST /api/v1/assistant/ask/stream (SSE, existing route)
    → GET  /api/v1/assistant/runs/:id/stream?lastEventId=... (owner-scoped resume)
    → POST /api/v1/assistant/runs/:id/stop (owner-scoped cancellation)
    → AgentRunHub live subscribers + journal run activity snapshots
  Frontend
    → agent-stream.ts: SSE parser, reconnect with Last-Event-ID + exponential backoff
    → agent-activity.ts: reducer, event_id dedupe, sequence/run isolation, progress validation
    → AgentStatusPill / AgentActivityDrawer / AgentActivityTimeline (glowing active text)
```

No hidden chain-of-thought, credentials, raw tool arguments, URLs, internal stack traces, or tool
payload dumps are emitted. Status text is sanitised and capped at 50 characters.

## What changed from placeholder narration

Removed/disconnected paths:

- `statusForStep()` previously mapped passive workflow states (`CONTEXT_LOADING`,
  `INTENT_DETECTION`, `PLANNING`, `TOOL_SELECTION`, `RESULT_INSPECTION`,
  `EVIDENCE_VALIDATION`, `RESPONSE_GENERATION`) to generic copy such as
  "Understanding your request...", "Planning the best approach..." and
  "Preparing your final answer...". Those states now map to `null`; workflow `step()` calls no
  longer emit status events themselves.
- `run_started` no longer emits an "Understanding your request..." status.
- `done` no longer emits "Answer ready".
- Legacy `progress` events no longer create typed statuses; they only relay the legacy label for
  old clients.
- `beginAgentRequest()` in the frontend no longer seeds a fake status item. Before the first
  backend event the UI only shows connection state ("Connecting..."); the first narration comes
  from a real status/tool event.
- Status text now comes from `getToolStatus()`/`AgentEventEmitter` and is carried on both `tool`
  and `status` events.

## Real lifecycle instrumentation

- **AgentRuntimeService**: model generation emits `status(phase=model, "Generating response...")`
  before an actual model request; final streaming emits `status(phase=respond, "Writing your
response...")` when real answer tokens are produced. Tool calls emit typed `tool` started /
  completed / failed events plus matching status narration. Tool progress is passed through
  `ToolExecutionContext.reportProgress` (bound to the call's `operation_id`) into the emitter.
- **ToolRegistry / agent loop**: every executed tool receives `operationId` and `reportProgress`
  in its context; start/finish/failure events flow through the same emitter used by SSE.
- **WorkflowTools**: every `tools.call(...)` (evidence retrieval, session search, memory) emits
  real `tool_call_started`/`tool_call_finished` events with tool ids and durations, translated to
  typed `tool` events by the emitter.
- **Product tools (`product-tool-handlers.ts`)**: `analyze_product` reports the real pipeline job
  status and real `collected_review_count / requested_review_limit` counts as `progress` fields;
  `search_evidence` reports the real matched product count; `compare_products` reports the real
  comparison count. `search_products` / `web_search` report the actual marketplace/web search
  stage. No counts or percentages are fabricated.
- **Document analysis (`research-workflow.ts`)**: emits `document_analysis` start, real progress
  over the actual nonempty document lines (`current/total/unit=lines`) while processing, and
  completed/failed on finish.
- **Browser / external integrations**: instrumented at the tool lifecycle boundary. Where a tool
  exposes no granular callback, the real active operation label and elapsed timer remain displayed
  (no invented intermediate steps). Background analysis jobs use the real job status/counts above.
- **Cancellation/errors**: emitter tracks active operations and emits `cancelled`/`failed` tool
  events for any still-running operation when a run is cancelled/failed. Frontend terminal events
  also settle any leftover running items so nothing spins forever.

## Event protocol

Typed events are emitted alongside legacy events (`run_started`, `progress`, `tool_call_started`,
`tool_call_finished`, `assistant_delta`, `assistant_completed`, `run_failed`, `run_cancelled`) for
backward compatibility. New clients ignore duplicate legacy events after seeing the new protocol.
Every SSE frame includes `id: <event_id>` when available.

### Status

```json
{
  "type": "status",
  "event_id": "evt_1a2b3c4d_0006",
  "runId": "1a2b3c4d-...",
  "conversationId": "7e8f9a0b-...",
  "operation_id": "operation_001",
  "state": "running",
  "phase": "retrieve",
  "text": "Extracting customer reviews...",
  "progress": { "current": 240, "total": 1000, "unit": "reviews" },
  "timestamp": "2026-12-26T00:00:01.000Z",
  "sequence": 6
}
```

States: `pending`, `running`, `completed`, `failed`, `cancelled`. `progress` is only present when
supplied by the real tool and must contain finite non-negative integer `current <= total`, with
`total > 0`. Invalid or duplicate progress is rejected by the emitter.

### Tool

```json
{
  "type": "tool",
  "event_id": "evt_1a2b3c4d_0007",
  "runId": "1a2b3c4d-...",
  "conversationId": "7e8f9a0b-...",
  "tool_id": "operation_001",
  "operation_id": "operation_001",
  "tool_name": "review_extractor",
  "display_name": "Review Extraction",
  "phase": "retrieve",
  "text": "Extracting customer reviews...",
  "state": "running",
  "timestamp": "2026-12-26T00:00:02.000Z",
  "sequence": 7
}
```

Completion/failure adds `state: "completed" | "failed" | "cancelled"`, matching `text`, and
`duration_ms`. `operation_id` links progress status events to the actual tool operation.

### Content / Done / Error

```json
{ "type": "content", "event_id": "evt_...", "runId": "...", "delta": "Here is...", "timestamp": "..." }
{ "type": "done", "event_id": "evt_...", "runId": "...", "conversationId": "...", "message_id": "msg-1", "timestamp": "..." }
{ "type": "error", "event_id": "evt_err_...", "code": "AGENT_EXECUTION_ERROR", "message": "The operation could not be completed.", "timestamp": "..." }
```

### Tool-to-narration mapping (from backend, not frontend)

| Actual tool/operation                    | Running narration                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| `web_search`                             | `Searching the web...`                                                          |
| `search_products`                        | `Searching product listings...` (Amazon/Flipkart context when known)            |
| `agent_reach`                            | `Searching Agent Reach channels...` / channel-specific `Searching <channel>...` |
| `browser_exec` / `browser_open`          | `Opening relevant websites...`                                                  |
| `review_extractor` / `search_evidence`   | `Extracting customer reviews...`                                                |
| `analyze_product` / `product_analyzer`   | `Analyzing product information...`                                              |
| `compare_products` / `comparison_engine` | `Comparing available products...`                                               |
| `document_analysis`                      | `Analyzing your uploaded file...`                                               |
| `document_generator`                     | `Creating your research report...`                                              |
| `evidence`                               | `Reading collected reviews...`                                                  |
| `session_search`                         | `Searching your conversations...`                                               |
| `memory`                                 | `Saving your preference...`                                                     |
| unknown tool                             | `Running <approved human-readable display name>...`                             |

Dynamic counts only come from actual tool results/callbacks (job review counts, document line
counts, matched product counts). Unknown tools never expose internal function names or raw args.

## Reconnection & cancellation

- `POST /api/v1/assistant/ask/stream` — authenticated initial stream.
- `GET /api/v1/assistant/runs/:id/stream?lastEventId=evt_...` — authenticated, owner-scoped resume
  stream; accepts `Last-Event-ID` header and query parameter, replays persisted activity after the
  event id, subscribes to live events via `AgentRunHub`, and closes on terminal events.
  Unknown/cross-user runs return `404`; unauthenticated requests return `401`.
- Frontend reconnects with exponential backoff (capped at 8s, 5 attempts), filters legacy duplicates
  and deduplicates by `event_id`; stale different-run events and out-of-order sequences are ignored.
- Browser refresh recovery resumes the stream; a server restart with no live run reports
  `AGENT_EXECUTION_INTERRUPTED`.
- `POST /api/v1/assistant/runs/:id/stop` aborts the real run controller, emits cancelled tool/status
  events and `run_cancelled`, and closes resumable subscribers.

## Frontend state & visual design

- `AgentActivityState` tracks run/conversation ids, `activeOperationId`, `activeOperation`,
  `activeProgress`, `operationStatus`, status history, tool states, lifecycle, connection state,
  timers, streaming/cancellation state, seen event ids and last sequence.
- Simple conversations (no tools, no complex phases) show only a subtle completed generation pill
  and omit `.activity` history; complex/tool runs show the drawer/timeline.
- `.agent-narration-active` applies an animated blue/violet/lavender/brand-orange gradient directly
  to the **text** (with `background-clip: text`, restrained glow/text-shadow, smooth 200ms entry
  transition) in the pill, drawer, and timeline active step. Completed items lose the glow and
  become muted; failures use an accessible error color. Reduced-motion disables gradient movement
  and icon animations.
- Frontend development builds log event trace fields (runId, event_id, operation_id, type,
  sequence, source, state transition) and warn if running narration arrives without a valid
  execution trace. Production builds do not log these details.

## Persistence and observability

- No new database tables/migrations. Activity metadata is stored in existing owner-scoped journal
  run records (`events`, `lastEventId`, `state`, `trace`, `tools`), capped at 200 events per run.
  Content deltas are not journaled. Completed messages store bounded `activityEvents` in existing
  `model_metadata` (omitted for simple direct conversations).
- Structured backend logs cover run/tool lifecycle, rejected progress, stream connect/disconnect/
  resume/close, and cancel requests.

## Tests

- `agent-status.service.unit.test.ts`: mappings, unknown tool labels, no passive workflow
  narration, sanitisation, completion/failure copy.
- `agent-events.unit.test.ts`: ordering/unique ids, no generic statuses, progress validation/dedupe,
  failed tools, cancellation settlement, hub replay/isolation.
- `agent-narration.int.test.ts`: real research tool stream + resume/auth isolation; simple `yo`
  conversation with no tools/fake history; production document progress callback stream; multi-tool
  execution order.
- `agent-activity.unit.test.ts`: reducer lifecycle, progress, dedupe/out-of-order/previous-run
  rejection, failed-tool non-terminal handling, terminal settlement, simple conversation behavior.
- `agent-stream.unit.test.ts`: SSE parsing, new-protocol filtering, reconnect/Last-Event-ID.
- `activity-component.unit.test.ts`: pill/drawer/timeline rendering, glowing active classes,
  progress display, failed/completed states, simple conversation.
- Existing `pnpm test:agent` script covers SSE stop, retry, disconnect, recovery and replay.

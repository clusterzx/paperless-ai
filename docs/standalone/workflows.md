# Workflows

← [Overview](README.md)

## 1. Goal

Rules that act on documents automatically: **when** something happens (trigger), **if** the
document matches (conditions), **then** do something (actions). They work in both modes and replace
the prompt rules, which become a special case.

A workflow is either a list (trigger, conditions, actions in order) or a **graph** of steps with
branches (if / else, switch, error paths), like the node editors of n8n. Both run on the same
engine: a list runs as the graph trigger → conditions → actions (§7.5).

What should make them better than what users know:

* **Visible:** every run is logged with each condition and action, their results and duration.
* **Testable:** dry run against any document, showing exactly what would change.
* **AI-aware:** conditions and actions can ask the AI ("Is this an invoice above 500 €?",
  "Extract the contract end date into the custom field *End date*").
* **Safe:** loop protection, rate limits, attributable changes (change log), undo.

## 2. Model

Shared types in `src/shared/workflows.ts` (zod schema, like `src/shared/promptRules.ts`):

```ts
interface Workflow {
  id: number;
  libraryId: number | null;          // null = global (admins only)
  name: string;
  enabled: boolean;
  position: number;                  // order of evaluation within a trigger
  trigger: Trigger;
  conditions: ConditionGroup;        // all / any, nested
  actions: Action[];
  /** Do not evaluate later workflows of the same trigger for this document (prompt rule semantics). */
  stopAfterMatch: boolean;
  revision: number;
  suspendedReason: string | null;    // e.g. the owner lost access (access-control.md §6)
  /** The workflow as a graph; with one, `conditions` and `actions` are empty. */
  graph?: WorkflowGraph | null;
}

interface WorkflowGraph {
  nodes: GraphNode[];                // at most 100
  edges: { from: string; port: string; to: string }[];   // at most 300, no loops
}

type GraphNode = { id: string; name: string; position: { x: number; y: number } } & (
  | { kind: 'trigger' }                                       // exactly one; port next
  | { kind: 'condition'; conditions: ConditionGroup }         // ports true, false
  | { kind: 'switch'; value: string; cases: SwitchCase[] }    // ports case:<id>, default
  | { kind: 'action'; action: Action }                        // ports next, error
  | { kind: 'loop'; items: string; max: number }              // ports each, done
  | { kind: 'wait'; mode: 'duration' | 'until'; minutes: number; until: string }   // port next
);
```

The node id (`a-z`, `0-9`, `_`, starting with a letter) is also the name of the node's output in
templates: `{{nodes.<id>…}}`. A workflow of the list kind numbers its actions `a1`, `a2` …

## 3. Triggers

| Trigger | Fires | Notes |
| --- | --- | --- |
| `document.added` | after intake (built-in) / webhook or new id in the scan (companion) | filter by channel: upload, api, folder, mail, webdav |
| `analysis.before` | before each AI analysis of a document | only analysis-shaping actions (prompt, settings, model, skip); this is where prompt rules live |
| `document.processed` | after a successful AI analysis | the AI result is available to conditions |
| `document.updated` | after a change of selected fields | not fired by changes of the same workflow run (§7.4) |
| `document.version_added` | new file version (built-in) | |
| `schedule` | cron expression (`croner`, already a dependency) | evaluates a saved filter and runs per matching document (capped) |
| `date.reached` | a date field (document date, custom field, calendar event) ± offset reaches today | daily job; idempotent per (workflow, document, date) |
| `manual` | button on the document, bulk action in the list, API | |
| `ocr.finished` | an OCR run of a document ended | filter by outcome: `improved` (the text replaced a worse one), `kept` (the existing text was better), `failed`; data: `{{trigger.outcome}}`, `scoreBefore`, `scoreAfter`, `chars`, `pages`, `error` |
| `analysis.failed` | an AI analysis of a document failed | `finalOnly`: only when no attempt is left; data: `{{trigger.reason}}`, `attempts`, `maxAttempts`, `final` |
| `workflow.called` | the step "Start a workflow" of another workflow (§7.8) | data: `{{trigger.input}}`, `{{trigger.from.workflow}}`, `{{trigger.from.runId}}` |
| `webhook.incoming` | a call of `/api/hooks/workflows/<token>` (§7.7) | the documents come from the call (`documentId`, `documentIds`) or from a filter (tags, search, limit) like a schedule; data: `{{trigger.body…}}`, `{{trigger.query…}}`, `{{trigger.headers…}}` |

## 4. Conditions

`ConditionGroup = { op: 'all' | 'any'; items: (Condition | ConditionGroup)[] }`

| Condition | Source |
| --- | --- |
| tags any / all / none, correspondent, document type, storage path, owner, custom field set / equals / range | the existing `PromptRuleConditions` |
| library | built-in |
| channel (upload, api, folder, mail, webdav), mail sender / subject, folder path | intake hints |
| file name pattern, MIME type, page count | document |
| text contains / regex (current text) | document text |
| document date range, added within N days | document |
| AI processed yes / no, last analysis failed | processing state |
| **AI question** | `{ question: string, expect: boolean }` → one short structured LLM call (JSON `{ answer: boolean, reason: string }`, temperature 0) |
| value of the run | `{ left, op, right }`: a template (`{{nodes.lookup.status}}`, `{{trigger.outcome}}`) compared with a value: equals, contains, starts / ends with, matches (regex), `>` `≥` `<` `≤` (numbers, dates), empty | 

* Conditions are evaluated cheapest first. AI questions run last and only when everything else
  matched.
* AI answers are cached per (document id, `modified`, question hash), so re-evaluation and dry runs
  do not pay twice. Tokens are recorded in `usage` with feature `workflow`.
* Names are compared like Paperless names today (`normalizeName`).

## 5. Actions

| Action | Effect | Modes |
| --- | --- | --- |
| `set_title` | template, e.g. `{correspondent} – {document_type} {created_year}` | both |
| `add_tags` / `remove_tags` | create when missing (editor rights of the workflow scope) | both |
| `set_correspondent`, `set_document_type`, `set_storage_path` | | both |
| `set_custom_field` | value or template; a value that does not fit the type of the field fails the step and changes nothing | both |
| `assign_asn` | next free archive serial number in the library | both |
| `set_owner` | | both |
| `move_to_library` | target must be in the workflow's allowed list | built-in |
| `analyze` | with a library prompt, overrides (functions, restrictions, allowed lists) and model – the prompt rule action | both |
| `skip_analysis` | OCR and indexing only | both |
| `run_ocr` | force OCR | both |
| `ai_extract` | question → value into a custom field (typed, normalised like suggestions today); an answer that does not fit the type leaves the field as it is, the step is shown as skipped and the run goes on | both |
| `add_calendar_event` | from a date field + offset, with title template | both |
| `notify_email` | SMTP settings (new section `notifications.smtp`), template, recipients (users, groups, addresses) | both |
| `notify_webhook` | POST JSON (document summary, link, changes) with an HMAC signature header; presets for ntfy / Gotify | both |
| `notify_inapp` | notification in the UI for users / groups | both |
| `move_to_trash` | needs an explicit confirmation flag in the editor | both |
| `http_request` | method, URL, query parameters, headers (values can be marked secret), body (JSON or text), time limit (≤ 60 s), response as JSON or text; the response is the output | both |
| `run_code` | JavaScript in the QuickJS sandbox (no network, no files, 64 MB, ≤ 30 s): gets `{ document, trigger, nodes, vars }` (the document with its text), what it returns is the output (≤ 1 MB) | both |
| `set_variable` | names and values (templates); later steps read `{{vars.<name>}}` | both |
| `run_workflow` | start another workflow (trigger "started by another workflow") for this document or the one a template names, with data (text or JSON) as `{{trigger.input}}` | both |

* Every action has an **output** that later steps read as `{{nodes.<id>…}}`: the response of an
  HTTP request (`status`, `ok`, `headers` without cookies, `body`), the return value of code, the
  values of variables, the field changes or details of the other actions.
* `notify_email`, `notify_webhook` and `http_request` are marked **cannot be undone** in the editor,
  the test and the run log: what they send leaves Paperless-AI.
* Names in `add_tags`, `remove_tags`, `set_correspondent`, `set_document_type`, `set_storage_path`
  and `set_owner` may be `{{…}}` templates (only those, so a `{` in a real name stays as it is); a
  list (e.g. from code) gives several tags.

* Actions run in order. A failing action stops the run (later actions are skipped, the run is
  `failed`). Writes that succeeded stay and are visible in the change log, and they can be undone
  together (`ref = 'run:<id>'`).
* All field writes of one run are combined into **one** `updateDocument` call where possible
  (one event, one `modified` change).

## 6. Storage

```sql
CREATE TABLE workflows (
  id INTEGER PRIMARY KEY,
  library_id INTEGER REFERENCES libraries(id) ON DELETE CASCADE,   -- NULL = global
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL,
  trigger TEXT NOT NULL,             -- JSON
  conditions TEXT NOT NULL,          -- JSON
  actions TEXT NOT NULL,             -- JSON
  stop_after_match INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  allowed_libraries TEXT,            -- JSON, targets of move_to_library (validated on save)
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  suspended_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE workflow_revisions (    -- every saved version, runs reference (workflow_id, revision)
  workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  definition TEXT NOT NULL,
  saved_by INTEGER,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, revision)
) WITHOUT ROWID;

CREATE TABLE workflow_runs (
  id INTEGER PRIMARY KEY,
  workflow_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  document_id INTEGER,
  trigger TEXT NOT NULL,
  trigger_key TEXT,                  -- idempotency for schedule / date.reached, e.g. '2026-12-01'
  parent_run_id INTEGER,             -- chain depth (§7.4)
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'skipped', 'not_matched')),
  dry_run INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  queued_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE UNIQUE INDEX workflow_runs_once ON workflow_runs(workflow_id, document_id, trigger_key) WHERE trigger_key IS NOT NULL;
CREATE INDEX workflow_runs_document ON workflow_runs(document_id, id);
CREATE INDEX workflow_runs_workflow ON workflow_runs(workflow_id, id);
CREATE INDEX workflow_runs_queue ON workflow_runs(status, queued_at) WHERE status IN ('queued', 'running');

CREATE TABLE workflow_run_steps (
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('condition', 'action')),   -- a switch is a condition step
  name TEXT NOT NULL,
  status TEXT NOT NULL,              -- matched | not_matched | done | failed | skipped
  details TEXT NOT NULL DEFAULT '{}',-- JSON: values compared, AI answer + reason, patch applied, HTTP status …
  duration_ms INTEGER,
  PRIMARY KEY (run_id, idx)
) WITHOUT ROWID;
```

Migration 30 adds `workflows.graph` (JSON of the graph, `NULL` for a list) and
`workflow_run_steps.node` (the graph node of a step). Migration 31 adds
`workflow_runs.resume_at` / `state` (waiting runs) and the table `workflow_credentials`.

Run retention: successful runs 90 days, failed runs 1 year (settings).

## 7. Execution

### 7.1 Engine

`src/server/workflows/engine.ts` subscribes to the document event bus
([architecture.md](architecture.md#5-document-event-bus)):

* For each event, the enabled workflows of the matching trigger and of the document's library (plus
  global ones) are selected in `position` order and inserted as `queued` runs.
* A worker loop (concurrency 2, setting) takes queued runs. On start, runs left `running` by a
  crash go back to `queued`. Actions are written so that repeating them is harmless: setting
  fields is idempotent, notifications record their delivery in the step.
* Retries: external actions (webhook, e-mail) up to 3 times with back-off. Field writes are not
  retried. A conflict is reported instead.

### 7.2 Interplay with the processing engine

```
document.added ─▶ workflows (trigger document.added)            e.g. move to library, tags from mail sender
             └─▶ engine job ─▶ analysis.before workflows ─▶ AI analysis ─▶ apply
                                (synchronous, in the job)                 └─▶ document.processed ─▶ workflows
```

* `analysis.before` is evaluated **inside** the processing job, synchronously, exactly where
  `processing/promptRules.ts` is evaluated today. The result is a copy of the processing settings
  (prompt, functions, restrictions, allowed lists, model) or `skip`. Prompt building, planning and
  the calendar use that copy, so nothing else changes.
* For `document.added`, the engine job waits until the workflows of that trigger have finished
  (bounded by a timeout), so a workflow can still move the document or set `skip_analysis` before
  the AI runs.

### 7.3 Templates

`{title}`, `{correspondent}`, `{document_type}`, `{created}`, `{created_year}`, `{created_month}`,
`{added}`, `{field:<name>}`, `{library}`, `{asn}`, `{mail_from}`, `{mail_subject}`, `{filename}`
(also written `{{title}}` as in folder templates), and paths into the data of the run
(`src/server/workflows/templates.ts`):

| Path | Value |
| --- | --- |
| `{{document.title}}`, `.correspondent`, `.document_type`, `.storage_path`, `.tags`, `.created`, `.added`, `.asn`, `.library`, `.mime_type`, `.page_count`, `.url`, `.custom_fields.<name>`, `.content` | the document, with names instead of ids |
| `{{trigger.<key>}}` | the data of the trigger (§3) |
| `{{nodes.<id>.<path>}}` | the output of a step, e.g. `{{nodes.lookup.body.items[0].name}}`, `{{nodes.x["a b"]}}` |
| `{{vars.<name>}}` | a variable |
| `{{loop.item}}`, `{{loop.index}}`, `{{loop.count}}` | inside "for each": the element, its index (from 0), the number of elements |
| `{{workflow.name}}`, `{{run.id}}`, `{{now}}`, `{{today}}` | |

* A path that leads nowhere gives an empty text; objects and lists are inserted as JSON. There is
  no expression language: computing is done by a code step.
* Templates are filled in one pass, so a value containing `{asn}` is not read as a placeholder.
* The JSON body of an HTTP request stays valid JSON: inside quotes a value is escaped
  (`"title": "{{document.title}}"`), outside them it is inserted as JSON (`"tags": {{document.tags}}`).
* A variable whose value is exactly one `{{path}}` keeps the type of that value (a number, a list).

### 7.4 Loop protection

* Every write of a run carries `ChangeOrigin { actor: 'workflow', actorId: workflowId, runId }`.
* `document.updated` caused by a run does **not** trigger the same workflow again.
* Chains (workflow A's change triggers B) are limited to depth 3 via `parent_run_id`. Deeper runs
  are `skipped` with the reason.
* "OCR finished" and "analysis failed" of an OCR run or analysis a workflow queued belong to that
  run: they count for the chain depth and do not start the same workflow again (a workflow that
  runs OCR when OCR kept the text does not loop).
* At most 10 runs per (workflow, document) per hour, more are `skipped` and shown as a warning on
  the workflow.

### 7.5 Graphs

`src/server/workflows/graph.ts` runs a graph; a workflow of the list kind runs as the graph
trigger → conditions (when there are any) → actions (`linearToGraph`), so both kinds behave the same.

* A run starts at the trigger and follows the connections forward, depth first. When an output leads
  to several nodes, they run one after the other, top to bottom (then left to right) on the canvas.
* **If / else:** the conditions are evaluated as in §4; port `true` or `false`. **Switch:** the value
  (a template) is compared with each case in order (the comparisons of the value condition); the
  first that matches gives `case:<id>`, none `default`.
* **Error path:** when an action fails and its `error` output is connected, the run goes on there
  (the output of the failed step is `{ error, response? }`); otherwise the run fails as before.
* Field changes are still combined into one write until a step of another kind, a condition (it
  reads the document as changed so far) or the end. A field change with an error path is written
  at once, so its failure takes that path.
* **Not matched:** a run in which a condition (or a switch without a matching case) ended the path
  before any action that does more than compute (code and variables only compute) is
  `not_matched`, like a list whose conditions do not match.
* **Stop after match** applies when the first such action runs or a condition matches.
* **For each element** (`loop`): its list is a template that gives a list (the output of an HTTP
  request or code, `{{document.tags}}`, `{{trigger.body.items}}`). The steps after `each` run once
  per element (at most `max`, ≤ 500), then the run goes on at `done`; its output is
  `{ count, items }`. Something else than a list fails the step.
* **Wait** (`wait`): some minutes (≤ 30 days) or until a date / date and time (a template; a date
  means midnight, local time; a time in the past does not wait). Field changes are written first;
  the run stays `queued` with `resume_at` and `state` (the steps still to run, the outputs and
  variables) and goes on when its time has come, also after a restart (checked every 30 s). A
  test does not wait. Waiting inside "for each" is refused when saving. A waiting run can be
  cancelled in the run log (*Stop waiting*, `POST /api/workflows/runs/:id/cancel`); it does not go
  on once its workflow is switched off, and "stop after match" of a later workflow leaves it alone.
* Limits: 1,000 steps and 5 minutes per run (a waiting run gets 5 minutes again when it goes on),
  100 HTTP requests per run; graphs have no cycles (checked when saved, together with ids, ports
  and the one trigger) - repeating is what "for each" does.

### 7.6 Security

* **Only administrators build workflows** (create, change, delete, test changes): a workflow can call
  other services and run code. Library workflows that owners built before keep running with the
  rights of their library (access-control.md §6). Members see the workflows of their libraries;
  owners and editors run them by hand.
* **Network access** of `http_request` (Settings → Notifications → Workflows: network access,
  `PAPERLESS_AI_WORKFLOW_HTTP_ACCESS`, `PAPERLESS_AI_WORKFLOW_HTTP_ALLOWED_HOSTS`): public addresses
  only (default), the local network only (private ranges, this host), both, or none; optionally only
  listed hosts (`api.example.com`, `*.example.org`, IP addresses). Link-local and reserved addresses
  (169.254.0.0/16 with cloud metadata services, multicast, documentation ranges …) are never
  reachable. The address is checked after the name is resolved, at connect time, and the connection
  goes to the checked address (no DNS rebinding); IPv4 addresses inside IPv6 ones (mapped, NAT64,
  6to4) count as what they are. Redirects (at most 3) are checked again; credentials are not sent
  on to another origin. Responses are limited to 2 MB. `notify_webhook` keeps its own rules.
* **Credentials** (Settings → Notifications → Workflows: credentials, administrators,
  `/api/workflows/credentials`): a bearer token, a user name and password (HTTP Basic), a header
  or a query parameter, stored encrypted (AES-256-GCM, key derived from the instance secret, like
  stored mail passwords) in `workflow_credentials`. An HTTP request names one (`credentialId`);
  the secret is put into the request on the server and never sent on to another origin by a
  redirect. The API lists them without their secrets (and which workflows use them); one in use
  cannot be deleted; changing one without a secret keeps the stored one. A new instance secret
  makes them unreadable (shown, and the request says so).
* **Secrets:** header and query values marked secret, the address of an HTTP request (path and
  query) and the token of an incoming webhook are shown only to administrators. The run log keeps
  method, address without query and status of a request, never header values; responses of
  requests marked *sensitive* are not kept. Run steps keep outputs up to 4,000 characters.
* **Code** runs in QuickJS (the sandbox of the external API transform): no Node.js, no network, no
  files, 64 MB, a time limit; it sees only the JSON it gets.
* **Test (dry run):** code runs, HTTP requests that only read (GET, HEAD) are sent, others only when
  an administrator asks for it (`liveHttp`). Outputs of the steps are shown to administrators only.

### 7.7 Incoming webhooks

A workflow with the trigger `webhook.incoming` gets an address when it is saved:
`POST` (or `GET`) `/api/hooks/workflows/<token>`. The token (32 random bytes, base64url) is the
secret: anyone with the address can start the workflow. `POST /api/workflows/:id/webhook-token`
gives a new address, the old one stops working; a disabled workflow has none.

* Documents: `documentId` / `documentIds` in a JSON body or the query (at most 100), only those the
  workflow may see; without them, the documents of the trigger's filter (tags, search, limit). With
  neither the call is refused (400).
* The body (JSON or text, at most 64 KB kept), the query and the headers `content-type`,
  `user-agent` and `x-*` are the trigger data. The answer is `202 { queued, runs, skipped }`.
* 60 calls per minute per client; the usual run limits apply (10 runs per workflow and document per
  hour, chain depth).

### 7.8 Starting other workflows

`run_workflow` queues a run of another workflow with the trigger `workflow.called` (whatever trigger
that workflow has otherwise; workflows meant only for this use that trigger). The called workflow
must be enabled; a library workflow starts only workflows of its own library (checked when saved
and when it runs), and the document must be one the calling workflow may see. The run counts as
a child of the calling run: chains end at depth 3 (also a workflow starting itself), and the
rate limit per workflow and document applies. It runs on its own; the step's output is
`{ runId, workflow, documentId }`.

### 7.9 Templates

The workflows page offers templates (`src/web/lib/workflowTemplates.ts`) that open as a new
workflow on the canvas: check documents whose OCR did not help (#1135), report analyses that gave
up, read the amount of invoices, remind of due dates (wait), look up a customer number in another
system (HTTP with a credential, error path), tag documents from another system (incoming
webhook, for each), find the IBAN in the text (code). Names of tags, fields and addresses are
examples to adjust. A test checks that every template is a valid workflow.

## 8. Prompt rules become workflows

Migration in M6 (once, when the schema is created):

| Prompt rule | Workflow |
| --- | --- |
| order in `processing.promptRules` | `position` |
| `enabled`, `name` | same |
| `match` (tags any/all, types, correspondents, storage paths, owners, custom field) | `conditions` (all) |
| `prompt` + `overrides` (functions, custom fields, restrictions, allowed lists, model) | action `analyze` |
| first matching rule wins | `trigger = analysis.before`, `stopAfterMatch = true` |

* `history.prompt_id / prompt_name` keep working. Runs also link to the history entry.
* Rules pinned by the environment variable (`PromptRulesInfo.locked`) become read-only workflows
  generated at start-up and are not stored.
* A webhook/API `prompt` still skips them, as today.
* The prompt rules page stays as a simplified view on `analysis.before` workflows (open question Q2).
* Test: the existing `test/integration/promptRules.test.ts` cases run against the migrated
  workflows and must give the same results.

## 9. Companion mode

* Triggers come from the event bus as described in the architecture. Changes made directly in
  Paperless-ngx are seen with the scan delay.
* Actions write through the Paperless-ngx API. `move_to_library` and version triggers are not
  available (capabilities).
* Paperless-ngx has workflows of its own (consumption, added, updated). The UI explains the
  difference. Paperless-ngx workflows act at consumption time, Paperless-AI workflows can use the
  AI result and AI conditions. Both writing the same field is a configuration error the dry run
  makes visible.

## 10. UI

* **Workflows page:** list per library (+ global), drag to reorder, enable / disable, last run
  status, runs in the last 7 days, warnings (suspended, rate limited, failing).
* **Canvas** (`src/web/components/workflowCanvas.tsx`, React Flow): the workflow as nodes joined by
  connections, like a node editor. New workflows start here with their trigger.
  * Nodes are cards with an icon (colour by kind: trigger, logic, document, AI, notify, data), their
    name and a short summary; the trigger has a rounded left side. Inputs are on the left, outputs
    on the right with their label (*yes* / *no*, the cases of a switch, *otherwise*); the error
    output is at the bottom, its connections are dashed and red. A dot marks steps whose effect
    cannot be undone.
  * **Adding:** "+" at a free output opens the list of steps (with search, grouped: logic, change
    the document, AI and OCR, notify, data and code) and connects the new step there; *Add a step*
    places one without a connection. Outputs are connected by dragging; connections that would
    close a loop or lead into the trigger are refused. A selected connection or node is removed
    with its button or the Delete key.
  * **Settings:** a click on a node opens its settings at the side: the forms of the list editor
    (trigger, conditions, actions), the cases of a switch, the name of its output
    (`{{nodes.<id>}}`) and the placeholders it can use (document, trigger, earlier steps with the
    keys of their last output, variables); a click copies one.
  * **Test and past runs:** the test with a document marks on each node whether it ran, failed or
    took the "no" path, and shows its output in the settings; the same for a past run chosen in
    the toolbar (from its run steps). Steps that did not run are faded.
  * A save the server refuses names the step and opens its settings.
* **List:** the three columns *When* / *If* / *Then* of the first version, for workflows without
  branches (and for prompt rules, which are lists). The condition builder reuses the components of
  the prompt rules editor (`src/web/components/promptRules.tsx`), and the analysis action reuses
  its overrides form. Each action shows the name of its output (`{{nodes.a1}}`) and whether what
  it sends can be undone. A list can be opened on the canvas; a graph without branches can be shown
  as a list again.
* **Dry run:** pick a document (document picker) → shows each condition with the compared values,
  the AI answer with its reason, the outputs of the steps and the resulting patch as a diff.
  Nothing is written. AI conditions are really evaluated (tokens shown). An *Analyse* action is
  really made as well, once, after the other steps, and the changes it would make are shown; names
  that do not exist yet are listed, not created.
* **Run log:** per workflow and per document (Document → Activity tab, merged with the change log),
  with each step's details. Failed runs can be re-run.
* **Bulk:** "Run workflow…" on a selection in the document list (manual trigger).

## 11. Tests

* Unit: condition evaluation (all types, nesting), templates, loop protection, idempotency keys,
  graph checks, the network guard (address classes, IPv4 in IPv6, allowlists).
* Integration (mock LLM, mock Paperless and built-in): trigger → run → change log, `analysis.before`
  shaping the prompt, AI condition caching, crash recovery of `running` runs, webhook retries,
  the prompt rules migration giving identical results; graphs with branches, switch, HTTP requests
  (network access, redirects, secrets), code (time limit, error path), incoming webhooks, the
  triggers `ocr.finished` and `analysis.failed` (`test/integration/workflowGraph.test.ts`).

## 12. Implementation notes (M6)

Code: `src/shared/workflows.ts` (types), `src/server/workflows/` (`schema.ts`, `storage.ts`,
`evaluate.ts`, `actions.ts`, `notify.ts`, `analysis.ts`, `promptRules.ts`, `engine.ts`),
`src/server/routes/workflows.ts`, `src/web/pages/Workflows.tsx`, `src/web/components/workflowEditor.tsx`.
Tests: `test/integration/workflows.test.ts`, `test/integration/promptRules.test.ts` (unchanged,
now running on workflows), E2E "builds a workflow, tests it and runs it".

Decisions made while building it:

* **Prompt rules:** rules in `config.json` (older versions, or anything that writes them there) are
  moved into workflows when the app starts or the configuration changes, then removed from the
  configuration. `/api/prompt-rules` is a view on the global `analysis.before` workflows that have
  the rule shape; others are counted (`otherWorkflows`) and edited on the Workflows page. Rules from
  `PROMPT_RULES` stay virtual and read-only (negative ids).
* **Runs of `analysis.before`** are recorded only when they matched (they would otherwise create a
  row per workflow for every analysis). Runs that did not match are kept 7 days, successful ones 90,
  failed ones 365 (`workflows.*RetentionDays`).
* **Order:** runs of one document are taken one after the other (the queue never runs two runs of a
  document at the same time); "stop after a match" skips the queued runs of the same event.
* **Manual runs** work for every workflow, whatever its trigger (button on the document, bulk
  action "Workflow…", `POST /api/workflows/:id/run`).
* **Undo of a run:** built-in archive – its change log entries (`ref = run:<id>`) are undone
  together; companion mode – the change is in the History (source `workflow`) and undone there.
* **Rights:** global workflows – administrators; library workflows – owners. Webhooks only by
  administrators (requests to the network of the server). Notifications reach only people who may
  read the document. A workflow whose creator is no longer an owner is suspended at its next run.
  Everyone else sees a webhook only with its host (no path, query or secret) and tests only the
  saved version of a workflow (`workflowId`); an unsaved one is tested by those who may save it.
* **Patterns:** a regular expression runs at most 0.5 s per document (then the condition does not
  match and the step says why); file name patterns (`*`, `?`) are matched without backtracking.
* **AI:** questions and extraction send the title, correspondent, type, date and up to ~6,000
  tokens of the text; the answers are cached per document version and question. Tested against
  the OpenAI API (gpt-5-mini): open invoices above 50 € recognised, a paid café receipt and a
  termination letter rejected with reasons, the amount extracted into a monetary field.
* Not in this version: drag and drop in the list (up/down buttons instead), a library list per
  mail rule, IMAP IDLE.

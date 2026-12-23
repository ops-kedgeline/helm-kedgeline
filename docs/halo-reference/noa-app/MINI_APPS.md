# Mini-apps (programs)

Mini-apps are small user-built workflows that run on the phone and use Halo for
display, camera, microphone and motion. In code they are called **programs**.
The backend is the Django REST API (JWT auth through `ApiClient`).

## 1. What it does

- A user builds a mini-app as a list of steps (nodes) in the guided editor, or
  asks Noa to build one by voice.
- The app runs the steps in order on the phone. Some steps talk to Halo over
  BLE, some run on-device models, and some call the server.
- Users can publish a mini-app to the Store, install other people's apps,
  remix (duplicate) them, like, report and share a link to a Store listing.

## 2. Concepts

| Term | Meaning | Where |
|------|---------|-------|
| Program | One mini-app: name, description, tags, version, publish state, plus its graph. | `Program` in `lib/features/programs/models/program_models.dart` |
| Node | One step. Has `type`, `label`, `config` (a JSON map) and a position. | `SimpleNode` in `lib/features/programs/simple/simple_graph.dart` |
| Port | Edge id on the graph (`input_data`, `input`, `image_input`, `audio_input`). | `NodePortIds` in `lib/core/constants/node_port_ids.dart` |
| Slot | A config field that takes a `{{key}}` template from an earlier step (for example `textInputPath`, `imageInputPath`, `audioInputPath`). | `NodeCapabilityCatalog.slotFieldsFor` |
| Output key | A key a step puts into the run context (for example `imageBytes`, `noaResult`, `transcript`). | `NodeOutputKeys`, `NodeDisplayInfo.outputKeys` |
| Run | One pass of `SimpleProgramExecutor.run` over the graph. | `lib/features/programs/simple/simple_program_executor.dart` |
| Catalog | The Store list: published programs from all authors. | `publishedProgramsCatalogProvider` |
| Fork | A Library copy installed from a Store listing. It keeps `forkedFromId` and `forkedFromVersion`. | `LibraryPage._doInstallProgram` |

Run order comes from `SimpleGraph.topologicalOrder`: edges first, then the
node's vertical position for ties.

The graph is also stored as a JSON blob in `flnodesProject` (the name is
historical). The editor itself is the guided editor; there is no `fl_nodes`
package in `pubspec.yaml`.

## 3. Main files

| Path | Role |
|------|------|
| `lib/core/constants/node_type_ids.dart` | `NodeTypeIds.all`: supported node types. Also `StoreTags`. |
| `lib/core/constants/legacy_node_type_ids.dart` | Old type strings kept for ingest and routing (`camera`, `microphone`, `imu`, `frame_display`, ...). |
| `lib/core/constants/removed_program_node_types.dart` | `RemovedProgramNodeTypes`: flow-control and retired types stripped on load. |
| `lib/core/constants/node_config_classes.dart`, `node_field_keys.dart`, `node_config_values.dart`, `node_enums.dart` | Per-type config fields, keys, default values and enums. |
| `lib/core/constants/program_config_constants.dart` | `ProgramConstants.normalizeNodePayload`: type folding and config defaults. |
| `lib/core/utils/case_normalize.dart` | `CaseNormalize`: snake_case to camelCase, legacy aliases, AI type folding. |
| `lib/core/utils/program_config_migrate.dart` | `ProgramConfigMigrate`: rewrites old config values and templates. |
| `lib/features/programs/guided/guided_program_editor.dart` | The editor screen (`GuidedProgramEditor`). |
| `lib/features/programs/ui/pages/guided_node_detail_screen.dart` | Edit one step. |
| `lib/features/programs/simple/components/node_models.dart` | `NodeDisplayRegistry`: names, icons, output keys, hardware needs. |
| `lib/features/programs/catalog/node_capability_catalog.dart` | Slot fields, output keys and template checks. |
| `lib/features/programs/services/graph_auto_wire_service.dart` | Fills empty slots from the nearest compatible earlier step. |
| `lib/features/programs/simple/simple_graph_provider.dart` | Graph state; loads, filters and saves nodes. |
| `lib/features/programs/providers/program_nodes_provider.dart` | Node CRUD against the server. |
| `lib/features/programs/services/program_run_preparer.dart` | Flush saves, auto-wire, validate, then run. |
| `lib/features/programs/simple/simple_program_executor.dart` | `SimpleProgramExecutor`: the run loop. |
| `lib/features/programs/simple/program_executor/` | Executor parts: `executor_routing`, `executor_http`, `executor_speech`, `executor_play_media`, `executor_templates`, `executor_wiring`, `executor_context`, `executor_session`, `executor_failures`. |
| `lib/features/programs/simple/executors/` | `SimpleDeviceExecutor` (Halo), `SimpleDataProcessor` (Save to Device), `SimpleFilePicker`. |
| `lib/services/node_exec_service.dart` | `NodeExecService`: server-side step execution. |
| `lib/core/api/program_cloud_audio.dart` | Cloud STT/TTS result types and the STT size limit. |
| `lib/features/programs/simple/constants/cloud_upload_limits.dart` | `CloudUploadLimits`: size checks for server steps. |
| `lib/features/programs/services/programs_publish_service.dart` | Publish, version, duplicate, unpublish, like. |
| `lib/features/library/ui/pages/library_page.dart` | Library and Store tabs, install, create. |
| `lib/features/programs/utils/program_share.dart` | Store share link. |
| `lib/features/programs/simple/utils/share_bytes_to_phone.dart` | Save a run output through the system share sheet. |

Note: most files under `lib/features/library/widgets/` and
`lib/features/library/display_stress/` are developer tool panels, not mini-app code.

## 4. Node types

Checked against `NodeTypeIds.all`, `NodeDisplayRegistry.nodes` and
`_shouldExecuteLocally` / `_executeLocally` in
`program_executor/executor_routing.dart`.

| Type id | UI name | What it does | Needs Halo? | Runs where |
|---------|---------|--------------|-------------|------------|
| `deviceControl` | Show on Glasses / Take Photo / Record Audio / Motion Sensor | Picks a Halo action by `config.category`: `display`, `camera`, `microphone`, `imu`. Other categories (`battery`, `connectivity`, `location`) throw "not supported". | Yes. Throws "No device connected" without one. | Phone + Halo (`SimpleDeviceExecutor`) |
| `webhookTrigger` | Incoming Webhook | Waits for an inbound webhook, then passes its JSON on as `webhookPayload` / `payload`. | No | Phone waits; event arrives from the server |
| `httpApi` | Call API | HTTP request from the phone. Sends multipart when earlier image or audio bytes exist (opt out with `attachImage` / `attachAudio`). | No | Phone (`_executeHttpLocally`) |
| `n8n` | n8n Webhook | POST to an n8n webhook. Same path as `httpApi`. | No | Phone |
| `openclaw` | Agent | POST instructions to the user's agent webhook. Output `agentResponse`. | No | Phone (`_executeOpenclaw`) |
| `noaAi` | Ask Noa | Multimodal AI on a prompt plus optional image and audio. Output `noaResult`. | No | Server |
| `aiImageEdit` | Generate Image | Make or edit an image. Output `editedImage`. | No | Server |
| `tts` | Speak Text | Speaks text with on-device TTS. Falls back to cloud TTS. Skipped during a phone call. | No | Phone; audio plays on the Halo or phone route |
| `stt` | Transcribe Audio | On-device Whisper. Falls back to cloud STT. Output `transcript`. | No | Phone, else server |
| `caption` | Describe Image | On-device vision model. Never cloud. Fails when `VlmCapability.isSupported()` is false. Output `caption`. | No | Phone |
| `playMedia` | View Media | Shows photos, plays audio or shows text from earlier steps on the phone. | No | Phone |
| `saveFile` | Save to Device | Writes a temp file and opens the system share sheet. | No | Phone |
| `pickFile` | Pick File | Asks the user to pick an image or a text file on every run (`fileKind`). | No | Phone |
| `aiText`, `aiTranslate`, `aiTool` | Legacy | Folded into `noaAi` (`CaseNormalize.consolidatedCloudAiTypes`). | No | Server |
| `aiImage` | Legacy | Folded into `aiImageEdit`. | No | Server |
| `transcribe` | Legacy alias | Mapped to `stt` (`CaseNormalize.legacyTypeAliases`). | No | As `stt` |

Removed types (`RemovedProgramNodeTypes.ids`): `trigger`, `narrativeAi`,
`waitFor`, `loop`, `conditional`, `transform`, `filter`, `merge`, plus snake_case
and `deviceEvent` aliases. `SimpleGraphNotifier` drops them when a graph loads.

Per-step error policy is `config.onError`: `throw` (default), `continue` or
`stop` (`NodeConfigValues.errorPolicy*`).

### How steps reach Halo and the phone

- **Display:** `SimpleDeviceExecutor._display` shows a wired image first, then
  text, through `displayControllerProvider`.
- **Camera:** `_camera` captures with `RxPhoto`. Quality and resolution come
  from config, with Halo or Frame defaults in `DevicePhotoDefaults`.
- **Microphone:** `_microphone` records or stops through `haloDeviceBusProvider`.
  Before a mic step, `_executeLocally` shows the listening indicator on Halo.
- **Motion:** `_imu` waits for Halo to wake, then sends `imuReadFlag` and reads
  one `IMU:{json}` line back (`requestLine`). It does not send REPL strings.
- **Speaker:** TTS uses `ttsAudioServiceProvider`. Cloud TTS calls
  `playWavBytes`, which uses the same Halo or phone route as on-device TTS.
- **Start and end of a run:** the run shows a "running" screen on Halo and
  pauses the Noa conversation (`startExecution`). At the end, if the app has no
  display step, the newest image or text can be shown on Halo. This is the
  per-app "Show result on Halo" switch, stored on the phone only
  (`mini_app_halo_result_pref.dart`).

### Auto-wire and template checks

- A step's "earlier steps" are the steps before it in run order plus every
  step that reaches it by edges (`NodeCapabilityCatalog.upstreamNodeIds`).
  `validateGraphIssues` checks each `{{...}}` against those steps.
- `GraphAutoWireService.autoWireProgram` walks the run order, skips the first
  step, and fills each empty slot from the nearest earlier step whose output
  fits the slot type (`text`, `image`, `audio`, `any`;
  `GuidedEditorKeys.slotFieldTypes`).
- Config keeps two lists: `__autoSlots__` (fields the app filled, so it may
  refill or clear them) and `__userCleared__` (fields the user emptied, never
  refilled). A value the user typed is never replaced.
- An auto-filled field whose source step is gone is cleared.
- Show on Glasses takes only what the step right before it made (text or
  image), not something from further back.
- For a text slot after Call API, n8n, Agent or Incoming Webhook, the editor
  pass uses the last live result to pick a JSON text leaf
  (`GraphAutoWireLiveResult.complexJsonNodeTypes`).
- The editor pass saves its changes. The pre-run pass in `ProgramRunPreparer`
  uses `persist: false`, so it changes only that run.

### AI suggestions

`AiSuggestions` and the ghost-node code in
`simple/graph/simple_graph_suggestions_mixin.dart` exist, but
`AiSuggestionsService` is a stub that returns no rows. AI building of whole apps
goes through `/api/programs/requests/` (see Flows).

## 5. Server contract

Paths from `ApiEndpoints` in `lib/core/api/endpoints.dart`. Calls are in
`ProgramsRepository`, `ProgramsApiRepository`, `ProgramWebhooksRepository` and
`ProgramCloudAudioRepository` under `lib/core/api/repositories/`.

| Path | Method | App sends | App reads |
|------|--------|-----------|-----------|
| `/api/programs/` | GET | none | List of the user's programs (`listPrograms`) |
| `/api/programs/?published=true` | GET | query `published=true` | Store catalog (`listPublishedPrograms`) |
| `/api/programs/` | POST | `id`, `userId`, `name`, `description`, `icon`, `color`, `active`, `favorite`, `published`, `version`, `flnodesProject` (JSON string), `originalAuthorId` | Created row; id may differ (`resolveProgramIdFromApiResponse`) |
| `/api/programs/{id}/` | GET / PATCH / DELETE | PATCH: partial fields, for example `name`, `tags`, `flnodesProject`, `published: false` | Program row |
| `/api/programs/requests/` | POST | `programName`, `description`, optional `notes`, optional `programId` (edit an owned app) | `id`, `status`, `payload`, `program_id`, `created_at` (`MiniappJobResult`) |
| `/api/programs/requests/` | GET | none | In-flight jobs |
| `/api/programs/{id}/nodes/` | GET / POST | POST: `userId`, `programId`, `nodeId`, `idName`, `type`, `label`, `noaConfig`, `x`, `y`, `connections`, `ports`, `fields`, `state`, `offset` | Node rows (`ProgramNodes`) |
| `/api/programs/{id}/nodes/{nodeId}/` | GET / PATCH / DELETE | PATCH: same fields as create, all optional | Node row |
| `/api/programs/{id}/nodes/{nodeId}/` | POST | Node update only (`postNode`). It does not run the node. | Node row |
| `/api/programs/{id}/nodes/{nodeId}/execute/` | POST | `node`, `context`, `programId`, `userId`, optional `attachments` (base64 media) | `ok`, `success`, `output`, `metadata`, `error` |
| `/api/programs/{id}/connections/` | POST | `userId`, `programId`, `sourceNodeId`, `targetNodeId`, optional `connectionType`, `version` | Connection row |
| `/api/programs/{id}/connections/{connectionId}/` | DELETE | none | none |
| `/api/programs/{id}/webhooks/` | GET / POST | POST: `name`, `nodeId`, `apiKeyId`, `enabled` | `ProgramWebhook` |
| `/api/programs/{id}/webhooks/{webhookId}/` | PATCH / DELETE | partial webhook fields | `ProgramWebhook` |
| `/api/programs/{id}/submit-publish/` | POST | optional `remark` | Publish state; `ok: false` with `error` is a failure |
| `/api/programs/{id}/review-publish/` | POST | `status`, optional `remark` | Moderator tool; not used in the author flow |
| `/api/programs/{id}/version/` | PUT | `version`, `notifyDownloaders`, optional `nodes` | Updated listing |
| `/api/programs/{id}/download/` | POST | `autoUpdate` | New Library copy |
| `/api/programs/{id}/duplicate/` | POST | none | `id` of the copy |
| `/api/programs/{id}/like/` | POST | none (pure toggle) | `isLiked`, `likeCount` |
| `/api/programs/cloud-stt/` | POST multipart | `audio` (`audio.wav` or `audio.pcm`), optional `language` | `text`, `language`, `durationMs`, `provider`, `model` |
| `/api/programs/cloud-tts/` | POST JSON | `text`, optional `language`, `speed` | WAV bytes; `x-audio-duration-ms`, `x-tts-language`, `x-tts-provider`, `x-tts-model` headers |
| `/api/program-executions/` | POST | `programId`, `executionId`, `trigger`, `status`, `startedAt`, `completedAt`, `error` | Best-effort run report, upserted on `executionId` |
| `/api/reports/` | POST | `target_type: program`, `target_id`, `reason`, ... | Store listing report |

Build-job status arrives by push (`type: miniapp_job`, `category: miniapp`),
handled in `program_request_fcm_handler.dart`. The app does not poll.

### Size limits and timeouts (as in code)

- Execute request body: `CloudUploadLimits.maxRequestBytes` = 4 MiB.
- One photo before base64: `CloudUploadLimits.maxImageBytes` = 2.5 MiB.
- 256 KiB of the body is kept for config and context, so all attachments
  together may use `maxAttachmentChars` = 4 MiB minus 256 KiB.
- The check runs before the request (`tooLargeMessage`). A server 413 or
  `request_too_large` is mapped to a clear message (`isTooLargeError`,
  `rejectedMessage`).
- Cloud STT audio: `CloudSttTooLargeException.maxBytes` = 10 MiB, checked before the POST.
- Execute timeouts: 60 s send, 150 s receive (`ProgramsApiRepository`).
- Cloud STT/TTS receive timeout: 90 s (`ProgramCloudAudioRepository`).
- Webhook trigger: a run ends after 10 minutes with no inbound call
  (`SimpleProgramExecutor.webhookIdleTimeout`).

## 6. Flows

**Create (manual).** Library "+" opens `ProgramCreationModal`. `LibraryPage`
then POSTs `/api/programs/` through `ProgramsCloudService.createProgram`. If the
row is missing later, `ensureProgramRecordOnServer` creates it again.

**Create (by voice).** Noa's `vibe_code` tool calls
`LivekitToolsService.processVibeCode`. It adds a local "building" card, then
POSTs `/api/programs/requests/`. Push updates finish the card. Passing
`programId` asks the server to edit that app.

**Build card.** `PendingProgramsNotifier` holds the cards. Status is `queued`
or `pending` (Building), `completed` (Ready) or `failed`. `upsert` swaps the
local card for the server row. On a finished job
`ProgramRequestFcmHandler._handleTerminal` shows "App ready!" or
"Build Error: ..." on Halo (`showStatusHint`), refreshes the catalog and
removes the card after 4 s. On cold start `loadFromApi` reads
`/api/programs/requests/` once and drops Building rows older than
`PendingProgramRequest.staleAfter` (2 h). On resume `reconcileOnResume`
applies pushes cached in the background and re-reads only if a server card
still says Building.

**Edit.** The editor route is `/tools/programs/:programId`
(`RouteConstants.programEditor`). Step changes go through
`SimpleGraphNotifier` and `ProgramNodesNotifier` to the nodes endpoints.
On load, configs pass through `ProgramConfigMigrate.migrateConfig` and
`ProgramConstants.normalizeNodePayload`. `GraphAutoWireService` fills empty slots.

**Run.** From the editor, a Library card, the run popup or Noa's `run_mini_app`
tool (`ProgramRunTrigger`).
1. `ProgramRunPreparer` flushes saves, auto-wires and validates.
2. `SimpleProgramExecutor.run` refuses if another run is active, checks quota
   for cloud AI steps and runs `validateGraphIssues`.
3. For each step: resolve wired inputs, apply `{{...}}` templates, route it
   (`_routeExecution`), store the result in the context.
4. Server steps go through `NodeExecService.execNode`. For `noaAi` the app adds
   `userTime` and `userLocation` (from the last known position) to the config.
5. A webhook app loops back to the trigger after each pass.
6. Run start and end are reported to `/api/program-executions/`
   (`ProgramRunReporter`), except the waiting session of a webhook app.

**Stop.** `cancelExecution` signals the run token, sets
`executionCancelledProvider`, marks the status as stopped and stops TTS.
The run ends as `SimpleRunEnd.cancelled`. A late result from a stopped run is
dropped.

**Publish.** `ProgramPublishModal` first saves `flnodesProject`. If the app is
not live yet, it PATCHes name, description and tags, then POSTs
`submit-publish/` for review. If it is live, it PUTs `version/` with the nodes.
Review state comes from `publishStatus` / `publishRemark`
(`program_publish_review.dart`). Unpublish PATCHes `published: false`.

**Version history.** `versionHistory` from the API is parsed by
`parseVersionHistoryFromApi` into `VersionSnapshot` (tag, changelog, date). The
Store sheet can install with a chosen snapshot. Only its tag is stored as
`forkedFromVersion`; the download request itself sends only `autoUpdate`. When
an owner publishes a new version, `ProgramUpdateNotificationHandler` refreshes
the lists. Fork updates are applied by the server.

**Install (fork).** Store card, then `_doInstallProgram`. It asks for a new name
if the name is taken, POSTs `download/`, PATCHes the name if changed, and saves
the copy with `forkedFromId`, `forkedFromVersion` and `published: false`.

**Remix / Duplicate.** Both POST `duplicate/`, GET the new program and sync its
nodes (`program_info_sheet_actions.dart`). Remix then opens the editor.

**Share link.** `programIsShareable` is true for a fork or a published app. A
fork shares its original (`forkedFromId`). The link is
`<share base>/store/<id>`, where the base is `MINIAPP_SHARE_BASE_URL`, or
`MINIAPP_SHARE_DEV_BASE_URL` / `MINIAPP_SHARE_PROD_BASE_URL` by API target
(`NoaEnvConstants.miniappShareBaseUrl`).

**Share link open.** iOS lists the app-links domains as `applinks:` entries in
`Runner.entitlements` and `RunnerRelease.entitlements`. Android has one
`autoVerify` intent filter per host with `pathPrefix="/store"` in
`AndroidManifest.xml`. `RouterConfig._storeProgramIdFromPath` matches
`/store/<id>` or `/tools/store/<id>`, stores the id in
`pendingStoreProgramIdProvider` and redirects to Tools. `LibraryPage` opens the
Store sheet. If the user is logged out, the id waits through login. A bare
`/store` goes Home. Flutter deep linking is on (`flutter_deeplinking_enabled`
in `AndroidManifest.xml`, `FlutterDeepLinkingEnabled` in `Info.plist`).

**Adding a share host.** Set the share base keys in the `.env` files, add an
`autoVerify` intent filter for the host in `AndroidManifest.xml`, and add
`applinks:<host>` to both entitlements files. Verified links also need, on the
share host (outside this repo): `/.well-known/apple-app-site-association`
(served as JSON, paths `/store/*`, the iOS app ID), `/.well-known/assetlinks.json`
(the Android package and its release signing certificate) and a web page at
`/store/<id>` that falls back to the stores when the app is not installed.
Associated Domains must also be on for the App ID in the Apple developer portal.

**Share to phone.** `ShareBytesToPhone` writes a temp file and opens the share
sheet. It is used by the run popup result actions, View Media and Save to Device.

## 7. How to test

Run `flutter test`. Mini-app unit tests:

- `test/core/constants/program_node_types_test.dart`
- `test/core/constants/removed_program_node_types_test.dart`
- `test/core/constants/node_creation_defaults_test.dart`
- `test/core/constants/tts_node_config_test.dart`
- `test/core/utils/program_config_migrate_test.dart`
- `test/core/api/program_cloud_audio_repository_test.dart`
- `test/services/node_exec_service_test.dart`
- `test/services/run_mini_app_reply_test.dart`
- `test/services/livekit_tools_mini_app_match_test.dart`
- `test/services/game/miniapp_job_fcm_test.dart`
- `test/features/programs/cloud_upload_limits_test.dart`
- `test/features/programs/miniapp_cloud_audio_fallback_test.dart`
- `test/features/programs/node_capability_catalog_test.dart`
- `test/features/programs/node_execute_type_test.dart`
- `test/features/programs/graph_auto_wire_test.dart`
- `test/features/programs/graph_auto_wire_live_result_test.dart`
- `test/features/programs/halo_result_of_test.dart`
- `test/features/programs/motion_sensor_step_test.dart`
- `test/features/programs/cloud_execute_context_test.dart`
- `test/features/programs/cloud_ai_refusal_message_test.dart`
- `test/features/programs/program_publish_review_test.dart`
- `test/features/programs/program_run_reporter_test.dart`
- `test/features/programs/program_run_status_test.dart`
- `test/features/programs/program_webhook_test.dart`
- `test/features/programs/miniapp_webhook_coordinator_test.dart`
- `test/features/programs/miniapp_webhook_received_test.dart`
- `test/features/programs/share_bytes_to_phone_test.dart`
- `test/features/programs/transcribed_audio_test.dart`
- `test/features/programs/run_popup_view_test.dart`, `run_popup_widgets_test.dart`
- Other files in `test/features/programs/`

Manual checklist:

1. Create an app, add Take Photo then Ask Noa then Show on Glasses, and run it with Halo connected.
2. Run a Halo step with Halo off. Expect a clear "No device connected" failure on that step.
3. Tap Stop mid-run. Status shows stopped and the next run starts cleanly.
4. Start a second app while one runs. Expect "Another mini-app is running".
5. Record a long clip into Ask Noa. Expect the "recording is too long" message, not a generic error.
6. Publish a new app, check the review banner, then publish a new version of a live app.
7. Install a Store app, rename on a name clash, then remix it.
8. Share a published app. Open the link cold, logged out and logged in. Each should land on the Store sheet.

## 8. Related docs

- `docs/CODEBASE_STRUCTURE.md`: folder rules.

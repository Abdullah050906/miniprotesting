# Phase 2 testing progress

2026-12-12 · feature-testing · Local Chrome 158 headless, four tabs in one profile, production HTML, JavaScript, WebSocket server and DOM. The first participant becomes host, even through Join as Guest. The server broadcasts room membership and each browser displays remote peers. Closing or refreshing a page releases its membership. Refresh requires a manual rejoin.

15 final scenario passes. Earlier failures and their retests are recorded below. Empty and whitespace-only inputs follow the existing default-room UX. There is no specified room-name character whitelist. Cross-device behavior, ungraceful network loss and media transport remain pending. The browser runner assumes a dedicated empty server and Chrome debug session. From the application directory run `node tests/browser_rooms.cjs http://localhost:3198 http://localhost:9317` with both running.

## TC-001 — Application startup

| Field | Details |
|---|---|
| Test ID | TC-001 |
| Feature | Application startup |
| Preconditions | Port 3000 occupied |
| Test steps | Start testing server on a free port and query /api/status |
| Expected result | Online with zero rooms |
| Actual result | EADDRINUSE on 3000. Testing server online on 3197 and corrected build on 3198. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-002 — Homepage

| Field | Details |
|---|---|
| Test ID | TC-002 |
| Feature | Homepage |
| Preconditions | Server online |
| Test steps | Open / in Chrome |
| Expected result | Watch Party homepage and join controls load |
| Actual result | Title matched and join buttons handled clicks. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-003 — Browser console

| Field | Details |
|---|---|
| Test ID | TC-003 |
| Feature | Browser console |
| Preconditions | Four Chrome tabs |
| Test steps | Capture console errors, uncaught exceptions and browser log errors through room lifecycle |
| Expected result | Zero errors |
| Actual result | Fresh origin reported favicon 404. Final run captured zero. |
| Status | PASS |
| Root cause | Browser requested an absent favicon. |
| Fix applied | Declare an inline play icon. |
| Retest result | PASS |

## TC-004 — Host creation

| Field | Details |
|---|---|
| Test ID | TC-004 |
| Feature | Host creation |
| Preconditions | Empty server |
| Test steps | Click Host Room with Alice and a new room |
| Expected result | Create one room and assign host |
| Actual result | Alice saw Room: mixed (Host). |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-005 — Guest join

| Field | Details |
|---|---|
| Test ID | TC-005 |
| Feature | Guest join |
| Preconditions | Alice hosting |
| Test steps | Open invitation and click Join as Guest |
| Expected result | Join host in same room |
| Actual result | Bob saw Room: mixed (Guest). |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-006 — Room ID handling

| Field | Details |
|---|---|
| Test ID | TC-006 |
| Feature | Room ID handling |
| Preconditions | Room named mixed |
| Test steps | Enter padded Mixed and open /?room=MiXeD in another tab |
| Expected result | Prefill from invitation and normalize on join |
| Actual result | Both spellings resolved to mixed. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-007 — Multiple guests

| Field | Details |
|---|---|
| Test ID | TC-007 |
| Feature | Multiple guests |
| Preconditions | Host and Bob joined |
| Test steps | Join a third tab and inspect status |
| Expected result | Three peers in mixed |
| Actual result | Server counted three and host listed both guests. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-008 — Role assignment

| Field | Details |
|---|---|
| Test ID | TC-008 |
| Feature | Role assignment |
| Preconditions | Existing host in mixed |
| Test steps | Rejoin with Host Room and inspect host controls |
| Expected result | Existing host retains authority |
| Actual result | Initially both displayed Host. Retest assigned the newcomer Guest with host controls hidden. |
| Status | PASS |
| Root cause | A host request replaced an existing host ID. |
| Fix applied | Keep the first host until departure. |
| Retest result | PASS |

## TC-009 — Room isolation

| Field | Details |
|---|---|
| Test ID | TC-009 |
| Feature | Room isolation |
| Preconditions | Three tabs in mixed |
| Test steps | Join an empty room from a fourth tab |
| Expected result | Separate room and peer list |
| Actual result | alpha-room had one peer and zero remote rows. mixed retained three peers. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-010 — Participant list

| Field | Details |
|---|---|
| Test ID | TC-010 |
| Feature | Participant list |
| Preconditions | Two remote guests |
| Test steps | Inspect remote names and roles, including literal angle brackets |
| Expected result | Render names literally and update on departure |
| Actual result | Host showed Bob and Guest <b>Two</b> as literal text. Refreshing Bob removed his row. |
| Status | PASS |
| Root cause | Display name interpolated as HTML (source inspection). |
| Fix applied | Escape display name when building the remote peer row. |
| Retest result | PASS |

## TC-011 — Leaving and rejoining

| Field | Details |
|---|---|
| Test ID | TC-011 |
| Feature | Leaving and rejoining |
| Preconditions | Guest joined |
| Test steps | Navigate away by reloading the page then click to join again |
| Expected result | Remove old membership and allow fresh join |
| Actual result | Host roster fell from two remote rows to one and Bob rejoined. No dedicated Leave button in this build. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-012 — Blank inputs

| Field | Details |
|---|---|
| Test ID | TC-012 |
| Feature | Blank inputs |
| Preconditions | Join dialog visible |
| Test steps | Submit empty fields and later spaces only |
| Expected result | Use the existing alpha-room and display-name defaults consistently |
| Actual result | Previously spaces entered default-room. Retest joined alpha-room and showed Guest (guest). |
| Status | PASS |
| Root cause | Fallback ran before trimming. |
| Fix applied | Trim both input fields before applying defaults. |
| Retest result | PASS |

## TC-013 — Page refresh

| Field | Details |
|---|---|
| Test ID | TC-013 |
| Feature | Page refresh |
| Preconditions | Joined guest on invite URL |
| Test steps | Navigate again to same URL and inspect modal and roster |
| Expected result | Return to setup and clear old membership |
| Actual result | Setup visible, old participant removed, manual rejoin succeeded. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-014 — Host disconnection

| Field | Details |
|---|---|
| Test ID | TC-014 |
| Feature | Host disconnection |
| Preconditions | One guest remains with Alice |
| Test steps | Close Alice’s tab |
| Expected result | Promote remaining guest and reveal host controls |
| Actual result | Guest saw Host - Promoted and visible controls. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## TC-015 — Room cleanup

| Field | Details |
|---|---|
| Test ID | TC-015 |
| Feature | Room cleanup |
| Preconditions | Two rooms active |
| Test steps | Close every participant tab and poll /api/status |
| Expected result | No rooms remain |
| Actual result | Room count reached zero. |
| Status | PASS |
| Root cause | — |
| Fix applied | — |
| Retest result | PASS |

## Playback investigation after the two-home trial

| Field | TC-016 | TC-017 | TC-018 |
|---|---|---|---|
| Feature | Tiny MP4 playback | WebM playback | Slow first chunk and host controls |
| Preconditions | Two independent local Chrome instances, separate origins, real WebRTC | Same | Same, guest requests held in browser test |
| Test steps | Share 40,583-byte MP4, play, pause, resume | Repeat with 392,108-byte WebM | Hold requests 16.5 seconds, start host during hold, release data, pause, resume, finish |
| Expected result | Overlay clears, guest shows moving frames and obeys controls | Same with WebM | Guest waits, renders when bytes arrive, follows controls and reaches end |
| Actual result | 1/1 chunks, presented frames rose from 12 to 81 | 6/6 chunks, frames rose from 5 to 46 | Guest stayed at time zero during hold, received 10/10, frames rose from 6 to 30 in 0.8 s, both ended at 4.033 s |
| Status | PASS | PASS | PASS |
| Root cause | Five-chunk UI threshold | Stream response forced MP4 type | Stream closed early on missing bytes, synchronization could seek while buffering |
| Fix applied | Hide overlay on canplay | Serve metadata MIME type | Wait for missing bytes, gate corrections on readiness, expose state-driven host control |
| Retest result | PASS | PASS | PASS |

The exact two-home incident has no frame or network logs. A single-browser background-tab run stalled even with a complete transfer. Repeating with independent foreground browsers removed that test artifact. One delayed test reached the end during its resume assertion. Repeated with more clip time available after recovery. Existing Node suite passed 13/13.

Repeat with Node from the application directory using tests/browser_playback.cjs followed by the local app URL, host Chrome debugging URL and an absolute video path. Set GUEST_DEBUG_URL to the second Chrome debugging URL. Add --delay-chunks for the delayed test. Use a moving clip at least four seconds long for that scenario.

## Three-peer playback and reconnect investigation

| Field | TC-019 | TC-020 |
|---|---|---|
| Feature | Late guest joins during playback | Transient disconnect and ICE restart |
| Preconditions | Three independent local Chrome profiles, 33 s MP4, host and first guest playing | Same live room and real WebRTC host/guest link |
| Test steps | Third browser joins, reloads twice, rejoins and plays. Count presented frames across 11 s. | Inject disconnected and failed notifications on the first guest connection. Verify new negotiated ICE credentials, connectivity and host pause/resume. |
| Expected result | Both guests continue rendering | Retain the transient connection and renegotiate after failure |
| Actual result | First guest at 12.0832 s and late guest at 12.0915 s, both showing new frames | Before fix the transient event closed the connection. After fix it survived, completed actual ICE renegotiation and followed host controls. |
| Status | PASS | PASS |
| Root cause | User-reported freeze at 11 s remains unconfirmed | Disconnected and failed used the same immediate peer removal path |
| Fix applied | None specific to the timestamp | Preserve transient connections and restart ICE on failure |
| Retest result | PASS | PASS |

All 13 existing Node tests passed. Mobile hardware, an actual mobile network interruption, and playback in the user's second browser remain unverified. Repeat with tests/browser_late_join.cjs followed by the local app origin, three separate Chrome debug URLs, and an absolute path to a moving video at least 20 seconds long.

## Guest stalled at 38 of 58 pieces

| Field | TC-021 | TC-022 |
|---|---|---|
| Feature | Partial transfer with another complete guest | Media range recovery |
| Preconditions | Three isolated Chrome profiles, an MP4 split into 58 pieces, a unique local room | Both guests completed TC-021 |
| Test steps | Suppress requests for the last 20 pieces from one guest, observe 38/58 alongside 58/58, then release the suppression | Stop both service workers via the browser debugger, fetch the final 512 bytes on each guest, compare to the file, play |
| Expected result | Automatic retry and completion without rejoining | Exact bytes and advancing video frames |
| Actual result | 16 requests held during the artificial stall, both guests reached 58/58 | Both byte comparisons passed and both players advanced |
| Status | PASS | PASS |
| Root cause | Fixed retry interval with no source rotation, timeouts depended on scheduling events, duplicate responses could accumulate in a backpressured send queue | Previous media requests relied on a worker-global copy of metadata and pieces |
| Fix applied | Periodic retry with backoff and alternate-source selection, queued-piece deduplication, retain queue head on transient send error | Resolve media ranges from the requesting page's verified pieces |
| Retest result | PASS | PASS |

Fixture for tests/browser_chunk_recovery.cjs: a playable MP4 of exactly 58 chunks at 64 KiB per chunk. The test used an MP4 padded with a valid MP4 free-space box. Pass the application origin, three separate Chrome debug URLs and the absolute fixture path. Add --soak for a two-minute run. These are local fault-injection tests. The cause of the historical events on the user's devices is unverified.
TC-023. During a 120-second loop of a 33-second MP4, both guest frame counters increased in all twelve 10-second samples. TC-024. The host still displayed 49/58 for a completed guest in that run. Updated the table on availability announcements and repeated the three-browser recovery test. Both host rows and guest counters reached 58/58, with 58 and 48 host sends respectively. Both bulk channels were open. Final regression suite passed 13/13.

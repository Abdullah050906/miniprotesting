# Room management and signaling verification

On 2026-12-12 the room and WebSocket scope was repaired in the existing RoomManager, signaling handler and browser client. The task list supplied the implementation details. IMPLEMENTATION_PLAN.md was empty.

## Test evidence

| Run | Observed result |
| --- | --- |
| `npm test` on Windows, Node 26.12.0 | 23 tests passed, zero failed, skipped or cancelled. The existing benchmark script also finished. |
| `tests/live_rooms.test.js` against an ephemeral HTTP/WebSocket server | Independent clients exercised concurrent admissions, duplicate joins, duplicate creation, spoofed role/name, room capacity, cross-room targets and room mismatch. Malformed JSON, binary data, unsupported versions and invalid signal shapes returned errors. A 65,537-byte frame closed with code 1009. The expiry case advanced the in-memory invite deadline. |
| Reconnect and authority integration | Abrupt host loss promoted the earliest remaining member and advanced the epoch. A returning host received guest authority. A second scenario resumed before the original socket closed. Replay of the old credential failed and only two memberships remained. Host departure after MEDIA_ACTIVE left the host ID null. Explicit departures emptied the server. |
| `node tests/browser_rooms.cjs <app-origin> <chrome-debug-origin>` against an empty local server | Headless Chrome 158.0.8127.108, four isolated browser contexts, two rooms, no video selected. Clicks exercised create, share, invite admission, chat and leave. The browser rejected admission without the capability. A guest socket interruption rejoined automatically. Refreshing the host created a fresh peer ID, hid its host controls and retained the promoted host. Closing that host promoted the next guest. The other room saw no chat or peers from the first. Final room count and captured browser errors were both zero. |

The browser harness creates a separate storage, permission and service-worker context per participant using a dedicated Chrome debugging endpoint. Run the server with `npm start` and pass its origin and the Chrome debugging origin to the command above.

## Media compatibility and limits

File selection sends a host-only MEDIA_ACTIVE flag over WebSocket. Existing WebRTC play commands and beacons check their sender against the current signaling host, and loss of signaling clears local authority. Chunk transfer, clock estimation and drift correction retain their existing implementations. The media-active departure case exercised the server transition directly. This browser run measured room behavior without a file.

Room state and resume credentials live in server memory. Recovery across process restarts, verified complete-seeder promotion and media playback sequencing remain separate backlog tasks.

### Host button follow-up

The process serving port 3000 returned an unversioned WebSocket WELCOME while its static browser client sent v1 CREATE_ROOM. The room dialog now enables admission after a compatible handshake and explains how to recover from an incompatible server. Chrome verified a real Host Room click with blank fields on the updated localhost server, followed by an explicit leave. The browser regression covers the incompatible handshake and retries creation with a generated ID after an occupied name. All 23 Node tests passed.

### Guest invite follow-up

On 2026-12-12, a host on localhost:3000 copied an invitation with Share Room. A separate Chrome private context opened that exact URL, kept its prefilled room ID and joined as Guest. The host roster showed the guest before either participant selected media. The UI now confirms a successful copy and gives recovery instructions for invalid or expired invites. The four-context browser regression and all 23 Node tests passed.

### Share Room follow-up

Share Room now opens a dialog immediately, displays the complete server-issued invite and keeps it selectable when automatic copy fails. The four-context Chrome test covered successful clipboard copying, an explicitly denied clipboard write, and guest admission using the visible link from the denied case. It completed with zero browser errors. All 23 Node tests passed.

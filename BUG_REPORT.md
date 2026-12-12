# Phase 2 bug report

- **B1** A host request replaced an existing host ID. Keep the first host until departure. Verified in the final browser run.
- **B2** Fallback ran before trimming. Trim both input fields before applying defaults. Verified in the final browser run.
- **B3** Display name interpolated as HTML (source inspection). Escape display name when building the remote peer row. Verified in the final browser run.
- **B4** Browser requested an absent favicon. Declare an inline play icon. Verified in the final browser run.
- Room heading had two Room prefixes in joined state. Removed the redundant static prefix. Verified the joined label in Chrome.

## Playback investigation
- The loading overlay required five chunks even for shorter files. Clear it on the browser canplay event.
- A missing chunk could close a response after about 15 seconds with fewer bytes than the declared length. The stream now waits, requests the missing piece, and stops waiting on cancellation.
- The worker returned video/mp4 for WebM. Pass the selected MIME type into the stream.
- Guest drift correction could repeatedly seek before the player had future data. Defer corrective seeks while buffering or seeking. Offer a guest activation button after autoplay rejection.
- Host playback used the worker for a file already on disk. Play the selected file directly and expose a host control updated by media events. The reported native icon discrepancy was not independently reproduced.
Three-peer follow-up. Temporary ICE disconnection immediately destroyed the peer connection in the baseline browser test. Preserve it during transient loss and negotiate an ICE restart on failure. Buffer candidates received before the remote description. The exact mobile retry and 11-second freeze were not reproduced.
Partial-transfer follow-up. The host screenshot shows 514 application-level chunk sends for a guest advertising 38 unique pieces out of 58. The sync indicator reports its own channel only. The scheduler could retry the same slow source at a fixed interval and the sender queued repeat requests behind existing responses. In addition a restarted service worker lost its copy of downloaded pieces. Fixed and tested with delayed requests and forced worker stops. No device-side trace from the reported session.
Host diagnostics stayed stale after HAVE_PIECE or HAVE_CHUNKS when no subsequent local send triggered a redraw. Observed host 49/58 versus guest 58/58. Redraw on announcements. Retest passed on both rows.

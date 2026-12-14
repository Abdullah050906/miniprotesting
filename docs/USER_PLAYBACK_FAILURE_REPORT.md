# Guest playback failure investigation

## Finding

The affected device's exact MIME error remains unconfirmed. No remote browser trace, file or device-specific codec information was available for that incident. On Windows with two separate Chrome 158.0.8127.108 processes, real loopback WebRTC, SQLite and a controlling service worker, a supported 48 s H.264/AAC file failed when an authenticated range arrived late. At the 36 s seek Chrome reported MediaError 2, PIPELINE_ERROR_READ, FFmpegDemuxer data source error, networkState 1, readyState 1. That is transport evidence. It does not establish a codec problem or reproduce the precise original wording.

## Path and changes

The host checks the MP4 box layout and local decode, hashes pieces and sends metadata including the movie index location. The receiver validates the host, media ID, manifest pages, frame identity, expected lengths and SHA-256 before ChunkStore.add. The scheduler prioritizes chunk zero and the advertised movie index. The current guest previously attached as soon as zero arrived, even if the separate moov range was unavailable. A subsequent worker read also cleared the timeout record. Retry could replace a still-blocked source and save zero during a failed reload. The existing code already preferred a fresh host projection on loadedmetadata.

Files changed specifically for this incident under p2p-watch-party

- public/js/player-stream.js checks payload presence across the advertised index and zero. Before assigning src it requests up to 16 bytes of the movie header from the actual worker and checks 206, length, MIME, range, moov signature and equality with the verified store. It aborts superseded probes and retains timed-out demand across subsequent reads. Older manifests without a movie hint can only probe the start.
- public/js/app.js advances the initialization gate on the exact missing index, retains the last usable position and keeps the authoritative timeline. Retry reprioritizes missing data without changing the URL. A broken stream can reopen twice automatically. Only advancing frame callbacks clear recovery while playing. Diagnostics distinguish source rejection, activation, decoder, integrity, peer, timeout and worker problems.
- tests/browser_progressive.cjs exercises the worker, media events, delayed tail index, cancellation, replacement and malformed responses. tests/browser_recovery.cjs adds TEST_MANUAL to exercise the actual Retry control.
- docs/USER_PLAYBACK_FAILURE_REPORT.md, docs/TASKS.md and docs/PROGRESS.md record the results. The branch also contains the preceding streaming work. No new manifest fields, digest changes, piece size changes or sync tuning were required here.

## HTTP and browser evidence

The guest used /stream?session=[redacted]&mediaId=[redacted]. The worker resolves the requesting tab, asks for matching metadata and slices exact verified 65,536-byte pieces. The original and retrieved 11,607,731-byte MP4 matched by SHA-256, covering moov and mdat in order. Successful fetches had Content-Type video/mp4, Accept-Ranges bytes and Content-Length equal to observed bytes.

| Request or fault | Observed result |
|---|---|
| Full GET | 200, 11607731 bytes, no Content-Range |
| bytes=65531-65546 | 206, bytes 65531-65546/11607731, 16 bytes |
| Concurrent full and bytes=65533-133000 | Exact bodies, second 206 with 67468 bytes |
| Suffix 512, open final 1024, oversized last-byte end | 206, 512, 1024 and 1 byte respectively, exact offsets and hashes |
| EOF and malformed ranges | 416, bytes */11607731, zero length |
| Missing first payload or missing start of range | 503 before commitment. Missing zero had no MIME and zero length |
| Missing middle after 206 headers for bytes 2097150-2097155 | Body consumption rejected with TypeError. HTTP status cannot be changed after commitment |
| Stop all workers during outstanding missing tail read | 503, subsequent initial range passed, later suffix passed |
| Canceled read, other tab, stale URL, active replacement | AbortError with released demand, then 410 for each stale identity test |
| Invalid Content-Range and truncated probe | Both rejected. Test deliberately mutated copies of real worker responses for negative cases only |

The guest loaded metadata at networkState 1 and readyState 1, loaded data at 1 and 4, reached canplay and then playing at 2 and 4. Frame callbacks advanced 5 to 27 from 0.235 to 1.130 s while held at 32/178 pieces. A tail-index file remained unattached while the index was held and then advanced 18 frames at 34/178. Silent MP4 advanced 17 at 32/166. The two-second replacement reached EOF after explicit activation.

## Recovery and regressions

Before this incident fix the long seek could report a generic interruption. Automatic recovery was already possible in the earlier branch. With the new gate, the guest sought to piece 132 and recovered after an 18 s hold. Separately, holding requests from piece 32 onward for 30 s produced error 2 at 8.54 s. Automatic recovery was observed at 34.230 s elapsed. At 36.062 s the guest was at 35.9272 and host 35.9278. In the manual test clicking Retry at 20 s kept the URL stable. Frames resumed by 31.017 s elapsed and rose from 119 to 155 with guest 31.807 and host 31.863. Both reached 48 s. These are separate runs, not a claim of speedup.

All 54 Node tests passed. Ten prepared-host joins reached canplay in 216 to 2385 ms rounded. Late join drift was -32.83 ms. Injected +450, -450 and +1500 ms converged in 5.69, 7.97 and 2.40 s with 0, 0 and 1 corrective seeks. Three and four browser peers passed full byte comparisons and frame checks. A departing guest's piece 31 was recovered from another source. Host loss left piece 60 unavailable and playback paused. Binary and room checks passed including delayed, duplicate, corrupt and stale frames.

## Repeat locally

From p2p-watch-party run node --test tests/*.test.js and node tests/mp4_fixtures.cjs with FFmpeg on PATH. Set MP4_FIXTURES to the printed directory. Run node tests/run_binary.cjs separately with --binary, --startup, --sync, --swarm, --progressive and --recovery. Set TEST_LONG_STALL=1 for progressive and repeat recovery with TEST_MANUAL=1. Tests use temporary profiles and disposable signaling data.

No device or WAN guarantee. A working service worker, secure context and browser decoder remain required. A probe covers the initial response only. Later ranges can still fail when a peer disappears. The browser must support requestVideoFrameCallback to confirm recovered motion. For the original incident collect browser version, sanitized event sequence and response headers without URL query strings, credentials or network addresses. No deployment was requested.

## Follow-up on December 14

A repeat of the delayed seek test failed once with a 36 s target and outstanding chunk 32. A repeat passed. A focused two-process Chrome test then isolated a separate reproducible ordering bug. Set TEST_FAILED_SEEK=1 and TEST_MANUAL=1 for --recovery with the 48 s fixture. Withhold chunks from 32 onward, click Retry at 20 s, seek the host to 32 s at 21 s and resume delivery at 30 s.

Before the fix the guest accepted 207 timeline updates but stayed at 8.545 s with MediaError 2 and demand for chunk 32 while the host reached 40.915 s. The failure guard in public/js/app.js prevented the accepted seek from taking effect. A new reliable, validated host seek can now replace the broken source within the existing two-attempt budget. Ordinary retries still wait for the failed chunk. The browser maps the new time to its byte offset.

After the fix tests/browser_recovery.cjs observed chunk 118 while delivery was still held. Frame recovery was confirmed at 31.993 s elapsed. At 32.196 s the guest had 96/178 chunks and 210 frames at 42.971 s against host 42.955 s. Both reached EOF with 318 guest frames. All 54 Node tests passed. The exact reported MIME message remains unconfirmed. The previous tunnel hostname did not resolve during this check. No deployment was made. Follow-up files comprise the two code paths above, this report, TASKS.md and PROGRESS.md.

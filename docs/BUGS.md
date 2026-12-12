# Prioritized Bug Backlog

Priority 0–1 items should block production or public demonstration. Priority 2 items should be fixed before relying on transfer or network claims.

## P0 — Block release

| Rank | Severity | Finding | Affected file/function | Reproduction | Root cause or hypothesis | Recommended fix | Regression test |
|---|---|---|---|---|---|---|
| 1 | CRITICAL | Unauthenticated host authority and host takeover | `p2p-watch-party/server.js` JOIN_ROOM/host promotion; `public/app.js` setupSyncChannel/handleSyncBeacon/handlePlayControl | Modified peer sends play/pause/seek/beacon or joins first/after host departure | Role and authority are only arrival-order/client flags | Server-issued host capability; verify sender host ID; explicit, authenticated failover | Forged control test; no unauthorized host claim; failover policy test |
| 2 | CRITICAL | Chunk substitution with valid Adler-32 | `public/app.js` computeAdler32/setupBulkChannel.onmessage/sendBulkBuffer | Send CHUNK_HEADER with checksum for arbitrary replacement bytes, then payload | Adler-32 is unauthenticated and payload is not bound to a host manifest | Host-signed manifest and SHA-256 chunk hashes; reject and never seed mismatches | Valid-checksum corruption test; manifest mismatch test |

## P1 — Fix before functional/network claims

| Rank | Severity | Finding | Affected file/function | Reproduction | Root cause or hypothesis | Recommended fix | Regression test |
|---|---|---|---|---|---|---|
| 3 | HIGH | Incorrect mixed-clock NTP calculation | `public/app.js` runNtpSync/handleNtpPong/getSynchronizedGlobalTime | Capture pong samples and introduce scheduler delay or clock discontinuity | performance.now and Date.now are mixed; midpoint formula omits a client epoch receive timestamp | Four-timestamp epoch protocol or monotonic RTT plus epoch midpoint; robust median | Synthetic offset/RTT vectors; spike and reorder tests |
| 4 | HIGH | Signaling input and chat identity are untrusted | `server.js` JOIN_ROOM/ROOM_CHAT/generic relay | Numeric roomId; caller-supplied sender; oversized/flood payload | No schema, size, auth, or rate-limit boundary | Strict JSON validation, server-derived identity, payload limits/rate limiting | Malformed/flood/spoof suite on real server |
| 5 | HIGH | Specification differs from real controller | `public/app.js` CONFIG/handleSyncBeacon; `tests/adaptive_playout_controller.test.js` | 500 ms/4 s drift produces implementation-specific rates, not the documented controller | Documentation, implementation, and test copies diverged | Share/export one controller implementation; align specification | Real-controller boundary test for 30 ms/1 s/4 s |
| 6 | HIGH | Host failover cannot guarantee authoritative complete media | `server.js` removeClientFromRoom; `public/app.js` promotion/play controls | Kill host after guest has partial chunks; promoted guest becomes Host | Failover tracks room role, not file authority or complete chunk state | Transfer authority metadata and complete availability; or disable promoted host controls until source state is valid | Partial/complete guest host-loss tests |
| 7 | HIGH | SQLite, adaptive compaction, and persistence missing | `package.json`; repository-wide absence | Restart server/inspect dependency and state | Implemented stack is only Express/ws/browser memory | Implement only per approved design: SQLite WAL/state, LWW vectors, RTT-tier coalescing | Crash/restart; concurrent LWW; compaction-tier tests |

## P2 — Reliability hardening

| Rank | Severity | Finding | Affected file/function | Reproduction | Root cause or hypothesis | Recommended fix | Regression test |
|---|---|---|---|---|---|---|
| 8 | MEDIUM | Progressive range serving edge cases can stall or truncate | `public/sw.js` servePageStream/fetch range fallback | Missing piece held indefinitely, malformed/suffix/multi-range request, cancellation | Bounded wait and range parsing are incomplete | Strict single-range parser, bounded retry/503/408/416, cancellation cleanup | Range and cancellation integration suite |
| 9 | MEDIUM | Queue/inflight lifecycle can leak stale state | `public/app.js` drainSendQueue/setupBulkChannel.onclose/triggerSwarmScheduler | Reconnect while queue/backpressure or stale inflight is active; repeated retry loop | Independent queue/retry/inflight maps not centrally torn down | Central request state and cancellation; caps and close/rebuild cleanup | Soak with 100 reconnect/backpressure cycles |
| 10 | MEDIUM | TURN and cross-NAT behavior unverified | `public/app.js` ICE_SERVERS/detectConnectionType | Two physical devices/symmetric NAT; public relay unavailable | Public relay and browser selected-pair stats are not guaranteed | Managed TURN short-lived credentials and TCP/TLS fallback | Symmetric NAT, cellular, and IPv6 physical-device tests |

## Documentation and Test Defects

| Severity | Finding | Evidence | Required correction |
|---|---|---|---|
| HIGH | 16 KB/64 KB mismatch | Synopsis and PRD say 16 KB; app and worker use 64 KB | Align requirement or implementation and document exact chunk contract |
| HIGH | ±8%/1-second vs ±15%/4-second mismatch | README/specify ±8% and 1-second; app uses ±15% and 4-second | Use one public specification and shared real controller |
| HIGH | Mock tests presented as implementation verification | Three Node tests duplicate server/scheduler/controller logic | Import real modules or test real server/browser surfaces |
| MEDIUM | Benchmarks are simulations | `run_all_benchmarks.js` hardcodes P2P time/offload and randomizes drift | Label clearly and add empirical harness for real browsers and network |
| MEDIUM | Real-browser playback evidence is not in this environment | No MP4/WebM fixture is present; only room runner was executable | Run and attach browser logs/fixtures for all three browser scripts |

## Regression Test Priorities

1. Unauthorized host and forged sync/control.
2. Cryptographic chunk verification and manifest mismatch.
3. Real clock/RTT test vectors and real-browser drift.
4. Real malformed/signaling flood tests.
5. Real-controller unit/integration boundary tests.
6. Host-loss partial/complete transfer scenarios.
7. SQLite persistence/LWW/compaction tests.
8. Range cancellation and worker restart tests.
9. Repeated backpressure/reconnect soak.
10. Physical-device TURN/STUN test matrix.
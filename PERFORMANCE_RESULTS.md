# Performance results

Phase 2 recorded functional observations with four local Chrome tabs in two rooms. No latency, bandwidth savings, drift accuracy or scalability benchmark was performed. The existing 60-second simulation reported 3 baseline seeks, 0 adaptive seeks and 15.6 ms mean adaptive drift during regression testing. These are simulated values. Production media measurements remain pending.

Local Chrome decoding check. After a 16.5-second artificial hold on chunk requests, guest video presented 24 more frames over approximately 0.8 seconds. This measures recovery in a local test. The two-home network remains unmeasured.
Three local Chrome profiles on one PC. Following two late-guest retries, both guests displayed frames beyond 12 s of a 33 s MP4. Sequential samples are functional observations and do not measure inter-device drift.
Three Chrome profiles on one computer, 58 pieces in a padded MP4. Following a 9.5-second artificial request hold, both clients completed the file. A looped 33-second video advanced guest frame counters in every 10-second sample for 120 seconds. After dashboard repair, a separate recovery run showed both guests at 58/58 and host sends of 58 and 48. These measurements do not establish mobile or WAN reliability.

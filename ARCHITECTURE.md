# Architecture

When the speaker creates a room, Go issues a room-scoped HTTP-only, same-site cookie and uses it to authorize room operations and short-lived provider credential issuance. The owner browser exchanges SDP with OpenAI and sends microphone audio over WebRTC. Provider deltas and final replacements arrive on the data channel. The browser only sends transcript items to Go when the speaker activates sharing.

Viewer links carry the random invitation in a URL fragment. The viewer sends it as the first frame over a same-origin WebSocket. The server registers the viewer and queues its bounded snapshot under the same lock used to publish subsequent revisions. This preserves order during concurrent joins. Text is rendered with DOM text nodes. The server limits room age, room count, concurrent handshakes, connected viewers, request bodies, item size, queue length and daily credential issuance. Slow consumers can reconnect and acquire a fresh snapshot. Rotating an invitation closes existing viewer connections.

The WebSocket protocol uses version 1. A `snapshot` frame contains `sequence` and `items`. An `item` frame carries one revision and advances `sequence`. Items carry `id`, optional predecessor `after`, `text`, `revision`, and `final`. Late provisional revisions cannot overwrite a final item. Ordering metadata can arrive after completion. The history snapshot contains up to 256 items.

The VAD uses sampled RMS and sends explicit commits. It holds a turn open through short pauses and waits briefly for completion on Stop. This simple detector and flushing interval require live evaluation on background tabs, short utterances, changing microphone levels and noisy audio.

The live transcription session specifies English, optional vocabulary keywords, and low delay for early partial captions. Final events replace provisional text. [Realtime transcription guide](https://developers.openai.com/api/docs/guides/realtime-transcription)

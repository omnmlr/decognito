# Discovery search recovery

The existing Search page reads username-prefix matches from `GET /people`, filters the already-loaded public channel list, and searches public discussions through `GET /posts`. This change does not introduce recommendations, matchmaking, message requests, new ranking, or new visibility settings.

## Keyboard and interruption behavior

- An unsuccessful search keeps its query and URL. Retry performs the existing reads without reloading the page.
- During retry, the same keyboard-focusable button remains alongside an announced loading state. Repeated activation does not start a second retry.
- A repeated failure keeps focus on the button and announces the latest error.
- Successful recovery moves focus from the disappearing retry button to the existing Search heading, without scrolling the page. It does not reclaim focus from the search field or another control.
- Changing the query or leaving Search disposes the recovery state. Existing request cancellation continues to reject late results.

## Verification

`tests/browser/discovery-recovery.spec.ts` exercises the real built Svelte application with synthetic API responses, including initial failure, repeated failure, delayed success, a next-query draft, navigation away and replacement of a pending query. The 320px phone case checks overflow, query preservation and focus. The original generic error panel removed the focused retry button as soon as loading started; the first regression case reproduced this before the change.

The local validation covers Chromium, Firefox and WebKit browser engines. This is browser emulation, not physical iOS/Android or screen-reader certification. No backend, release gate or persistent storage is modified.

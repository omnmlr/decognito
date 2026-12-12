# Frontend integration register

Use this register to coordinate changes between frontend and backend. Each new dependency should have an owner, an exact reviewed revision, expected and observed behavior, and the next action. Link sanitized evidence; do not attach accounts, credentials, private fixtures or raw logs. The [frontend checkpoint](../handoffs/frontend-continuation.md) tracks implementation and review.

## Owners

- **Frontend (Luca):** ordinary product UX, visual refinement, mobile and accessibility, client state, performance, browser verification and contract consumption.
- **Backend (Codex 2):** API contracts, authorization, security, database and operational changes, recommendation and Match research, and messaging architecture. [Backend continuation #72](https://github.com/omnmlr/decognito/pull/72) is an open draft coordination record, not a release or contract change. The [operational](https://github.com/omnmlr/decognito/pull/76), [moderation](https://github.com/omnmlr/decognito/pull/75), [Match](https://github.com/omnmlr/decognito/pull/77), [device](https://github.com/omnmlr/decognito/pull/78) and [ranking](https://github.com/omnmlr/decognito/pull/79) proposals remain upstream work; no frontend contract change is established by them.

## Reviewed contracts in use

- **Identity and sessions.** Use the current session from `GET /api/v1/me`. Permanent usernames, password policy, protected registration and recovery rules stay in place. After a lost registration response, do not silently resubmit or infer the result from a missing response. See [the route contract and recovery handoff](../handoffs/2026-12-11-luca.md#contracts-for-the-ordinary-frontend).
- **Public discussion and writes.** Respect `authorKind`, the current viewer’s `canManage`, and viewer-scoped interaction state. Do not treat visible totals or bylines as ownership. A timeout is not confirmation. [#81](https://github.com/omnmlr/decognito/pull/81) uses the existing 24-hour receipt window for named replies. Preserve the same request and viewer for an explicit retry; do not resend automatically, reuse a request across viewers, or retry after expiry. Anonymous publishing is only available under the existing server-controlled loopback opt-in; never retry it as named. See [public behavior](../product.md) and the [API contract](../openapi.yaml).
- **Interests and discovery.** Saved interests are private to the viewer. A save explicitly replaces the selection; after an uncertain save, read it back before deciding whether to retry. Feed Off changes what a viewer sees, not the visibility of their public posts. Ordinary Search and Interests use their existing routes. The [recommendation comparison](interests-opportunity-preview.md) and [continuation experiment](../../labs/recommendation-product/stable-preview.md) are synthetic loopback work, not ordinary UI contracts.

## Open boundaries

- **Hosting compatibility:** the [AWS Amplify assessment](../handoffs/aws-amplify-compatibility.md) is a frontend handoff, not a platform decision or tested deployment. The co-served Node shell and API remain the reference.

- **Chats, message requests, Off the Record and Mutual Restore:** gated. No approved production device, delivery, retention or consent contract. Relay acceptance is not delivery. Keep the existing placeholders and do not expose private actions until a reviewed implementation and security decision are linked here. See [security evidence and open gates](../security.md).
- **Match:** gated. The [unmounted consent core](voluntary-match-core.md) distinguishes entry, introduction and willingness to converse. It does not grant chat or username disclosure. Wait for a reviewed mounted contract and activation authorization.
- **Recommendation changes:** wait for a reviewed replacement to ordinary ranking and its integration contract. Do not call research routes from the ordinary client or add behavioral collection.
- **Backend deep discussion deletion:** [#73](https://github.com/omnmlr/decognito/pull/73) is under review; no API, schema or gate change is proposed. No frontend dependency has been identified.
- **Scoped defensive frontend follow-up:** a stale account view can remain visible after a session change in another tab. Review confirmed session reconciliation and clear stale presentation without discarding same-owner work during ordinary navigation. This is a client-state concern, not a finding of unauthorized server access. Settings and cross-tab checks passed locally against #92; neither candidate is published or merged. No auth contract change is proposed.
- **Physical Android and iPhone:** pending separately on the [pinned discussion acceptance checklist](../handoffs/2026-12-12-device-acceptance.md). This does not block unrelated frontend improvements or make a browser pass a release pass.

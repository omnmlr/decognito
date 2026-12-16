# How Decognito ranks discussions

Decognito ranks discussions using their publication time, community votes,
and channels you explicitly follow. The discussion rank does not use
browsing history, follower counts, or other people’s private interests.
These rules describe the application’s production query, not a separate simulator.

## What can appear

The [production feed query](../server/social.ts) implements visibility,
candidate selection, and ordering. For unscoped World and Interests,
it starts with at most the 600 newest posts published within 30 days.
That global limit is applied before viewer-specific exclusions, so a
reader may see fewer than 600. Block relationships in either direction
and retired authors' content are excluded. Muted discussions and muted
channels are excluded in the ordinary feeds. Saved, explicit channel
pages and author views have intentional exceptions to mute filtering;
author views never include anonymous contributions. Friends requires
an explicitly added author and does not include anonymous posts.
Hiding a public post for a signed-in user does not make it private.

## Default World and Interests score

The authoritative calculation is `rankValue` and `rankOrder` in
[server/social.ts](../server/social.ts). For timestamp `created_at`,
with time measured in milliseconds:

```text
age_in_hours = (now - created_at) / 3,600,000
recency     = max(0, 12 - age_in_hours / 6)
net_votes   = sum(vote_value)
vote_score  = min(6, max(-6, net_votes))
interest    = 8 if Interests and any post channel is subscribed, otherwise 0
rank        = recency + vote_score + interest
```

The interest boost is binary, not multiplied by the number of matching
tags. Replies, reactions, and poll votes do not enter the score. Sort by
rank descending, then creation time descending, then stable post ID
descending. At normal clock times recency reaches zero after 72 hours.
The 30-day candidate limit is separate from this scoring window.

Latest, Friends, Saved, and default channel, profile, and search results
use creation time and then ID, newest first. When exposed, the
**Newest** override uses the same chronological sort; **Most votes**
uses unrestricted net post votes first and then the same chronological
tie-break. World and Interests keep their bounded candidate pool under
either override. Ordinary pagination is offset-based; new posts or vote
changes can move results between page reads.

[People search](../server/social.ts) is separate: it starts with eligible
username prefix matches, puts exact matches first, and may then prefer
profiles with a named post in a channel the viewer follows. It does not
use the other person’s private channel settings.

## Repeat or extend the research

- [Ranking comparison](../labs/recommendation/README.md) compares the actual
  production formula with chronological and alternative synthetic baselines.
- [Returning-reader experiments](../labs/recommendation-feedback/README.md)
  test bounded exposure choices under simulated visits and arrivals.
- [Product opportunity comparison](../labs/recommendation-product/stable-preview.md)
  reuses the real app's eligible Interests pool in an opt-in local preview.
  It is not the ordinary ranking behavior.
- Each lab's README gives pinned dependencies and repeatable commands. Keep
  unfavorable results. Synthetic traffic is not evidence of satisfaction,
  fairness, adoption, or superiority to other systems.

## Match research is not the public feed

The [unmounted Match service](../server/match-service.ts) compares FIFO and
explicitly submitted topic overlap. Either person's Shared choice requires
a shared submitted tag; two Anywhere choices need not overlap. FIFO picks
the earliest eligible entrant; the overlap comparison sorts by number of
shared labels, breaking ties by that same arrival order. No private channel
subscriptions or browsing data are used. No profile or messaging grant is
created by introduction or even separate mutual conversation consent.

Follow the [core contract, safety gates, and test command](engineering/voluntary-match-core.md)
and the [delayed-admission rehearsal](../labs/match-account-lifecycle/delayed-admission.md).
Match is not part of the initial public scope: production-safe participant
reporting and blocks, committed lifecycle ordering and a separate verified
conversation admission are still required. The experiments do not establish
production retention or individual privacy in a sparse queue.

# Reply votes and emoji reactions

The v1 API supports reply interactions independently of frontend controls. Registration and messaging gates do not change. Schema v6 follows v5’s private-actor / public-byline separation. Upgrading existing named or anonymous content does not create a vote or reaction. The migration and version move in one transaction. If a table name conflicts, the upgrade fails rather than deleting or replacing an existing table.

## Wire contract

| Route                                           | JSON body                      | Effect                                                                                             |
| ----------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------- |
| `PUT /api/v1/posts/:id/replies/:reply/vote`     | `{"value":1}` (or `-1`, `0`)   | Set the viewer’s vote. `0` removes it. A reply’s actual author cannot vote on it.                  |
| `PUT /api/v1/posts/:id/replies/:reply/reaction` | `{"emoji":"👍","active":true}` | Set or remove one of 👍, ❤️, 😂, 🤔, 🎉 and 👀. As on posts, authors may react to their own reply. |

Both writes require a current session, an exact matching Origin, a JSON body and UUID discussion/reply IDs. Repeating the same write has no additional effect. A successful write returns `{"ok":true}`. Invalid IDs or values: 400. Missing, retired or expired session: 401. Wrong origin: 403. Unavailable, wrong-parent, blocked or deleted target: 404. Unsupported content type: 415. Self-vote: 422. Ordinary API request-size and rate limits also apply. The server does not take an acting identity from the request body. It checks the cookie again after body parsing, inside the SQLite mutation transaction.

`GET /api/v1/posts/:id/replies?page=N` keeps the existing chronological page, including any blank placeholders. Each **live, visible** reply has an additive `interactions` object:

```json
{
  "score": 1,
  "vote": 0,
  "reactions": [{ "emoji": "👀", "count": 1, "active": false }]
}
```

`score` is the signed net of current reply votes; `vote` is only the requesting viewer’s choice, or `0`. `active` is only that viewer’s state for that emoji. Signed-out readers see public counts, `vote:0` and `active:false`. With no votes or reactions, the object is `{"score":0,"vote":0,"reactions":[]}`. A deleted placeholder has **no `interactions` field**. No actor IDs, reactor/voter lists, private per-person aggregates or interaction timestamps appear in the API. Reply votes, reactions and self-reactions do not add to the named profile vote statistic. Public aggregate changes in sparse threads can nevertheless permit inference.

## Visibility, removal and consistency

All visibility and self-vote checks use stored author keys, including for `@nobody`. Blocking either the discussion’s actual author or the reply’s actual author in either direction makes the respective target unavailable to the signed-in viewer. A third party’s block does not rewrite public totals. Public guest access remains unchanged. Tombstoning a reply removes its interactions; deleting the discussion cascades. Retiring an account removes that account’s choices, not unrelated choices. These are logical current-database properties, not a promise about independent copies or historic backups.

The parent, current session, actual page of replies (at most 50, not the 51st lookahead) and visible summaries are read in a single SQLite read snapshot. Only live summaries are attached, preserving reply order. Write authorization and updates run in a separate short write transaction. A client must refetch viewer-dependent values after a session change; do not infer ownership from the public byline or reuse another viewer’s optimistic state. Preserve a deleted placeholder without offering any vote or reaction control. This backend change does not itself provide new controls or notifications.

"use strict";

Object.assign(icons, {
  bookmark: '<path d="M6 4h12v16l-6-4-6 4z"/>',
  share: '<path d="M12 15V3m-4 4 4-4 4 4M7 12H5v8h14v-8h-2"/>',
  reply: '<path d="M9 6 4 11l5 5m-5-5h9c4 0 6 2 6 6"/>',
  react:
    '<circle cx="10" cy="12" r="7"/><path d="M7 13a3 3 0 0 0 6 0M8 10h.01m4 0h.01m6-8v6m-3-3h6"/>',
});

const reactionChoices = [
  ["😂", "Laughing"],
  ["🙂", "Smile"],
  ["❤️", "Heart"],
  ["👍", "Thumbs up"],
  ["🙌", "Raised hands"],
  ["💡", "Light bulb"],
  ["👀", "Eyes"],
  ["🥲", "Smiling with tear"],
];
const starterReactions = {
  "old-web": [
    ["💡", 5],
    ["❤️", 3],
    ["👀", 2],
  ],
  lamp: [
    ["🙌", 4],
    ["😂", 2],
  ],
  music: [
    ["❤️", 3],
    ["🙂", 2],
  ],
  "old-web-r2": [
    ["❤️", 2],
    ["💡", 1],
  ],
  "old-web-r4": [["👀", 1]],
  "message-orbit-17-4": [["😂", 1]],
};
const reactionLabel = (emoji) =>
  reactionChoices.find(([icon]) => icon === emoji)?.[1] ?? emoji;

function reactionRow(id) {
  const selected = uRead("reactions-" + id, []);
  const base = starterReactions[id] ?? [];
  const counts = new Map(base);
  selected.forEach((emoji) => counts.set(emoji, (counts.get(emoji) ?? 0) + 1));
  return `<div class="u-reaction-row" data-reaction-row="${id}">
    ${[...counts].map(([emoji, count]) => button(`${emoji} <span>${count}</span>`, `data-reaction="${emoji}" aria-label="${reactionLabel(emoji)}, ${count} ${count === 1 ? "reaction" : "reactions"}" aria-pressed="${selected.includes(emoji)}"`, "u-reaction")).join("")}
    <details class="disclosure"><summary class="icon-control" aria-label="Add reaction" title="Add reaction">${icon("react", 19)}</summary>
      <div class="menu-panel u-reaction-picker" role="group" aria-label="Choose an emoji">
        ${reactionChoices.map(([emoji, label]) => button(emoji, `data-reaction="${emoji}" aria-label="${label}" aria-pressed="${selected.includes(emoji)}"`, "icon-control")).join("")}
      </div>
    </details>
  </div>`;
}

function voteButtons(id, score) {
  const vote = uRead("vote-" + id, 0);
  return `<div class="u-voting" role="group" aria-label="Vote">
    ${button(icon("up", 20), `aria-label="Upvote" data-u-vote="1" aria-pressed="${vote === 1}"`, "icon-control")}
    <span data-post="${id}" data-score="${score}">${score + vote}</span>
    ${button(icon("down", 20), `aria-label="Downvote" data-u-vote="-1" aria-pressed="${vote === -1}"`, "icon-control")}
  </div>`;
}

function postTools(post, replyCount = null) {
  const saved = uRead("saved-" + post.id, false);
  return `${reactionRow(post.id)}
    <div class="u-post-tools">${voteButtons(post.id, post.score)}
      ${replyCount === null ? link("compose", icon("reply", 17) + " Reply", "u-tool-link", "reply-" + post.id) : `<a class="u-tool-link" href="${postRoute(post)}#replies">${icon("chat", 18)} <span>${replyCount}</span><span class="visually-hidden"> replies</span></a>`}
      ${button(icon("bookmark", 18), `data-u-save="${post.id}" aria-label="${saved ? "Remove bookmark" : "Save discussion"}" title="${saved ? "Remove bookmark" : "Save discussion"}" aria-pressed="${saved}"`, "icon-control")}
      ${button(icon("share", 18), `data-u-share="${post.id}" aria-label="Copy discussion link" title="Copy discussion link"`, "icon-control")}
      <details class="disclosure"><summary class="icon-control" aria-label="Discussion options" title="Discussion options">${icon("more", 19)}</summary><div class="menu-panel">
       ${button("Hide discussion", `data-u-hide="${post.id}"`)}${button("Report discussion", 'data-u-report="discussion"')}
      </div></details>
    </div>`;
}

const replySeeds = {
  "old-web": [
    {
      user: "secondhand-signal",
      time: "1h",
      score: 6,
      text: "I still visit an archive of old radio manuals. The best scans have the original owner’s notes written in the margins. One says ‘turn this knob gently, you only get one more chance’ in pencil beside the diagram.",
    },
    {
      user: "nobody",
      time: "57m",
      score: 3,
      parent: 1,
      text: "Those handwritten fixes tell you more about the radio than the manual sometimes. It feels like someone reaching across fifty years to keep you from making the same mistake.",
    },
    {
      user: "orbit-17",
      time: "42m",
      score: 2,
      parent: 2,
      text: "When I scan my own manuals I keep the marks in. The stains are usually around the page that actually matters.",
    },
    {
      user: "northofnothing",
      time: "52m",
      score: 5,
      text: "A friend maps the little free libraries near her bus route. Every pin has a picture of the door and a note about the books she left. It makes a route I’ve never taken feel familiar.",
    },
    {
      user: "echo",
      time: "36m",
      score: 1,
      parent: 4,
      text: "There’s one near me that has a shelf reserved for cookbooks. Someone keeps folding slips of paper into the good recipes.",
    },
    {
      user: "somewhere",
      time: "19m",
      score: 2,
      text: "Our neighborhood weather station still has a page that uploads a picture of the river each morning. I check it when I’m out of town. You can see the water come up after a storm before you hear about it anywhere else.",
    },
    {
      user: "nobody",
      time: "8m",
      score: 1,
      parent: 6,
      text: "A website can be useful just by looking at the same place very carefully.",
    },
  ],
  lamp: [
    {
      user: "secondhand-signal",
      time: "3h",
      score: 5,
      text: "I sewed new handles onto the canvas bag my dad used for his tools. It’s scuffed on every side, but it still carries groceries.",
    },
    {
      user: "nobody",
      time: "2h",
      score: 2,
      parent: 1,
      text: "I like a visible repair. You can tell someone thought the thing was worth keeping.",
    },
    {
      user: "northofnothing",
      time: "40m",
      score: 3,
      text: "I brought a dead reading lamp to a repair café. They showed me how to find the correct replacement switch before I opened it.",
    },
  ],
  music: [
    {
      user: "secondhand-signal",
      time: "1h",
      score: 4,
      text: "The notes. I like seeing who played on a record before following them into another band.",
    },
    {
      user: "nobody",
      time: "46m",
      score: 2,
      parent: 1,
      text: "I found a drummer’s entire catalog that way. The booklet was the best search engine I had.",
    },
    {
      user: "northofnothing",
      time: "18m",
      score: 3,
      text: "A memory. There’s an album I still associate with the train home in the winter.",
    },
  ],
};
const previewContributions = () => uRead("contributions", []);
function threadReplies(post) {
  const seeds = (replySeeds[post.id] ?? []).map((r, index) => ({
    ...r,
    id: post.id + "-r" + (index + 1),
    parent: r.parent ? post.id + "-r" + r.parent : "",
  }));
  const written = previewContributions()
    .filter((r) => r.replyTo === post.id)
    .map((r) => ({ ...r, score: 0, time: "Just now" }));
  return [...seeds, ...written];
}
function renderReplies(post) {
  const all = threadReplies(post);
  const children = (parent, level) =>
    all
      .filter((r) => r.parent === parent)
      .map((reply) => {
        const nested = children(reply.id, level + 1);
        return `<article id="reply-${reply.id}" class="${level === 1 ? "u-nested" : ""}">
      <div class="u-post-meta">${publicByline(reply.user)}<time>${reply.time}</time></div>
      <p>${safe(reply.text)}</p>
      ${reactionRow(reply.id)}
      <div class="u-post-tools">${voteButtons(reply.id, reply.score)}
        <a class="u-tool-link" href="${href("compose", "reply-" + post.id) + "&parent=" + reply.id}">${icon("reply", 17)} Reply</a>
        <details class="disclosure"><summary class="icon-control" aria-label="Reply options" title="Reply options">${icon("more", 18)}</summary><div class="menu-panel">${button("Report reply", 'data-u-report="reply"')}</div></details>
      </div>
      ${nested ? (level >= 1 ? `<details class="u-context"><summary>Continue replies</summary>${nested}</details>` : nested) : ""}
    </article>`;
      })
      .join("");
  return (
    children("", 0) ||
    '<p class="meta">Someone has to start the conversation.</p>'
  );
}

function reviewDialog() {
  return `<dialog id="u-report-dialog" class="u-dialog" aria-labelledby="u-dialog-title">
    <h2 id="u-dialog-title">Report</h2>
    <form method="dialog" class="u-form"><p>The review uses fictional content. No report will be sent.</p>
      <label for="u-report-reason">Reason</label><select id="u-report-reason"><option>Harassment</option><option>Spam</option><option>Something else</option></select>
      <div class="button-row"><button class="button" value="cancel">Cancel</button><button class="button primary" value="report">Preview report</button></div>
    </form>
  </dialog>`;
}

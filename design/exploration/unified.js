"use strict";

Object.assign(icons, {
  home: '<path d="m3 10 9-7 9 7M5 9v11h14V9m-10 11v-6h6v6"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  people:
    '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 1 1 0 6m2 3a5 5 0 0 1 3 4v2"/>',
  person:
    '<circle cx="9" cy="7" r="3"/><path d="M3 19v-1a6 6 0 0 1 11-3m4-1v8m-4-4h8"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  compose: '<path d="M13 5H5v14h14v-8m-9 3 1-4L19 2l3 3-8 8z"/>',
  inbox: '<path d="M4 7h16l2 7v5H2v-5zM2 14h6l2 2h4l2-2h6"/>',
  pin: '<path d="m15 3 6 6-3 1-3 3v3h-2l-5-5V9h3l3-3zm-5 12-6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  down: '<path d="m6 10 6 6 6-6"/>',
});
const uRead = (key, initial) => {
  try {
    return (
      JSON.parse(sessionStorage.getItem("decognito-design-" + key)) ?? initial
    );
  } catch {
    return initial;
  }
};
const uWrite = (key, value) => {
  try {
    sessionStorage.setItem("decognito-design-" + key, JSON.stringify(value));
  } catch {
    // The fixture stays usable when storage is disabled.
  }
};
const uIconLink = (screen, glyph, label, state = "") =>
  `<a href="${href(screen, state)}" class="icon-control" aria-label="${label}" title="${label}">${icon(glyph)}</a>`;
const inbox = [
  { id: "orbit-17", text: "Told you.", time: "12:15", pinned: true, unread: 2 },
  {
    id: "nightglass",
    text: "You should definitely try it.",
    time: "11:42",
    pinned: true,
  },
  {
    id: "secondhand-signal",
    text: "Wait, where did you find that?",
    time: "11:36",
    unread: 3,
  },
  { id: "echo", text: "See you around.", time: "Yesterday", muted: true },
  {
    id: "404-not-found",
    text: "Thanks for the conversation.",
    time: "Yesterday",
  },
  {
    id: "northofnothing",
    text: "I found the name of that record.",
    time: "Mon",
    draft: "Is it the one with the blue sleeve?",
  },
  {
    id: "somewhere",
    text: "I’ve been thinking about that too.",
    time: "Sun",
    archived: true,
  },
];
const requestFixtures = [
  ["field-notes", "I liked your discussion about library sales."],
  ["river-walk", "Are you the person from the community radio thread?"],
];
const inboxRows = () =>
  [
    ...inbox,
    ...requestFixtures
      .filter(([id]) => uRead("requests", {})[id] === "Accepted")
      .map(([id, text]) => ({ id, text, time: "Today" })),
  ].map((entry) => ({
    ...entry,
    ...uRead("chat-" + entry.id, {}),
    draft: uRead("draft-" + entry.id, entry.draft || ""),
  }));
const nearbyUnread = () =>
  inboxRows()
    .filter((item) => !item.archived && !item.muted)
    .reduce((sum, item) => sum + (item.unread || 0), 0);
const currentContact = () =>
  inboxRows().find((item) => item.id === fixture) || inboxRows()[0];
const mutedGlyph = '<span class="row-flag">Muted</span>';
function unifiedNav() {
  const inChats = [
    "chats",
    "requests",
    "chat-manage",
    "privacy-chat",
    "invite",
    "restore",
  ].includes(page);
  const count = nearbyUnread();
  return `<nav class="u-bottom" aria-label="Primary">
    <a href="${href(["home", "thread", "poll", "compose"].includes(page) ? "home" : "early")}" ${!inChats ? 'aria-current="page"' : ""}>${icon("home", 19)} Home</a>
    <a href="${href("chats")}" ${inChats ? 'aria-current="page"' : ""}>${icon("chat", 19)} Chats ${count ? `<span class="u-badge">${count}<span class="visually-hidden"> unread</span></span>` : ""}</a>
  </nav>`;
}
function unifiedHeader() {
  return `<header class="site-header u-header"><div class="site-header-inner">
    ${brand("early")}
    <nav class="u-desktop" aria-label="Primary">${link("early", "Home", "nav-link")}${link("chats", "Chats", "nav-link")}</nav>
    <details class="disclosure identity-menu"><summary class="icon-control" aria-label="Profile and settings">${avatar("P")}</summary>
      <div class="menu-panel">${link("profile", "Your profile", "", "paper-moon")}${link("settings", "Settings")}${link("mine", "Your contributions")}${link("home", "Discussions")}${link("support", "Support us")}</div>
    </details>
  </div></header>`;
}
const topics = [
  {
    id: "old-web",
    user: "nightglass",
    area: "The old web",
    time: "2h",
    title: "What’s a small website you still visit on purpose?",
    text: "I keep a bookmark folder that feels more like a neighbourhood than a feed. One site adds a single photo of the same street every month. I’ve never been there, but I know what spring looks like on that corner.",
    score: 28,
    replies: 12,
    context:
      "I’m looking for personal sites that still feel tended by someone. An explanation is as welcome as a link.",
  },
  {
    id: "lamp",
    user: "nobody",
    area: "Making things",
    time: "4h",
    title: "The satisfaction of fixing something with the wrong tool",
    text: "I got an old lamp working with a paperclip and a new pull chain. I’m curious about the objects you’ve kept alive longer than anyone expected.",
    score: -2,
    replies: 7,
    solved: true,
  },
  {
    id: "music",
    user: "orbit-17",
    area: "Music",
    time: "Yesterday",
    title: "What do you keep from the albums you love?",
    text: "I used to save the booklet before I’d even played the record. Now I keep a text file with notes on what to listen for.",
    score: 11,
    replies: 4,
    poll: true,
  },
];
const publicByline = (name) =>
  name === "nobody"
    ? `<span class="u-byline nobody">${avatar("N")}<strong>@nobody</strong></span>`
    : `<span class="u-byline">${avatar(name[0].toUpperCase())}${profileLink(name)}</span>`;
const postRoute = (post) => href(post.poll ? "poll" : "thread", post.id);
const postLine = (post) =>
  `<div class="u-post-meta">${publicByline(post.user)}<span>${post.area}</span><time>${post.time}</time>${post.solved ? `<span class="u-solved">${icon("check", 15)} Solved</span>` : ""}</div>`;
function findingPeople() {
  return `<section class="u-find" aria-label="Find people">
    ${[
      [
        "globe",
        "Meet someone",
        "Someone new, somewhere in the world.",
        "match",
        "",
      ],
      [
        "people",
        "Shared interests",
        "Find something in common.",
        "match",
        "interests",
      ],
      ["person", "Find a friend", "Already know their username?", "search", ""],
    ]
      .map(
        ([glyph, label, sub, route, state]) =>
          `<a href="${href(route, state)}">${icon(glyph, 20)}<span><strong>${label}</strong><span>${sub}</span></span>${icon("next", 16)}</a>`,
      )
      .join("")}
  </section>`;
}
function uHome(filled = false) {
  if (!filled)
    return layout(
      `<div class="u-home-wrap">
    ${heading("Well, hello stranger.")}
    ${findingPeople()}
    ${fixture === "feed-off" ? '<section class="u-quiet-home"><p>A little peace and quiet. Nice.</p></section>' : `<section class="u-quiet-home"><div class="section-head"><h2>${link("home", "Discussions")}</h2>${uIconLink("compose", "compose", "Write a discussion")}</div><p>It’s a little quiet around here.<span>Someone has to start the conversation.</span></p></section>`}
  </div>`,
      { narrow: true },
    );
  const categories = [
    ["interests", "Interests"],
    ["friends", "Friends"],
    ["world", "World"],
    ["latest", "Latest"],
  ];
  const view = [...categories.map(([id]) => id), "saved"].includes(fixture)
    ? fixture
    : "interests";
  const available = allDiscussions().filter(
    (post) => !uRead("hidden-" + post.id, false),
  );
  const display = {
    saved: allDiscussions().filter((post) => uRead("saved-" + post.id, false)),
    interests: available,
    friends: available.filter((post) =>
      uRead("friends", ["nightglass", "orbit-17"]).includes(post.user),
    ),
    world: available.slice().sort((a, b) => b.score - a.score),
    latest: available
      .slice()
      .sort((a, b) =>
        a.time === "Just now" ? -1 : b.time === "Just now" ? 1 : 0,
      ),
  }[view];
  return layout(`<div class="u-feed">
    <section aria-label="Public discussions">
      <div class="u-heading-row">${heading("Discussions")}<div>${uIconLink("search", "search", "Search people and discussions")}${uIconLink("compose", "compose", "Write a discussion")}</div></div>
      <nav class="u-tabs" aria-label="Discussion views">${categories.map(([id, label]) => `<a href="${href("home", id)}"${view === id ? ' class="selected" aria-current="page"' : ""}>${label}</a>`).join("")}</nav>
      <div class="section-head"><details class="u-finder-details u-mobile-discovery"><summary>${icon("people", 17)} Find people ${icon("chevron", 15)}</summary>${findingPeople()}</details>
        <a href="${href("home", view === "saved" ? "interests" : "saved")}" class="u-tool-link">${icon("bookmark", 17)} ${view === "saved" ? "Back to feed" : "Saved"}</a></div>
      ${view === "saved" ? "<h2>Saved discussions</h2>" : ""}
      ${
        display.length
          ? display
              .map(
                (post) => `<article class="u-post">
        ${postLine(post)}<h2><a href="${postRoute(post)}">${safe(post.title)}</a></h2>
        <p>${safe(post.text)}</p>${postTools(post, threadReplies(post).length)}
      </article>`,
              )
              .join("")
          : '<div class="empty"><h2>It’s a little quiet around here.</h2><p>Someone has to start the conversation.</p></div>'
      }
      ${localStatus()}${reviewDialog()}
    </section>
    <aside class="u-feed-aside"><h2>Find people</h2>${findingPeople()}</aside>
  </div>`);
}
function allDiscussions() {
  const authored = previewContributions()
    .filter((item) => !item.replyTo)
    .map((item) => ({
      ...item,
      area: item.area ?? "The old web",
      time: "Just now",
      score: 0,
      poll: !!item.choices,
    }));
  return [...authored, ...topics];
}
function chatList(side = false, archived = false) {
  const previews = uRead("show-previews", true);
  const rows =
    fixture === "long-inbox"
      ? [
          ...inboxRows(),
          ...Array.from({ length: 68 }, (_, index) => ({
            id: "quiet-reader-" + (index + 1),
            text: "I’m working through a stack of library books. Have you found anything you’d read twice?",
            time: "Last week",
          })),
          {
            id: "shoreline-notebook-club",
            text: "There’s a long answer. I’ll start with the small part that matters.",
            time: "Last week",
          },
        ]
      : inboxRows();
  return rows
    .filter((item) => Boolean(item.archived) === archived)
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
    .map((item) => {
      const label = item.nickname || `@${item.id}`;
      const summary = item.draft
        ? previews
          ? "Draft · " + item.draft
          : "Draft"
        : previews
          ? item.text
          : "";
      return `<a class="u-chat-row ${item.unread ? "has-unread" : ""}" href="${href("chat", item.id)}" data-local-chat="${item.id}" ${side && item.id === currentContact().id ? 'aria-current="page"' : ""}>
        ${avatar(item.id[0].toUpperCase())}
        <span class="u-chat-content"><strong>${safe(label)}</strong>${summary ? `<span class="snippet">${safe(summary)}</span>` : ""}</span>
        <span class="u-chat-end"><time>${item.time}</time><span>${item.muted ? mutedGlyph : ""}${item.pinned ? `${icon("pin", 14)}<span class="visually-hidden">Pinned</span>` : ""}${item.unread ? `<span class="u-badge">${item.unread}<span class="visually-hidden"> unread</span></span>` : ""}</span></span>
      </a>`;
    })
    .join("");
}
function mailbox() {
  const archived = fixture === "archive";
  const empty = fixture === "empty";
  return layout(
    `<section class="u-mailbox">
    <div class="u-heading-row">${heading(archived ? "Archived chats" : "Chats")}<div>${uIconLink("search", "compose", "Start a chat")}</div></div>
    <label class="visually-hidden" for="chat-search">Search conversations on this device</label>
    <input id="chat-search" type="search" placeholder="Search conversations" autocomplete="off"/>
    ${archived ? link("chats", "Back to chats", "u-archive-link") : `<a class="u-requests" href="${href("requests")}">${icon("inbox", 19)} <span>Message requests</span><strong>${requestFixtures.filter(([id]) => !uRead("requests", {})[id]).length}</strong>${icon("next", 16)}</a>`}
    <div class="u-chat-list" id="u-chat-list">${empty ? `<div class="empty"><h2>Not even a hello?</h2><p>Find a friend or meet someone new.</p>${link("search", "Find a friend", "quiet-button")}</div>` : chatList(false, archived)}</div>
    <p class="meta" id="chat-empty" role="status" hidden>No conversations found on this device.</p>
    ${!archived ? link("chats", "Archived chats", "u-archive-link", "archive") : ""}
  </section>`,
    { narrow: true },
  );
}
function activeChat() {
  const item = currentContact();
  return chat({
    contact: [item.id[0], item.id, item.text, item.time],
    sidebarHeading: `<div class="u-chat-brand">${brand("early")}</div>${link("chats", "Chats")}`,
    history: chatMessages(item).map(privateMessage).join(""),
    aside: `<label for="chat-search" class="visually-hidden">Search conversations on this device</label><input id="chat-search" type="search" placeholder="Search conversations" autocomplete="off"/><div class="u-chat-list" id="u-chat-list">${chatList(true)}</div><p class="meta" id="chat-empty" role="status" hidden>No conversations found on this device.</p><div class="u-side-archive">${link("chats", "Archived chats", "", "archive")}</div><nav class="u-chat-side-links" aria-label="Chat workspace">${link("early", "Home")}${link("settings", "Settings")}</nav>`,
    title: item.nickname ? `${safe(item.nickname)}` : profileLink(item.id),
    actions: `${link("chat-manage", "Manage conversation", "", item.id)}${link("privacy-chat", "Conversation privacy", "", item.id)}${link("invite", "Invite link")}`,
    draft: item.draft,
  });
}
function chatManage() {
  const item = currentContact();
  return layout(
    `<div class="flow">${link("chat", "Back to conversation", "quiet-button", item.id)}
    ${heading("Manage conversation", `@${item.id}`)}
    <form id="chat-settings" class="u-form">
      <label for="chat-nickname">Private nickname</label><input id="chat-nickname" name="nickname" maxlength="40" value="${safe(item.nickname ?? "")}" placeholder="Name this contact"/>
      <label for="chat-note">Private note</label><textarea id="chat-note" name="note" rows="3" maxlength="300" placeholder="Something you want to remember">${safe(item.note ?? "")}</textarea>
      <p class="meta" id="chat-note-scope">Nickname and note are for you on this device.</p>
      <fieldset>
        <legend class="visually-hidden">Conversation actions</legend>
        ${[
          ["pinned", "Pin conversation"],
          ["muted", "Mute conversation"],
          ["archived", "Archive conversation"],
        ]
          .map(
            ([name, label]) =>
              `<label class="checkbox"><input type="checkbox" name="${name}" ${item[name] ? "checked" : ""} />${label}</label>`,
          )
          .join("")}
      </fieldset>
      <button class="button primary">Save changes</button>
    </form>${localStatus()}
  </div>`,
    { narrow: true },
  );
}
function requestsView() {
  return layout(
    `${link("chats", "Back to chats", "quiet-button")}${heading("Message requests", "Decide who can start a conversation with you.")}
    ${requestFixtures
      .map(([person, context]) => {
        const state = uRead("requests", {})[person];
        return `<article class="u-request" data-request="${person}"><h2>@${person}</h2><p>${context}</p>
        ${state ? "" : `<div class="button-row">${button("Accept request", 'data-u-request="Accepted"', "button primary")}${button("Decline", 'data-u-request="Declined"')}</div>`}
        <p role="status">${state ? state + " in the preview." : ""}</p></article>`;
      })
      .join("")}`,
    { narrow: true },
  );
}
function publicPost() {
  const post =
    allDiscussions().find((item) => item.id === fixture) ??
    topics[page === "poll" ? 2 : 0];
  const ballot = uRead("ballot-" + post.id, "");
  const choices = post.choices ?? [
    "The liner notes",
    "A favorite track",
    "A memory of where I heard it",
  ];
  const counts = choices.map(
    (_, index) =>
      (post.choices ? 0 : [12, 6, 3][index]) +
      (ballot === String(index) ? 1 : 0),
  );
  const total = counts.reduce((a, b) => a + b, 0);
  return layout(
    `<div class="u-thread">${link("home", "Back to discussions", "quiet-button")}
    <article class="u-full-post">
      ${postLine(post)}${heading(safe(post.title))}<p class="u-article-copy">${safe(post.text)}</p>
      ${post.context ? `<details class="u-context" open><summary>From the author</summary><p>${safe(post.context)}</p></details>` : ""}
      ${post.poll ? `<form id="u-poll" data-topic="${post.id}"><fieldset><legend>Pick one</legend>${choices.map((item, i) => `<label class="u-poll-option"><input type="radio" name="choice" value="${i}" ${ballot === String(i) ? "checked" : ""} required/><span>${safe(item)}</span><span>${total ? Math.round((100 * counts[i]) / total) : 0}%</span></label>`).join("")}</fieldset><button class="button">${ballot !== "" ? "Change vote" : "Vote"}</button><p class="meta">${total} votes · Closes tomorrow</p></form>` : ""}
      ${postTools(post, threadReplies(post).length)}
    </article>
    <section class="u-replies" id="replies" aria-label="Replies">
      <div class="section-head"><h2>Replies</h2>${link("compose", "Write a reply", "quiet-button", "reply-" + post.id)}</div>
      ${renderReplies(post)}
    </section>${localStatus()}${reviewDialog()}
  </div>`,
    { narrow: true },
  );
}
function writePost() {
  const replyTo =
    fixture.startsWith("reply-") &&
    allDiscussions().some((post) => post.id === fixture.slice(6))
      ? fixture.slice(6)
      : "";
  const isPoll = fixture === "poll";
  const parent =
    replyTo &&
    threadReplies(allDiscussions().find((post) => post.id === replyTo)).some(
      (reply) => reply.id === params.get("parent"),
    )
      ? params.get("parent")
      : "";
  return layout(
    `<div class="flow u-write">${heading(replyTo ? "Write a reply" : "Start a discussion")}
    <form id="u-write-post" class="u-form" data-reply="${replyTo}" data-parent="${parent}" data-poll="${isPoll}">
      ${replyTo ? "" : `<nav class="u-tabs" aria-label="Post format">${link("compose", "Discussion", isPoll ? "" : "selected")}${link("compose", "Poll", isPoll ? "selected" : "", "poll")}</nav><label for="post-title">${isPoll ? "Question" : "Title"}</label><input id="post-title" name="title" maxlength="120" required value="${isPoll ? "" : "What skill did you learn from a neighbor?"}"/>`}
      <label for="post-body">${replyTo ? "Reply" : "Body"}</label>
      <textarea id="post-body" name="body" rows="${replyTo ? 4 : 5}" required>${replyTo ? "" : "A neighbor showed me how to mend a sweater without making the repair invisible. What did someone near you teach you?"}</textarea>
      ${isPoll ? `<div class="u-form" id="poll-choices"><label for="choice-1">Option 1</label><input id="choice-1" name="choice" required><label for="choice-2">Option 2</label><input id="choice-2" name="choice" required></div>${button("Add option", "data-u-option")}` : ""}
      ${replyTo ? "" : `<label for="post-topic">Topic</label><select id="post-topic" name="area"><option>The old web</option><option>Making things</option><option>Music</option></select>`}
      ${replyTo ? "" : `<label for="post-context">Context <span class="meta">Optional</span></label><textarea id="post-context" name="context" rows="2" placeholder="What would help readers answer?"></textarea>`}
      <fieldset class="u-identity-choice"><legend>Post as</legend>
        <label>${avatar("P")} <span>@paper-moon</span> <input type="radio" name="identity" value="paper-moon" ${!fixture.endsWith("anonymous") ? "checked" : ""}/></label>
        <label>${avatar("N")} <span>@nobody</span> <input type="radio" name="identity" value="nobody" ${fixture.endsWith("anonymous") ? "checked" : ""}/></label>
        <p class="meta">With @nobody, readers see the shared name and avatar. You can still manage the contribution from your account.</p>
      </fieldset>
      <div class="button-row"><button class="button primary">${replyTo ? "Preview reply" : "Preview post"}</button>${link(replyTo ? "thread" : "home", "Cancel", "button", replyTo)}</div>
    </form>${localStatus()}
  </div>`,
    { narrow: true },
  );
}
function myContributions() {
  const entries = previewContributions();
  return layout(
    `${heading("Your contributions", "This is your private author view in the preview.")}
    ${
      entries.length
        ? entries
            .map(
              (entry) => `<article class="u-post">${publicByline(entry.user)}
      <h2>${safe(entry.title || "Reply")}</h2><p>${safe(entry.text)}</p>
      <details class="u-context"><summary>Edit contribution</summary>
        <form class="u-form" data-u-edit="${entry.id}"><label for="edit-${entry.id}">Body</label><textarea id="edit-${entry.id}" name="body" required>${safe(entry.text)}</textarea><button class="button">Save edit</button></form>
      </details>
      <div class="button-row">${link(entry.replyTo ? "thread" : entry.choices ? "poll" : "thread", "Open discussion", "button", entry.replyTo || entry.id)}${button("Delete preview", `data-u-delete="${entry.id}"`)}</div>
    </article>`,
            )
            .join("")
        : '<div class="empty"><h2>Your posts and replies will appear here.</h2></div>'
    }${localStatus()}`,
    { narrow: true },
  );
}
function uProfile() {
  if (fixture === "nobody")
    return layout(
      `${heading("Profile unavailable")} ${link("home", "Return to discussions", "quiet-button")}`,
      { narrow: true },
    );
  const id = [
    "orbit-17",
    "nightglass",
    "secondhand-signal",
    "northofnothing",
    "paper-moon",
    "echo",
    "404-not-found",
    "somewhere",
  ].includes(fixture)
    ? fixture
    : "orbit-17";
  const self = id === "paper-moon";
  const hidden = self && !uRead("show-score", true);
  const friend = uRead("friends", ["nightglass", "orbit-17"]).includes(id);
  return layout(
    `<div class="u-profile">${avatar(id[0].toUpperCase())}${heading("@" + id)}
    <p>${self ? "Usually somewhere with a notebook." : "I keep notes on the things I make and the things I find."}</p>
    <p class="u-join-hint">Interests: ${self ? "The old web, making things" : "Music, the old web"}</p><div class="u-profile-stats"><span>${self ? "3" : "8"} public discussions</span>${hidden ? "" : `<span><strong>${Math.max(1, self ? -4 : 42)}</strong> Upvotes</span>`}</div>
    <div class="button-row">${self ? link("settings", "Privacy settings", "button") : `${link("request", "Request a chat", "button", id)}${button(friend ? "Remove friend" : "Add friend", `data-u-friend="${id}" aria-pressed="${friend}"`)}`}${button("Copy profile link", "data-share")}</div>${localStatus()}
  </div>`,
    { narrow: true },
  );
}
function uSettings() {
  return layout(
    `${heading("Settings")}
    <section class="u-settings-section"><h2>Public profile</h2><label class="checkbox"><input id="u-show-score" type="checkbox" ${uRead("show-score", true) ? "checked" : ""} />Show my upvotes</label><p>Upvotes show the net points from posts you make under your username, with a displayed minimum of 1.</p></section>
    <section class="u-settings-section"><h2>Chats on this device</h2><label class="checkbox"><input id="u-show-previews" type="checkbox" ${uRead("show-previews", true) ? "checked" : ""} />Show message previews in Chats</label>${link("privacy-chat", "Conversation privacy", "quiet-button")}</section>
    <section class="u-settings-section"><h2>Appearance</h2><label for="theme">Theme</label> <select id="theme">${["dark", "light", "system"].map((value) => `<option value="${value}" ${currentTheme === value ? "selected" : ""}>${value[0].toUpperCase() + value.slice(1)}</option>`).join("")}</select></section>
    ${localStatus()}`,
    { narrow: true },
  );
}
function uMatch() {
  if (
    ![
      "waiting",
      "noMatch",
      "intro",
      "accepted",
      "interrupted",
      "ended",
      "hidden",
      "share",
      "waiting-share",
      "revealed",
    ].includes(fixture)
  ) {
    return layout(
      `<div class="flow">${heading("Meet someone", "Start a conversation under a shared anonymous label.")}
      ${findingPeopleMode()}${action("match", "Find a match", "waiting")}
    </div>`,
      { narrow: true },
    );
  }
  const scenes = {
    waiting: [
      "Looking for someone",
      "You can leave the queue whenever you like.",
      [
        ["match", "Preview introduction", "intro"],
        ["match", "Cancel search", ""],
      ],
    ],
    noMatch: [
      "No match yet",
      "Try a wider search or keep waiting.",
      [
        ["match", "Try Anywhere", ""],
        ["match", "Keep waiting", "waiting"],
      ],
    ],
    interrupted: [
      "Connection interrupted",
      "Check your connection before trying again.",
      [["match", "Try again", "waiting"]],
    ],
    intro: [
      "You found a match",
      "Both people need to accept before the conversation can start. Your permanent username stays hidden.",
      [
        ["match", "Accept introduction", "accepted"],
        ["match", "Skip", "waiting"],
      ],
    ],
    accepted: [
      "Waiting for the other person",
      "They can accept or skip the introduction.",
      [
        ["match", "Preview accepted chat", "hidden"],
        ["match", "Cancel", ""],
      ],
    ],
    hidden: [
      "Your match",
      "You’re chatting without exchanging usernames.",
      [
        ["chat", "Open anonymous conversation", "anonymous"],
        ["match", "Ask to exchange usernames", "share"],
        ["match", "End conversation", "ended"],
      ],
    ],
    share: [
      "Exchange usernames?",
      "If the other person agrees, you’ll each see the other’s permanent username. This is optional.",
      [
        ["match", "Send request", "waiting-share"],
        ["match", "Keep chatting anonymously", "hidden"],
      ],
    ],
    "waiting-share": [
      "Request sent",
      "Both of you must agree before either username is shown.",
      [
        ["match", "Preview mutual agreement", "revealed"],
        ["match", "Cancel request", "hidden"],
      ],
    ],
    revealed: [
      "Usernames exchanged",
      "You can now see your match as @orbit-17.",
      [["chat", "Continue to conversation", "orbit-17"]],
    ],
    ended: [
      "Conversation ended",
      "You can look for another introduction any time.",
      [["match", "Find someone else", ""]],
    ],
  };
  const [title, body, actions] = scenes[fixture];
  return layout(
    `<div class="flow">${heading(title, body)}<div class="button-row">${actions.map(([dest, label, state], index) => (index === 0 ? action(dest, label, state) : link(dest, label, "button", state))).join("")}</div></div>`,
    { narrow: true },
  );
}
function findingPeopleMode() {
  return `<fieldset class="u-settings-section"><legend>Match by</legend><label class="checkbox"><input type="radio" name="criteria" ${fixture !== "interests" ? "checked" : ""}/>Anywhere</label><label class="checkbox"><input type="radio" name="criteria" ${fixture === "interests" ? "checked" : ""}/>Shared interests</label></fieldset>`;
}
function privacyChat() {
  return layout(
    `<div class="flow">${heading("Between the two of you.")}
    <dl class="u-privacy-facts"><dt>Who’s here</dt><dd>You and the other participant. In an anonymous match, usernames are shared only if both people agree.</dd><dt>What’s local</dt><dd>Local unread counts, private notes and nicknames stay on this device in this design.</dd><dt>What copies can remain</dt><dd>The other participant may copy or capture messages, including in an expiring conversation.</dd></dl>
    <div class="button-row">${link("invite", "Invite link and expiry", "button")}${link("restore", "Mutual Restore", "button")}</div>
    <p class="meta">Preview of proposed behavior. These controls do not create or secure a real conversation.</p>
  </div>`,
    { narrow: true },
  );
}
function inviteView() {
  return layout(
    `<div class="flow">${heading("Temporary invitation", "A temporary link would open a message request. The person receiving it can choose whether to continue.")}
    <div class="u-form"><label for="invite-time">Link expires after</label><select id="invite-time"><option>1 hour</option><option>24 hours</option></select>
    <label for="chat-time">Conversation expiry</label><select id="chat-time"><option>Keep conversation</option><option>After 1 day</option><option>After 7 days</option></select>
    <p class="meta">Both participants would see and confirm a conversation expiry. Copies someone saved may remain.</p>
    ${button("Preview invitation", "data-preview-invite", "button primary")}</div>${localStatus()}</div>`,
    { narrow: true },
  );
}
function restoreView() {
  return layout(
    `<div class="flow">${heading("Mutual Restore", "Ask the other participant to share messages they still have. Both people need to agree, and you’ll need to verify this device first.")}
    ${fixture === "pending" ? '<p role="status">Waiting for mutual approval in this example.</p>' : action("restore", "Preview restore request", "pending")}
    <p class="meta">Only retained messages could be restored. This is a design preview.</p>
  </div>`,
    { narrow: true },
  );
}
function uType() {
  const example =
    "I found the old recipe on a folded piece of paper. Someone had written “give it another ten minutes” in the margin.";
  return layout(
    `${heading("Typography at reading size")}
    <div class="u-type-examples"><section><h2>Previous reading style</h2><p class="u-type-before">${example} <span class="technical">@orbit-17 · 12:15</span></p><p class="meta">Recursive · proportional body · near-mono handles and times</p></section>
    <section><h2>Revised reading style</h2><p class="u-type-after">${example} <span>@orbit-17 · 12:15</span></p><p class="meta">Recursive · proportional body, handles and times</p></section>
    <section><h2>Selected reading style</h2><p class="bubble">${example}</p><p class="meta">System UI · 16px. Open letterforms distinguish reading text from the brand.</p></section>
    <section><div class="wordmark">decognito</div><h2 class="u-type-brand">Who are you?</h2>${link("landing", '<span aria-hidden="true">[</span> Go decognito <span aria-hidden="true">]</span>', "signature")}</section></div>`,
    { narrow: true, publicPage: true },
  );
}
const unifiedRoutes = {
  ...screens,
  components: uComponents,
  identity: joinView,
  verify: joinView,
  early: () => uHome(),
  home: () => uHome(true),
  chats: mailbox,
  chat: () =>
    fixture === "anonymous"
      ? chat({
          contact: [
            "",
            "Your match",
            "I’m also here for the old web discussions.",
            "Just now",
          ],
          title: "Your match",
          aside: "",
          banner: `<p class="connection u-anonymous-banner">Usernames are hidden. ${link("match", "Exchange usernames", "", "share")}</p>`,
          actions: link("privacy-chat", "Conversation privacy"),
        })
      : activeChat(),
  requests: requestsView,
  "chat-manage": chatManage,
  thread: publicPost,
  poll: publicPost,
  compose: writePost,
  mine: myContributions,
  profile: uProfile,
  settings: uSettings,
  match: uMatch,
  "privacy-chat": privacyChat,
  invite: inviteView,
  restore: restoreView,
  type: uType,
};
function uComponents() {
  return layout(
    `<div class="u-component-study">${heading("Controls")}
    <section><h2>Actions</h2><div class="button-row">
      ${action("identity", "Continue")}${link("home", "Secondary action", "button")}${link("landing", '<span aria-hidden="true">[</span> Go decognito <span aria-hidden="true">]</span>', "signature")}
      <button class="button primary" disabled>Submitting…</button>
    </div></section>
    <section><h2>Fields</h2><label for="u-component-input">Username</label><div class="u-entry"><span aria-hidden="true">@</span><input id="u-component-input" value="unknown-stranger"></div>
    <label class="checkbox"><input type="checkbox"> I understand my username is permanent.</label></section>
    <section><h2>Discussion actions</h2>${postTools(topics[0], threadReplies(topics[0]).length)}</section>
    <section><h2>Message</h2>${privateMessage(chatMessages({ id: "orbit-17" })[3])}</section>${localStatus()}${reviewDialog()}
  </div>`,
    { narrow: true },
  );
}
const uReview = [
  ["components", "Reusable controls"],
  ["chats", "Long conversation list", "long-inbox"],
  ["landing", "Landing"],
  ["early", "Early Home"],
  ["home", "Populated discussions"],
  ["home", "Saved discussions", "saved"],
  ["thread", "Discussion thread"],
  ["thread", "Solved discussion", "lamp"],
  ["poll", "Poll"],
  ["compose", "Anonymous post", "anonymous"],
  ["compose", "Reply", "reply-old-web"],
  ["compose", "Poll composition", "poll"],
  ["mine", "Private contributions"],
  ["chats", "Chats"],
  ["chats", "Archived chats", "archive"],
  ["requests", "Message requests"],
  ["chat", "Conversation", "orbit-17"],
  ["chat-manage", "Private conversation actions", "orbit-17"],
  ["profile", "Profile", "paper-moon"],
  ["settings", "Privacy settings"],
  ["identity", "Account creation"],
  ["identity", "Onboarding verification retry", "failure"],
  ["identity", "Onboarding expired verification", "expired"],
  ["identity", "Onboarding interrupted submission", "interrupted"],
  ["match", "Anonymous introduction", "intro"],
  ["chat", "Anonymous conversation", "anonymous"],
  ["match", "Username exchange", "share"],
  ["match", "Mutual agreement", "revealed"],
  ["privacy-chat", "Conversation privacy"],
  ["invite", "Temporary invite and expiry"],
  ["restore", "Mutual Restore"],
  ["type", "Typography comparison"],
];
function unifiedReview() {
  return `<main id="main" class="page narrow u-review">${heading("Decognito design review", "Final design refinement. Every interaction uses fictional data.")}
    <nav aria-label="Review screens">${uReview.map(([route, label, state]) => link(route, label, "", state)).join("")}</nav>
    <p><a href="index.html">View the three earlier directions</a></p>
  </main>`;
}
const routeEntry = uReview.find(
  ([route, , state]) => route === page && (state ?? "") === fixture,
);
document.title = `${routeEntry?.[1] ?? pages[page] ?? "Design review"} · Decognito (fixture)`;
document.querySelector("#app").innerHTML =
  page === "review" || !Object.hasOwn(unifiedRoutes, page)
    ? unifiedReview()
    : unifiedRoutes[page]();

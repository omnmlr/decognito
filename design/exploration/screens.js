"use strict";

const unified = document.documentElement.hasAttribute("data-unified");
const params = new URLSearchParams(location.search);
const directions = {
  centered: "Centered",
  editorial: "Editorial",
  compact: "Compact",
};
const direction = unified
  ? "centered"
  : Object.hasOwn(directions, params.get("d"))
    ? params.get("d")
    : "editorial";
const currentTheme = params.get("theme") || "dark";
const fixture = params.get("state") || "";
const page = params.get("screen") || "review";
const pages = {
  landing: "Landing",
  identity: "Create your identity",
  early: "Home · early",
  home: "Home · established",
  match: "Meet someone",
  search: "Find someone",
  chats: "Chats",
  chat: "Conversation",
  profile: "Public profile",
  thread: "Discussion",
  settings: "Settings",
  support: "Support",
  type: "Recursive specimens",
};
const icons = {
  search: '<circle cx="10.7" cy="10.7" r="6.7"/><path d="m16 16 4.2 4.2"/>',
  chat: '<path d="M20 11.5a7.7 7.7 0 0 1-7.9 7.6c-1.2 0-2.4-.2-3.5-.7L4 20l1.3-4.1A7.1 7.1 0 0 1 4 11.5a8 8 0 0 1 16 0Z"/>',
  arrow: '<path d="M4.5 12h14m-6-6 6 6-6 6"/>',
  back: '<path d="M19.5 12h-14m6-6-6 6 6 6"/>',
  smile:
    '<circle cx="12" cy="12" r="8"/><path d="M8.3 13.5c.8 1.5 2.1 2.1 3.7 2.1s2.9-.6 3.7-2.1M9 9.8h.1m5.8 0h.1"/>',
  send: '<path d="m19.8 4.4-5.2 15a.8.8 0 0 1-1.4.1l-3.1-5.6-5.6-3.1a.8.8 0 0 1 .1-1.4L19.6 4a.2.2 0 0 1 .2.4ZM10.2 13.8l4.5-4.5"/>',
  more: '<path d="M12 5h.01M12 12h.01M12 19h.01" stroke-width="3.1"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
const icon = (name, size = 20) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
const safe = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const href = (screen, state = "") => {
  const query = new URLSearchParams(
    unified ? { screen } : { d: direction, screen },
  );
  if (state) query.set("state", state);
  if (["light", "system"].includes(currentTheme))
    query.set("theme", currentTheme);
  return `?${query}`;
};
const link = (screen, label, className = "", state = "") =>
  `<a class="${className}" href="${href(screen, state)}">${label}</a>`;
const action = (screen, label, state = "") =>
  link(screen, label, "button primary", state);
const brand = (to = "landing") => link(to, "decognito", "wordmark");
const heading = (title, description = "") =>
  `<div class="page-heading"><h1>${title}</h1>${description ? `<p>${description}</p>` : ""}</div>`;
const meta = (text) => `<p class="meta">${text}</p>`;
const avatar = (letter) =>
  `<span class="avatar" aria-hidden="true">${letter}</span>`;
const profileLink = (user) => link("profile", `@${user}`, "handle", user);
const localStatus = () => '<p class="status" id="feedback" role="status"></p>';
const button = (label, attrs = "", className = "button") =>
  `<button type="button" class="${className}" ${attrs}>${label}</button>`;

function header(publicPage = false) {
  if (unified && !publicPage) return unifiedHeader();
  return `<header class="site-header"><div class="site-header-inner">
    ${brand(publicPage ? "landing" : "early")}
    ${
      publicPage
        ? `<nav aria-label="Site">${link("support", "Support us", "nav-link")}</nav>`
        : `<nav class="site-nav" aria-label="Main">
          ${link("search", icon("search") + "<span>Search</span>", "nav-link nav-search")}
          ${link("chats", icon("chat") + "<span>Chats</span>", "nav-link nav-chats")}
          <details class="disclosure identity-menu"><summary class="icon-control" aria-label="Identity menu" title="Identity menu">${avatar("p")}</summary>
          <div class="menu-panel">${link("profile", "Your profile", "", "paper-moon")}${link("settings", "Settings")}${link("home", "Discussions")}${link("support", "Support us")}</div></details>
        </nav>`
    }
  </div></header>`;
}

function footer() {
  return `<footer class="site-footer"><nav aria-label="About Decognito">
    ${link("privacy", "Privacy")}${link("terms", "Terms")}${link("community", "Community principles")}
    <a href="https://github.com/omnmlr/decognito">Source code</a>
  </nav></footer>`;
}

function layout(
  content,
  { narrow = false, publicPage = false, footerOn = false } = {},
) {
  return `<div class="layout">${header(publicPage)}
    <main id="main" class="page ${narrow ? "narrow" : ""}">${content}</main>
    ${footerOn ? footer() : ""}
    ${unified && !publicPage ? unifiedNav() : ""}
  </div>`;
}

function landing() {
  return `<div class="layout landing-layout">${header(true)}
    <main id="main" class="hero">
      <div class="hero-heading"><h1>Who are you?<span>Actually, don’t tell us.</span></h1></div>
      <div class="hero-actions">
        <p class="hero-lede">Meet interesting people, connect with friends and speak your mind without sharing your real-world identity.</p>
        ${link("identity", '<span aria-hidden="true">[</span> Go decognito <span aria-hidden="true">]</span>', "signature")}
        <p class="hero-proof">No email. No phone number. No real name required.</p>
        <p class="hero-signin">Already have an identity? ${link("signin", "Sign in")}</p>
      </div>
    </main>${footer()}
  </div>`;
}

function identity() {
  return layout(
    `<div class="identity-grid">
    ${heading("Create your identity", "A name of your own. You decide what else to share.")}
    <div class="identity-form">
      <p class="meta" id="identity-step">1 of 3 · Username</p>
      <div data-identity-step="1">
        <h2 id="name-heading">Choose a username</h2>
        <p id="permanence">Pick a name you don’t use elsewhere. You can’t change it after joining.</p>
        <label for="example-name">Try an example username</label>
        <select id="example-name" aria-describedby="permanence">
          <option value="">Choose an example</option><option>paper-moon</option><option>orbit-17</option><option>nightglass</option>
        </select>
        <details class="inline-detail"><summary>Username rules</summary><p>Use 3 to 24 ASCII letters, numbers or single hyphens. Start and end with a letter or number. Names are stored in lowercase. @nobody is reserved.</p></details>
        <label class="checkbox"><input id="permanent-name" type="checkbox" /> I understand my username is permanent.</label>
        <details class="inline-detail"><summary>Before you join</summary><p>Your public profile and posts can be seen and copied by anyone. Use a separate username and leave personal details out. Read the ${link("privacy", "privacy notice")}, ${link("terms", "terms")} and ${link("community", "community principles")}.</p></details>
        ${button("Continue", 'data-step="2"', "button primary")}
      </div>
      <div data-identity-step="2" hidden>
        <h2>Got a pen?</h2>
        <p>Save your password in a password manager. If you lose it, we can’t get your account back.</p>
        <p>Use a unique password or passphrase of at least 20 characters.</p>
        <label for="example-password">Example password</label>
        <div class="field-row"><input id="example-password" class="technical" type="password" value="quiet trains pass beneath the river" readonly autocomplete="off" />
        ${button("Show", 'data-show aria-controls="example-password" aria-pressed="false"')}</div>
        <p class="meta">The example is public. Use a different password for a real account.</p>
        <label class="checkbox"><input id="saved-example" type="checkbox" /> I understand I’d need to save my password somewhere safe.</label>
        <div class="button-row">${button("Continue", 'data-step="3"', "button primary")}${button("Back", 'data-step="1"')}</div>
      </div>
      <div data-identity-step="3" hidden>
        <h2>Make it yours</h2><p>Add an interest if you like. You can do this later.</p>
        <fieldset class="choices"><legend>Interests</legend>
          <label class="checkbox"><input type="checkbox" /> Music</label>
          <label class="checkbox"><input type="checkbox" /> Making things</label>
          <label class="checkbox"><input type="checkbox" /> The old web</label>
        </fieldset>
        <div class="button-row">${unified ? action("verify", "Continue to verification") : action("early", "Preview home")}${button("Back", 'data-step="2"')}</div>
      </div>
      ${localStatus()}
    </div>
  </div>`,
    { publicPage: true },
  );
}

const posts = [
  {
    user: "nightglass",
    time: "2 hours ago",
    tag: "The old web",
    title: "What’s a small website you still visit on purpose?",
    body: "I keep a folder of bookmarks that feels more like a neighbourhood than a feed. There’s a rhythm to visiting a site that gets a new page every few months. I’d like a few more places like that.",
    replies: 12,
    votes: 28,
  },
  {
    user: "secondhand-signal",
    time: "4 hours ago",
    tag: "Making things",
    title: "The satisfaction of fixing something with the wrong tool",
    body: "Today I repaired a lamp with a paperclip and a very patient neighbour. What have you salvaged lately?",
    replies: 5,
    votes: 13,
  },
  {
    user: "northofnothing",
    time: "Yesterday",
    tag: "Music",
    title: "What do you listen to when you want to hear the room again?",
    body: "I keep coming back to recordings with space around the notes. Room sound and quiet mistakes welcome.",
    replies: 3,
    votes: 9,
  },
];
function discussion(post, full = false) {
  return `<article class="post">
    <div class="post-meta">${profileLink(post.user)}<span>·</span><span>${post.time}</span><span>·</span><span>${post.tag}</span></div>
    ${full ? `<h1>${post.title}</h1>` : `<h3>${link("thread", post.title)}</h3>`}
    <p>${post.body}</p>
    ${
      full
        ? `<div class="post-actions">
      ${button(`Upvote · ${post.votes}`, `data-vote="${post.votes}" aria-pressed="false"`, "quiet-button")}
      ${button("Save", 'data-toggle="Saved" aria-pressed="false"', "quiet-button")}
      ${button("Copy link", "data-share", "quiet-button")}
      <details class="disclosure"><summary class="icon-control" aria-label="Discussion options" title="Discussion options">${icon("more")}</summary>
      <div class="menu-panel">${button("Mute discussion", 'data-note="This discussion would be muted in your feed."')}${link("report", "Report discussion")}</div></details>
    </div>`
        : `<div class="post-actions">${link("thread", `${post.replies} replies`)}</div>`
    }
  </article>`;
}

function invitations() {
  return `<section class="invitations" aria-label="Find people">
    <a href="${href("match")}" class="invitation"><strong>Meet someone</strong><span>Find a person who’s up for a chat.</span>${icon("arrow")}</a>
    <a href="${href("match", "interests")}" class="invitation"><strong>Find your kind of people</strong><span>Start with something you have in common.</span>${icon("arrow")}</a>
    <a href="${href("search")}" class="invitation"><strong>Find a friend</strong><span>Look up someone by username.</span>${icon("arrow")}</a>
  </section>`;
}

function home(early) {
  const off = fixture === "feed-off";
  return layout(`${heading(early ? "Well, hello stranger." : "Home")}
  <div class="home-grid ${early ? "is-early" : ""} ${off ? "feed-off" : ""}">
    ${invitations()}
    ${
      off
        ? ""
        : `<section class="discussions" aria-labelledby="discussions">
      <div class="section-head"><h2 id="discussions">Discussions</h2>${link("compose", icon("plus", 16) + " Start a discussion", "quiet-button")}</div>
      ${
        early
          ? `<div class="empty"><h3>It’s a little quiet around here.</h3><p>Someone has to start the conversation.</p></div>`
          : `<div class="filters" role="group" aria-label="Discussion filters">${["Interests", "Friends", "World", "Latest"].map((label) => button(label, `data-filter="${label}" aria-pressed="${label === "Interests"}"`, "filter")).join("")}</div><div id="post-results">${posts.map((post) => discussion(post)).join("")}</div>`
      }
    </section>`
    }
  </div>`);
}

function match() {
  const copy = {
    waiting: [
      "Looking for good company...",
      "We’ll let you know here when there’s an introduction.",
      [
        link("match", "Cancel search", "button"),
        link("home", "Browse discussions", "quiet-button"),
      ],
    ],
    noMatch: [
      "Nobody found yet.",
      "You can keep looking here or try Anywhere.",
      [
        action("match", "Keep looking", "waiting"),
        link("match", "Try Anywhere", "button"),
      ],
    ],
    intro: [
      "Meet @orbit-17",
      "You both picked Music. Chat starts when you both accept.",
      [
        action("match", "Accept introduction", "accepted"),
        link("match", "Pass", "button", "waiting"),
      ],
    ],
    accepted: [
      "You accepted.",
      "Chat will open after @orbit-17 also accepts.",
      [
        action("chat", "Preview mutual acceptance"),
        link("match", "Cancel introduction", "button"),
      ],
    ],
    interrupted: [
      "The internet has left the chat.",
      "Connection lost. Reconnect to check whether you’re still looking.",
      [
        action("match", "Reconnect", "waiting"),
        link("match", "Leave search", "button"),
      ],
    ],
    ended: [
      "Chat ended.",
      "You can look for someone else whenever you like.",
      [
        action("match", "Find someone else", "waiting"),
        link("profile", "View profile", "button"),
      ],
    ],
  };
  if (Object.hasOwn(copy, fixture)) {
    const [title, body, actions] = copy[fixture];
    return layout(
      `<div class="flow">${heading(title, body)}<div class="button-row">${actions.join("")}</div></div>`,
      { narrow: true },
    );
  }
  return layout(
    `<div class="flow">${heading("Meet someone", "Choose how you’d like to meet someone. You can leave at any time.")}
    <fieldset class="match-modes"><legend class="visually-hidden">Matching preference</legend>
      <label class="mode"><input type="radio" name="match" value="anywhere" ${fixture !== "interests" ? "checked" : ""} /><span><strong>Anywhere</strong><span>Meet someone from the global pool.</span></span></label>
      <label class="mode"><input type="radio" name="match" value="interest" ${fixture === "interests" ? "checked" : ""} /><span><strong>Shared interests</strong><span>Meet someone who picked an interest you share.</span></span></label>
    </fieldset><div id="match-interest" ${fixture === "interests" ? "" : "hidden"}>
      <label for="match-topic">Interest</label><select id="match-topic"><option>Music</option><option>Making things</option><option>The old web</option></select>
    </div>
    <div class="button-row">${action("match", "Start looking", "waiting")}${link("early", "Back to home", "quiet-button")}</div>
  </div>`,
    { narrow: true },
  );
}

function search() {
  return layout(
    `${heading("Find someone", "Know their username? Start there.")}
    <form id="search-form" role="search" class="search-form"><label class="visually-hidden" for="query">Search Decognito</label>
      <div class="field-row">${icon("search")}<input id="query" type="search" spellcheck="false" autocomplete="off" placeholder="Username or discussion" value="${fixture === "empty" ? "no-such-user" : "@orbit"}" /><button class="button primary">Search</button></div>
    </form>
    <div class="filters" role="group" aria-label="Result type">${["People", "Discussions", "Interests", "Channels"].map((text) => button(text, `data-search-type="${text}" aria-pressed="${text === "People"}"`, "filter")).join("")}</div>
    <div id="search-results" class="search-results" aria-live="polite"></div>`,
    { narrow: true },
  );
}

const contacts = [
  ["o", "orbit-17", "Told you.", "12:15"],
  ["s", "secondhand-signal", "That’s exactly the lamp I meant.", "Yesterday"],
  ["n", "northofnothing", "I found the name of that record.", "Mon"],
];
function conversations(side = false) {
  return `<div class="conversation-list">${contacts
    .map(
      ([initial, user, snippet, time], index) =>
        `<a class="chat-link" href="${href("chat", index === 0 ? "" : user)}" ${side && index === 0 && !fixture ? 'aria-current="page"' : ""}>
      ${avatar(initial)}<span><strong class="handle">@${user}</strong><span class="snippet">${snippet}</span></span><time>${time}</time>
    </a>`,
    )
    .join("")}</div>`;
}
function chats() {
  return layout(
    `${heading("Chats")}
    ${
      fixture === "empty"
        ? `<div class="empty"><h2>Not even a hello?</h2><p>Find someone you know or meet someone new.</p><div class="button-row">${action("search", "Find someone")}${link("match", "Meet someone", "button")}</div></div>`
        : `<div class="section-head chat-list-head"><p class="meta">Private conversations</p>${link("requests", "Requests", "quiet-button")}</div>${conversations()}`
    }`,
    { narrow: true },
  );
}
function group(who, messages, time = "", status = "") {
  return `<div class="message-group ${who}">
    <span class="visually-hidden">${who === "outgoing" ? "You" : "Them"}</span>
    ${messages.map((message) => `<p class="bubble" dir="auto">${message}</p>`).join("")}
    ${time ? `<div class="message-meta"><time>${time}</time>${status ? ` · ${status}` : ""}</div>` : ""}
  </div>`;
}
function chat(options = {}) {
  const contact =
    options.contact ??
    (contacts.find((entry) => entry[1] === fixture) || contacts[0]);
  const earlier =
    group(
      "incoming",
      [
        "Found the recipe. Look for the one with the flour smudge.",
        "My copy says 30 minutes, but the last ten are just waiting.",
      ],
      "11:56",
    ) +
    group(
      "outgoing",
      ["That explains the note in the margin. It just says be patient."],
      "12:02",
      "Delivered",
    ) +
    group("incoming", ["Someone knew you’d need to hear that."], "12:05");
  const history =
    fixture === "long"
      ? [
          group(
            "incoming",
            [
              "I finally wrote the long version. Pretty sure I typed this whole thing on a train somewhere between two stops, which felt like a better place to write it than my desk.",
              "Também achei um lugar tranquilo. كان هذا لطيفًا. 明日は早起きします。",
            ],
            "11:46",
          ),
          group(
            "outgoing",
            [
              "Let’s keep the long version. Also trying an intentionally unbroken word: pneumonoultramicroscopicsilicovolcanoconiosis_pneumonoultramicroscopicsilicovolcanoconiosis.",
            ],
            "11:53",
            "Delivered",
          ),
          group("incoming", ["🌒"], "12:00"),
        ].join("")
      : earlier +
        group(
          "incoming",
          ["Did you try making it?", "The bread from that old cookbook."],
          "12:14",
        ) +
        group(
          "outgoing",
          ["Yeah. It actually worked 😄"],
          "12:15",
          "Delivered",
        ) +
        group("incoming", ["Told you."]);
  return `<div class="chat-shell">
    <aside class="chat-side" aria-label="Conversations"><div class="chat-side-title">${options.sidebarHeading ?? link("chats", "Chats")}</div>${options.aside ?? conversations(true)}</aside>
    <main class="conversation" id="main">
      <header class="conversation-header">
        ${link("chats", icon("back"), "icon-control back-chat").replace("href=", 'aria-label="Back to chats" title="Back to chats" href=')}
        <h1>${options.title ?? profileLink(contact[1])}</h1>
        <details class="disclosure"><summary class="icon-control" aria-label="Conversation options" title="Conversation options">${icon("more")}</summary>
          <div class="menu-panel">${options.actions ?? link("profile", "View profile")}${link("restore", "Restore history")}${link("match", "End chat", "", "ended")}${link("block", "Block")}${link("report", "Report")}</div>
        </details>
      </header>
      ${options.banner ?? ""}
      ${fixture === "offline" ? '<p class="connection" role="status">The internet has left the chat. You can still edit your draft.</p>' : ""}
      <div class="history" id="history" role="log" aria-label="Conversation" tabindex="0">
        <p class="day">Today</p>
        ${options.history ?? (contact[1] === contacts[0][1] ? history : group("incoming", [contact[2]], contact[3]))}
        ${fixture === "failed" ? group("outgoing", ["I’ll write it down."], "12:16", 'Couldn’t send · <button type="button" class="inline-button" data-retry>Retry</button>') : ""}
      </div>
      <button type="button" class="jump button" id="jump" hidden>Jump to latest</button>
      ${options.history ? `<div id="message-context" class="u-composing-context" hidden><span></span> ${button("Cancel", 'aria-label="Cancel message change"', "quiet-button")}</div>` : ""}
      <form class="composer" id="composer">
        <div class="composer-box">
          <details class="disclosure emoji-menu"><summary class="icon-control" title="Add emoji" aria-label="Add emoji">${icon("smile")}</summary>
            <div class="menu-panel emoji-panel" aria-label="Sample emojis">${["🙂", "😂", "❤️", "👍", "🌒", "🍞", "🫶🏽", "👋"].map((emoji, i) => button(emoji, `data-emoji="${emoji}" aria-label="${["Slight smile", "Tears of joy", "Heart", "Thumbs up", "Crescent moon", "Bread", "Heart hands", "Wave"][i]}"`, "icon-control")).join("")}</div>
          </details>
          <label for="message" class="visually-hidden">Message</label>
          <textarea id="message" placeholder="Message" rows="1" maxlength="4000">${fixture === "offline" ? "I’ll write down the recipe." : safe(options.draft ?? "")}</textarea>
        </div>
        <button class="send icon-control" aria-label="Send message" title="Send message" disabled>${icon("send")}</button>
      </form>
      ${options.history ? localStatus() + reviewDialog() : ""}
    </main>
  </div>`;
}

function profile() {
  const profiles = {
    "orbit-17": [
      "o",
      "I make bread, repair old radios and take the long way home.",
      "Music · Making things",
    ],
    nightglass: [
      "n",
      "Collecting good corners of the internet.",
      "The old web",
    ],
    "secondhand-signal": [
      "s",
      "Making things last a little longer.",
      "Making things",
    ],
    northofnothing: [
      "n",
      "I take walks with a notebook and listen to records when I get home.",
      "Music",
    ],
    "paper-moon": [
      "p",
      "A small notebook and a lot of bookmarks.",
      "The old web",
    ],
  };
  const name = Object.hasOwn(profiles, fixture) ? fixture : "orbit-17";
  const [initial, bio, interests] = profiles[name];
  const isSelf = name === "paper-moon";
  return layout(
    `<div class="profile page-heading">
      ${avatar(initial)}<div><h1 class="handle">@${name}</h1>${meta("Joined December 2026")}</div>
    </div>
    <p class="profile-bio">${bio}</p>
    <p class="meta">${interests}</p>
    <p class="meta">3 friends · 8 public discussions</p>
    <div class="button-row">${isSelf ? "" : button("Add friend", 'data-toggle="Friend added" aria-pressed="false"', "button primary")}${isSelf ? link("settings", "Settings", "button") : action("request", "Request a chat", name)}
      ${button("Copy profile link", "data-share")}
      <details class="disclosure"><summary class="icon-control" aria-label="Profile options" title="Profile options">${icon("more")}</summary><div class="menu-panel">${link("block", "Block")}${link("report", "Report")}</div></details>
    </div>${localStatus()}
    <section class="profile-posts" aria-labelledby="activity"><h2 id="activity">Public discussions</h2>${discussion({ ...posts[1], user: name })}</section>`,
    { narrow: true },
  );
}

function thread() {
  if (fixture === "poll") {
    return layout(
      `${link("home", icon("back", 16) + " Discussions", "quiet-button")}
      <article class="post"><div class="post-meta">${profileLink("nightglass")}<span>·</span><span>Yesterday</span><span>·</span><span>Music, The old web</span></div>
        <h1>What do you keep from the albums you love?</h1>
        <p>I used to save the booklet before I’d even played the record. Now I keep a simple text file with notes on what to listen for. I’m curious what other people hold on to.</p>
        <fieldset class="poll"><legend>Pick one</legend>${[
          ["The liner notes", "57%"],
          ["A favorite track", "29%"],
          ["A memory of where I heard it", "14%"],
        ]
          .map(
            ([label, result]) =>
              `<label class="poll-option"><input name="album" type="radio" /><span>${label}</span><output>${result}</output></label>`,
          )
          .join("")}</fieldset>
        <p class="meta">21 votes · Closes tomorrow</p>
      </article>`,
      { narrow: true },
    );
  }
  return layout(
    `${link("home", icon("back", 16) + " Discussions", "quiet-button")}${discussion(posts[0], true)}${localStatus()}
    <section class="replies" aria-labelledby="replies"><div class="section-head"><h2 id="replies">Replies</h2>${link("compose", "Write a reply", "quiet-button", "reply")}</div>
      <article class="reply"><div class="post-meta">${profileLink("orbit-17")}<span>·</span><span>1 hour ago</span></div>
        <p>There’s a site that archives the little instruction booklets that came with old radios. The owner adds a scan every time they find a better copy. Some pages still have handwritten notes from the people who owned the radio.</p>
        <div class="post-actions">${link("compose", "Reply", "", "reply")}</div>
        <article class="reply nested"><div class="post-meta">${profileLink("nightglass")}<span>·</span><span>42 minutes ago</span></div><p>That’s exactly the sort of place I mean. A hand-drawn wiring diagram in the margin would make my day.</p></article>
      </article>
      <article class="reply"><div class="post-meta">${profileLink("northofnothing")}<span>·</span><span>31 minutes ago</span></div>
        <p lang="es">Una amiga mantiene una lista de bibliotecas pequeñas. Cada visita tiene una nota y una foto de la puerta.</p></article>
    </section>`,
    { narrow: true },
  );
}

function settings() {
  return layout(
    `${heading("Settings")}
    <section class="settings-row"><div><h2>Appearance</h2><p>Choose how Decognito looks on this browser.</p></div>
      <div class="settings-control"><label for="theme">Theme</label><select id="theme">
        ${["dark", "light", "system"].map((theme) => `<option value="${theme}" ${currentTheme === theme ? "selected" : ""}>${theme[0].toUpperCase() + theme.slice(1)}</option>`).join("")}
      </select></div>
    </section>
    <section class="settings-row"><div><h2>Discussions</h2><p>Turn off the feed to use Decognito for conversations and finding people.</p></div><div class="settings-control"><label class="checkbox"><input type="checkbox" id="feed-setting" checked /> Show discussion feed</label>${link("early", "Preview home with feed off", "quiet-button", "feed-off")}</div></section>
    <section class="settings-row"><div><h2>Identity</h2><p>Your username is permanent.</p></div><div class="settings-control">${link("profile", "View your profile")}${link("privacy", "Privacy and public information")}</div></section>
    <section class="settings-row"><div><h2>Message history</h2><p>History is kept on participating devices when messaging is available.</p></div><div class="settings-control">${link("restore", "Mutual Restore preview")}</div></section>
    <section class="settings-row"><div><h2>Support</h2><p>Decognito is free and open source.</p></div><div class="settings-control">${link("support", "Support us")}</div></section>`,
    { narrow: true },
  );
}

function support() {
  return layout(
    `<div class="flow support">${heading("Help us keep the lights on.", "Decognito is free and open source. Voluntary contributions help cover hosting and running costs.")}
  <p>We’ll add a contribution link when one is available.</p>
  <a class="quiet-button" href="https://github.com/omnmlr/decognito">View the source code ${icon("arrow", 16)}</a></div>`,
    { narrow: true, publicPage: true, footerOn: true },
  );
}

function typeSpecimen() {
  const styles = [
    "Proportional",
    "Centered display",
    "Editorial display",
    "Compact display",
    "Full mono",
    "Slanted and cursive",
  ];
  return layout(
    `${heading("Recursive specimens", "Same face and palette. Change the axes and compare the rhythm.")}
    <div class="specimens">${styles
      .map(
        (name, i) => `<section class="specimen specimen-${i}">
      <h2>${name}</h2><div class="specimen-title">Who are you?<span>Actually, don’t tell us.</span></div>
      <p>The long way home makes for a better story. @orbit-17 · Il1 O0 B8 rn m · 12:15 · ¿Qué tal? 🌒</p>
    </section>`,
      )
      .join("")}</div>`,
    { publicPage: true },
  );
}

function info() {
  const data = {
    privacy: [
      "Privacy",
      "You can use a pseudonym. Your public posts and profile can be seen and copied by anyone. The service handles account and connection data to operate Decognito.",
      "Choosing a separate username and leaving out identifying details helps keep this identity separate.",
    ],
    terms: [
      "Terms",
      "Decognito is for people aged 18 and older. You are responsible for what you publish under your identity.",
      "Keep access to your password. Accounts have no recovery service.",
    ],
    community: [
      "Community principles",
      "Give others room to leave. Don’t expose someone’s personal information, threaten them or use Decognito to harass them.",
      "You can block an identity or report harmful activity for review.",
    ],
    signin: [
      "Sign in",
      "The design preview uses example identities.",
      "You can visit the home example to see what returning looks like.",
    ],
    restore: [
      "Restore message history",
      "Signing in doesn’t bring back chats. A participant with a retained copy could choose what to share with a verified device.",
      "Both people review the device and request. History may be unavailable if neither participant has a copy.",
    ],
    requests: [
      "Message requests",
      "You can reply after accepting a request. You can decline it, block the sender or report abuse.",
      "There are no requests in this example.",
    ],
    request: [
      "Request a chat",
      `Ask @${contacts.some((entry) => entry[1] === fixture) || fixture === "nightglass" ? fixture : "orbit-17"} if they’d like to talk. Adding a friend doesn’t automatically open a chat.`,
      "This example uses mutual consent.",
    ],
    report: [
      "Report",
      "Choose what you want reviewed. The report is private and does not automatically remove content.",
      "A private-chat report must explain which messages you’re choosing to share for review.",
    ],
    block: [
      "Block this identity?",
      "Blocking ends contact and removes any friend connection. They may still be able to see public content while signed out.",
      "The block can be lifted in Settings.",
    ],
    compose: [
      fixture === "reply" ? "Write a reply" : "Start a discussion",
      "Public posts and replies show your username and can be copied by anyone.",
      "This design preview cannot publish a post.",
    ],
  };
  const [title, body, detail] = data[page];
  const destination =
    page === "signin"
      ? "early"
      : page === "compose"
        ? "home"
        : page === "restore"
          ? "chat"
          : page === "requests"
            ? "chats"
            : ["block", "report", "request"].includes(page)
              ? "profile"
              : "landing";
  return layout(
    `<div class="flow">${heading(title, body)}<p>${detail}</p>${action(destination, page === "signin" ? "Preview home" : "Continue browsing")}</div>`,
    {
      narrow: true,
      publicPage: ["signin", "terms", "privacy", "community"].includes(page),
      footerOn: ["terms", "privacy", "community"].includes(page),
    },
  );
}

function review() {
  const states = [
    ["match", "waiting", "Looking for a match"],
    ["match", "noMatch", "No match"],
    ["match", "intro", "Introduction"],
    ["match", "accepted", "Accepted, awaiting consent"],
    ["match", "interrupted", "Match interrupted"],
    ["match", "ended", "Chat ended"],
    ["chat", "long", "Long and multilingual chat"],
    ["chat", "offline", "Composer offline"],
    ["chat", "failed", "Failed send"],
    ["chats", "empty", "Empty conversations"],
    ["early", "feed-off", "Feed off"],
    ["search", "empty", "No search results"],
    ["restore", "", "Mutual Restore"],
    ["requests", "", "Message requests"],
    ["thread", "poll", "Public poll"],
  ];
  return `<main id="main" class="review">
    <h1>Decognito design review</h1>
    <p><a href="unified.html">Open the second design iteration</a></p><p>Three directions use the same example people and conversations. The preview uses local files and example interactions.</p>
    <div class="review-directions">${Object.entries(directions)
      .map(
        ([key, name]) =>
          `<section><h2>${name}</h2><ul>${Object.entries(pages)
            .map(
              ([screen, label]) =>
                `<li><a href="?d=${key}&amp;screen=${screen}">${label}</a></li>`,
            )
            .join("")}</ul></section>`,
      )
      .join("")}</div>
    <section><h2>Interaction states</h2><ul class="review-states">${states.map(([screen, state, label]) => `<li>${link(screen, label, "", state)}</li>`).join("")}</ul></section>
  </main>`;
}

const screens = {
  review,
  landing,
  identity,
  early: () => home(true),
  home: () => home(false),
  match,
  search,
  chats,
  chat,
  profile,
  thread,
  settings,
  support,
  type: typeSpecimen,
  privacy: info,
  terms: info,
  community: info,
  signin: info,
  restore: info,
  requests: info,
  request: info,
  report: info,
  block: info,
  compose: info,
};
document.documentElement.dataset.direction = direction;
document.documentElement.dataset.theme = ["dark", "light", "system"].includes(
  currentTheme,
)
  ? currentTheme
  : "dark";
document.title = `${pages[page] || "Design review"} · Decognito (fixture)`;
if (!unified)
  document.querySelector("#app").innerHTML = (
    Object.hasOwn(screens, page) ? screens[page] : review
  )();

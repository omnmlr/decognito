"use strict";

function announce(text) {
  const feedback = document.querySelector("#feedback");
  if (feedback) feedback.textContent = text;
}

function setPressed(buttons, current) {
  for (const item of buttons)
    item.setAttribute("aria-pressed", String(item === current));
}

function updateSearch(current = "People") {
  const field = document.querySelector("#query");
  const list = document.querySelector("#search-results");
  if (!field || !list) return;
  const query = field.value.trim().toLowerCase().replace(/^@/, "");
  if (!query) {
    list.innerHTML = "<p>Enter a username or a few words to search.</p>";
    return;
  }
  if (current === "People") {
    const results = [
      [
        "o",
        "orbit-17",
        "I make bread, repair old radios and take the long way home.",
      ],
      ["n", "nightglass", "Collecting good corners of the internet."],
      ["s", "secondhand-signal", "Making things last a little longer."],
    ].filter(([, user]) => user.includes(query));
    list.innerHTML = results.length
      ? `<h2 class="visually-hidden">People</h2>${results
          .map(
            ([initial, user, bio]) =>
              `<a class="chat-link" href="${href("profile", user)}">${avatar(initial)}<span><strong class="handle">@${user}</strong><span class="snippet">${bio}</span></span></a>`,
          )
          .join("")}`
      : "<p>No username found. Check the spelling and try again.</p>";
    return;
  }
  if (current === "Discussions") {
    const results = posts.filter((post) =>
      `${post.title} ${post.body}`.toLowerCase().includes(query),
    );
    list.innerHTML = results.length
      ? results.map((post) => discussion(post)).join("")
      : "<p>No discussions found.</p>";
    return;
  }
  const topics = ["Music", "Making things", "The old web"].filter((topic) =>
    topic.toLowerCase().includes(query),
  );
  list.innerHTML = topics.length
    ? topics
        .map((topic) =>
          link(
            current === "Interests" ? "match" : "home",
            topic,
            "chat-link",
            current === "Interests" ? "interests" : "",
          ),
        )
        .join("")
    : `<p>No ${current.toLowerCase()} found.</p>`;
}

function changeStep(next) {
  if (next === 2 && document.querySelector("[data-identity-step='3']").hidden) {
    const name = document.querySelector("#example-name");
    const agreement = document.querySelector("#permanent-name");
    if (!name.value) {
      announce("Choose an example username.");
      name.focus();
      return;
    }
    if (!agreement.checked) {
      announce("Acknowledge that your username is permanent to continue.");
      agreement.focus();
      return;
    }
  }
  if (next === 3 && !document.querySelector("#saved-example").checked) {
    announce("Acknowledge that you’d need to save your password.");
    document.querySelector("#saved-example").focus();
    return;
  }
  for (const panel of document.querySelectorAll("[data-identity-step]")) {
    panel.hidden = Number(panel.dataset.identityStep) !== next;
  }
  const labels = ["Username", "Password", "Interests"];
  document.querySelector("#identity-step").textContent =
    `${next} of 3 · ${labels[next - 1]}`;
  const title = document.querySelector(`[data-identity-step="${next}"] h2`);
  title.tabIndex = -1;
  title.focus();
  announce("");
}

const historyLog = document.querySelector("#history");
const composer = document.querySelector("#composer");
const composerField = document.querySelector("#message");
const send = composer?.querySelector(".send");
const jump = document.querySelector("#jump");

function updateComposer() {
  if (send)
    send.disabled = !composerField.value.trim() || fixture === "offline";
}

function nearEnd() {
  return (
    historyLog.scrollHeight - historyLog.clientHeight - historyLog.scrollTop <
    28
  );
}

// Position the first view once. Subsequent sends respect the reader's position.
if (historyLog) {
  historyLog.scrollTop = historyLog.scrollHeight;
}

composerField?.addEventListener("input", updateComposer);
historyLog?.addEventListener(
  "scroll",
  () => {
    jump.hidden = nearEnd();
  },
  { passive: true },
);
jump?.addEventListener("click", () => {
  historyLog.scrollTop = historyLog.scrollHeight;
  historyLog.focus({ preventScroll: true });
});
composer?.addEventListener("submit", (event) => {
  event.preventDefault();
  if (unified && document.querySelector("#message-context")) return;
  if (send.disabled) return;
  const pinned = nearEnd();
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date());
  historyLog.insertAdjacentHTML(
    "beforeend",
    group("outgoing", [safe(composerField.value.trim())], time, "Preview only"),
  );
  composerField.value = "";
  updateComposer();
  composerField.focus({ preventScroll: true });
  if (pinned) historyLog.scrollTop = historyLog.scrollHeight;
  else jump.hidden = false;
});
composerField?.addEventListener("keydown", (event) => {
  if (
    event.key === "Enter" &&
    (event.metaKey || event.ctrlKey) &&
    !event.isComposing
  ) {
    event.preventDefault();
    composer.requestSubmit();
  }
});
updateComposer();

const searchForm = document.querySelector("#search-form");
searchForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const active = document.querySelector(
    '[data-search-type][aria-pressed="true"]',
  );
  updateSearch(active.dataset.searchType);
});
updateSearch();

document.addEventListener("change", (event) => {
  const target = event.target;
  if (target.name === "match")
    document.querySelector("#match-interest").hidden =
      target.value !== "interest";
  if (target.id === "theme") {
    const url = new URL(location.href);
    url.searchParams.set("theme", target.value);
    location.replace(url);
  }
  if (target.id === "feed-setting") {
    const preview = target.closest(".settings-control").querySelector("a");
    preview.href = href("early", target.checked ? "" : "feed-off");
    preview.textContent = target.checked
      ? "Preview home"
      : "Preview home with feed off";
  }
});

document.addEventListener("click", async (event) => {
  const clicked = event.target.closest("button");
  for (const disclosure of document.querySelectorAll(".disclosure[open]")) {
    if (!disclosure.contains(event.target)) disclosure.open = false;
  }
  if (!clicked) return;
  if (clicked.dataset.step) changeStep(Number(clicked.dataset.step));
  if (clicked.hasAttribute("data-show")) {
    const field = document.querySelector("#example-password");
    const show = field.type === "password";
    field.type = show ? "text" : "password";
    clicked.setAttribute("aria-pressed", String(show));
    clicked.textContent = show ? "Hide" : "Show";
  }
  if (clicked.dataset.searchType) {
    setPressed(document.querySelectorAll("[data-search-type]"), clicked);
    updateSearch(clicked.dataset.searchType);
  }
  if (clicked.dataset.filter) {
    setPressed(document.querySelectorAll("[data-filter]"), clicked);
    const results = document.querySelector("#post-results");
    results.innerHTML =
      clicked.dataset.filter === "Friends"
        ? '<div class="empty"><h3>No discussions from your friends yet.</h3></div>'
        : posts.map((post) => discussion(post)).join("");
  }
  if (clicked.dataset.toggle) {
    const active = clicked.getAttribute("aria-pressed") === "true";
    clicked.dataset.original ||= clicked.textContent;
    clicked.setAttribute("aria-pressed", String(!active));
    clicked.textContent = active
      ? clicked.dataset.original
      : clicked.dataset.toggle;
  }
  if (clicked.dataset.vote) {
    const active = clicked.getAttribute("aria-pressed") === "true";
    clicked.setAttribute("aria-pressed", String(!active));
    clicked.textContent = `Upvote · ${Number(clicked.dataset.vote) + (active ? 0 : 1)}`;
  }
  if (clicked.dataset.note) announce(clicked.dataset.note);
  if (clicked.hasAttribute("data-share")) {
    try {
      await navigator.clipboard.writeText(location.href);
      announce("Preview link copied.");
    } catch {
      announce("Copy the preview link from the address bar.");
    }
  }
  if (clicked.dataset.emoji) {
    composerField.setRangeText(
      clicked.dataset.emoji,
      composerField.selectionStart,
      composerField.selectionEnd,
      "end",
    );
    clicked.closest("details").open = false;
    composerField.focus();
    updateComposer();
  }
  if (clicked.hasAttribute("data-retry")) {
    clicked.closest(".message-meta").textContent =
      "12:16 · Retry shown in preview";
    composerField.focus();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const disclosure = document.activeElement.closest(".disclosure[open]");
  if (disclosure) {
    disclosure.open = false;
    disclosure.querySelector("summary").focus();
  }
});

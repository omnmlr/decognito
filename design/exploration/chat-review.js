"use strict";

const chatExamples = [
  { text: "Hey, did you try it?", time: "" },
  { text: "The one from the old cookbook.", time: "12:14" },
  {
    text: "Yeah, it actually worked 😄",
    time: "12:15",
    outgoing: true,
    status: "Delivered",
  },
  { text: "Told you.", time: "" },
  { text: "🍞", time: "12:17", outgoing: true, status: "Sent" },
];
function chatMessages(item) {
  const seeds =
    item.id === "orbit-17"
      ? chatExamples
      : [{ text: item.text, time: item.time }];
  const initial = seeds.map((message, index) => ({
    ...message,
    id: "message-" + item.id + "-" + (index + 1),
  }));
  const changes = uRead("message-changes-" + item.id, {});
  return [
    ...initial
      .filter((message) => !changes[message.id]?.deleted)
      .map((message) => ({ ...message, ...changes[message.id] })),
    ...uRead("message-list-" + item.id, []),
  ];
}
function privateMessage(message) {
  const classes = message.outgoing ? "outgoing" : "incoming";
  return `<article class="message-group u-message ${classes}" data-message-id="${message.id}">
    <span class="visually-hidden">${message.outgoing ? "You" : "Them"}</span>
    <p class="bubble" dir="auto">${message.reply ? `<small class="u-message-context">${safe(message.reply)}</small>` : ""}<span data-message-text>${safe(message.text)}</span></p>
    ${message.time ? `<div class="message-meta"><time>${safe(message.time)}</time>${message.status ? ` · ${safe(message.status)}` : ""}${message.edited ? " · Edited" : ""}</div>` : ""}
    <div class="u-message-controls">${reactionRow(message.id)}
      <details class="disclosure message-action"><summary class="icon-control" aria-label="Message options" title="Message options">${icon("more", 17)}</summary><div class="menu-panel">
        ${button("Reply", 'data-message-action="reply"')}${button("Copy text", 'data-message-action="copy"')}
        ${message.outgoing ? `${button("Edit message", 'data-message-action="edit"')}${button("Delete message", 'data-message-action="delete"')}` : ""}
        ${button("Report message", 'data-u-report="message"')}
      </div></details>
    </div>
  </article>`;
}

function setupChatReview() {
  if (
    page !== "chat" ||
    fixture === "anonymous" ||
    !document.querySelector(".u-message")
  )
    return;
  const item = currentContact();
  let mode = "";
  let targetId = "";
  let previousDraft = "";
  const context = document.querySelector("#message-context");
  const contextLabel = context.querySelector("span");
  const keepingDraft = () =>
    mode === "edit" ? previousDraft : composerField.value;

  function refresh(pinned = false) {
    const scrollTop = historyLog.scrollTop;
    historyLog.innerHTML =
      '<p class="day">Today</p>' +
      chatMessages(item).map(privateMessage).join("");
    historyLog.scrollTop = pinned ? historyLog.scrollHeight : scrollTop;
    jump.hidden = nearEnd();
  }
  function clearContext(restoreDraft = false) {
    if (restoreDraft && mode === "edit") composerField.value = previousDraft;
    mode = "";
    targetId = "";
    context.hidden = true;
    updateComposer();
  }
  function updateMessage(id, change) {
    const stored = uRead("message-list-" + item.id, []);
    if (stored.some((entry) => entry.id === id)) {
      uWrite(
        "message-list-" + item.id,
        change.deleted
          ? stored.filter((entry) => entry.id !== id)
          : stored.map((entry) =>
              entry.id === id ? { ...entry, ...change } : entry,
            ),
      );
    } else {
      const previous = uRead("message-changes-" + item.id, {});
      uWrite("message-changes-" + item.id, {
        ...previous,
        [id]: { ...previous[id], ...change },
      });
    }
  }
  context.querySelector("button").addEventListener("click", () => {
    clearContext(true);
    composerField.focus();
  });
  composerField.addEventListener("input", () =>
    uWrite("draft-" + item.id, keepingDraft()),
  );
  composer.addEventListener("submit", (event) => {
    event.preventDefault();
    if (send.disabled) return;
    const pinned = nearEnd();
    const text = composerField.value.trim();
    if (mode === "edit") {
      updateMessage(targetId, { text, edited: true });
      composerField.value = previousDraft;
    } else {
      const replyTo = chatMessages(item).find(
        (message) => message.id === targetId,
      );
      const messages = uRead("message-list-" + item.id, []);
      messages.push({
        id: "message-" + crypto.randomUUID(),
        text,
        reply: replyTo?.text.slice(0, 110) ?? "",
        outgoing: true,
        status: "Preview only",
        time: new Intl.DateTimeFormat(undefined, {
          hour: "numeric",
          minute: "2-digit",
        }).format(new Date()),
      });
      uWrite("message-list-" + item.id, messages);
      composerField.value = "";
    }
    clearContext();
    uWrite("draft-" + item.id, composerField.value);
    refresh(pinned);
    composerField.focus({ preventScroll: true });
  });
  historyLog.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-message-action]");
    if (!button) return;
    const message = chatMessages(item).find(
      (candidate) =>
        candidate.id === button.closest("[data-message-id]").dataset.messageId,
    );
    if (!message) return;
    const action = button.dataset.messageAction;
    button.closest("details").open = false;
    if (action === "copy") {
      try {
        await navigator.clipboard.writeText(message.text);
        announce("Message copied.");
      } catch {
        announce("Copy unavailable. Select the message text to copy it.");
      }
      return;
    }
    if (action === "delete" && message.outgoing) {
      if (window.confirm("Delete this message from the preview?")) {
        updateMessage(message.id, { deleted: true });
        refresh();
        historyLog.focus({ preventScroll: true });
      }
      return;
    }
    if (action !== "reply" && !(action === "edit" && message.outgoing)) return;
    clearContext(true);
    mode = action;
    targetId = message.id;
    previousDraft = composerField.value;
    if (mode === "edit") composerField.value = message.text;
    contextLabel.textContent =
      mode === "edit"
        ? "Editing message"
        : "Replying to: " + message.text.slice(0, 100);
    context.hidden = false;
    updateComposer();
    composerField.focus({ preventScroll: true });
  });
}

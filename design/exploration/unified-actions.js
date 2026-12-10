"use strict";

document.querySelector("#chat-search")?.addEventListener("input", (event) => {
  const query = event.target.value.trim().toLowerCase();
  let matches = 0;
  const rows = new Map(inboxRows().map((item) => [item.id, item]));
  for (const row of document.querySelectorAll("#u-chat-list .u-chat-row")) {
    const item = rows.get(row.dataset.localChat);
    row.hidden =
      !`${row.dataset.localChat} ${item?.nickname ?? ""} ${item?.text ?? row.textContent}`
        .toLowerCase()
        .includes(query.replace(/^@/, ""));
    if (!row.hidden) matches++;
  }
  document.querySelector("#chat-empty").hidden = matches !== 0;
});
document
  .querySelector("#chat-settings")
  ?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const item = currentContact();
    uWrite("chat-" + item.id, {
      ...uRead("chat-" + item.id, {}),
      nickname: data.get("nickname").trim(),
      note: data.get("note").trim(),
      pinned: data.has("pinned"),
      muted: data.has("muted"),
      archived: data.has("archived"),
    });
    announce("Saved on this device for the preview.");
  });
if (
  page === "chat" &&
  fixture !== "anonymous" &&
  !document.querySelector("#message-context")
) {
  const item = currentContact();
  composerField?.addEventListener("input", () =>
    uWrite("draft-" + item.id, composerField.value),
  );
  composer?.addEventListener("submit", () =>
    uWrite("draft-" + item.id, composerField.value),
  );
}
document.querySelector("#u-poll")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const option = new FormData(event.currentTarget).get("choice");
  if (option === null) return;
  uWrite("ballot-" + event.currentTarget.dataset.topic, option);
  location.reload();
});
document.querySelector("#u-write-post")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const text = data.get("body").trim();
  const title = (data.get("title") ?? "").trim();
  if (!text || (!form.dataset.reply && !title)) {
    announce("Add text before previewing.");
    return;
  }
  const choices =
    form.dataset.poll === "true"
      ? data.getAll("choice").map((choice) => choice.trim())
      : null;
  if (
    choices?.some((choice) => !choice) ||
    (choices &&
      new Set(choices.map((choice) => choice.toLowerCase())).size !==
        choices.length)
  ) {
    announce("Use a different label for each poll option.");
    return;
  }
  const id = "entry-" + crypto.randomUUID();
  uWrite("contributions", [
    {
      id,
      title,
      text,
      choices,
      area: data.get("area"),
      user: data.get("identity") === "nobody" ? "nobody" : "paper-moon",
      context: (data.get("context") ?? "").trim(),
      replyTo: form.dataset.reply,
      parent: form.dataset.parent,
    },
    ...previewContributions(),
  ]);
  location.assign(
    form.dataset.reply
      ? href("thread", form.dataset.reply) + "#reply-" + id
      : href("mine"),
  );
});
for (const editor of document.querySelectorAll("[data-u-edit]")) {
  editor.addEventListener("submit", (event) => {
    event.preventDefault();
    const body = new FormData(editor).get("body").trim();
    if (!body) return;
    uWrite(
      "contributions",
      previewContributions().map((entry) =>
        entry.id === editor.dataset.uEdit ? { ...entry, text: body } : entry,
      ),
    );
    location.reload();
  });
}
document.querySelector("#u-show-score")?.addEventListener("change", (event) => {
  uWrite("show-score", event.target.checked);
  announce(
    event.target.checked
      ? "Contribution score visible on your public profile."
      : "Contribution score hidden from your public profile.",
  );
});
document
  .querySelector("#u-show-previews")
  ?.addEventListener("change", (event) => {
    uWrite("show-previews", event.target.checked);
    announce(
      event.target.checked
        ? "Message previews are on for this device."
        : "Message previews are off for this device.",
    );
  });
document.addEventListener("click", (event) => {
  const target = event.target.closest("button, [data-local-chat]");
  if (!target) return;
  const data = target.dataset;
  if (data.localChat) {
    const item = inboxRows().find((contact) => contact.id === data.localChat);
    if (item?.unread)
      uWrite("chat-" + item.id, { ...uRead("chat-" + item.id, {}), unread: 0 });
  }
  if (data.uVote) {
    const score = target.closest(".u-voting").querySelector("[data-score]");
    const selected = Number(data.uVote);
    const next = target.getAttribute("aria-pressed") === "true" ? 0 : selected;
    uWrite("vote-" + score.dataset.post, next);
    score.textContent = Number(score.dataset.score) + next;
    target
      .closest(".u-voting")
      .querySelectorAll("[data-u-vote]")
      .forEach((button) =>
        button.setAttribute(
          "aria-pressed",
          String(Number(button.dataset.uVote) === next),
        ),
      );
    announce("Score " + score.textContent + ".");
  }
  if (data.uSave) {
    const next = target.getAttribute("aria-pressed") !== "true";
    uWrite("saved-" + data.uSave, next);
    target.setAttribute(
      "aria-label",
      next ? "Remove bookmark" : "Save discussion",
    );
    target.title = next ? "Remove bookmark" : "Save discussion";
    target.setAttribute("aria-pressed", String(next));
    announce(
      next ? "Saved to your discussions." : "Removed from saved discussions.",
    );
  }
  if (target.hasAttribute("data-u-option")) {
    const options = document.querySelector("#poll-choices");
    const next = options.querySelectorAll("input").length + 1;
    if (next <= 6) {
      options.insertAdjacentHTML(
        "beforeend",
        `<label for="choice-${next}">Option ${next}</label><input id="choice-${next}" name="choice" required>`,
      );
      options.lastElementChild.focus();
      target.disabled = next === 6;
    }
  }
  if (data.uFriend) {
    const friends = uRead("friends", ["nightglass", "orbit-17"]);
    const isFriend = friends.includes(data.uFriend);
    uWrite(
      "friends",
      isFriend
        ? friends.filter((id) => id !== data.uFriend)
        : [...friends, data.uFriend],
    );
    target.textContent = isFriend ? "Add friend" : "Remove friend";
    target.setAttribute("aria-pressed", String(!isFriend));
    announce(isFriend ? "Removed from Friends." : "Added to Friends.");
  }
  if (data.uRequest) {
    const article = target.closest("article");
    uWrite("requests", {
      ...uRead("requests", {}),
      [article.dataset.request]: data.uRequest,
    });
    article.querySelector('[role="status"]').textContent =
      data.uRequest + " in the preview.";
    article
      .querySelectorAll("button")
      .forEach((control) => (control.disabled = true));
  }
  if (data.uHide) {
    uWrite("hidden-" + data.uHide, true);
    location.assign(href("home"));
  }
  if (data.uDelete && window.confirm("Delete this preview contribution?")) {
    const entries = previewContributions();
    const removed = new Set([data.uDelete]);
    let changed;
    do {
      changed = false;
      for (const entry of entries)
        if (
          !removed.has(entry.id) &&
          (removed.has(entry.replyTo) || removed.has(entry.parent))
        ) {
          removed.add(entry.id);
          changed = true;
        }
    } while (changed);
    uWrite(
      "contributions",
      entries.filter((entry) => !removed.has(entry.id)),
    );
    location.reload();
  }
  if (data.reaction) {
    const row = target.closest("[data-reaction-row]");
    const key = "reactions-" + row.dataset.reactionRow;
    const selected = uRead(key, []);
    const active = selected.includes(data.reaction);
    uWrite(
      key,
      active
        ? selected.filter((emoji) => emoji !== data.reaction)
        : [...selected, data.reaction],
    );
    row.insertAdjacentHTML("afterend", reactionRow(row.dataset.reactionRow));
    const replacement = row.nextElementSibling;
    row.remove();
    const chip = [...replacement.querySelectorAll(".u-reaction")].find(
      (item) => item.dataset.reaction === data.reaction,
    );
    (chip ?? replacement.querySelector("summary")).focus({
      preventScroll: true,
    });
    announce(active ? "Reaction removed." : "Reaction added.");
  }
  if (data.uShare) {
    const post = allDiscussions().find((item) => item.id === data.uShare);
    if (post)
      navigator.clipboard
        .writeText(new URL(postRoute(post), location.href).href)
        .then(
          () => announce("Discussion link copied."),
          () =>
            announce(
              "Copy unavailable. Open the discussion to copy its address.",
            ),
        );
  }
  if (data.uReport) {
    const dialog = document.querySelector("#u-report-dialog");
    dialog.querySelector("#u-dialog-title").textContent =
      "Report " + data.uReport;
    dialog.showModal();
  }
  if (target.hasAttribute("data-preview-invite")) {
    const lifetime = document.querySelector("#invite-time").value.toLowerCase();
    announce("Example invitation selected. Link lifetime: " + lifetime + ".");
  }
});

document
  .querySelector("#u-report-dialog")
  ?.addEventListener("close", (event) => {
    if (event.target.returnValue === "report")
      announce("Report preview closed. Nothing was sent.");
  });
setupJoin();
setupChatReview();

const replyAnchor = document.getElementById(location.hash.slice(1));
if (replyAnchor?.id.startsWith("reply-")) {
  for (let node = replyAnchor.parentElement; node; node = node.parentElement) {
    if (node.tagName === "DETAILS") node.open = true;
  }
  requestAnimationFrame(() => replyAnchor.scrollIntoView({ block: "nearest" }));
}

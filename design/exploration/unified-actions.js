"use strict";

document.querySelector("#chat-search")?.addEventListener("input", (event) => {
  const query = event.target.value.trim().toLowerCase();
  let matches = 0;
  const rows = new Map(inboxRows().map((item) => [item.id, item]));
  for (const row of document.querySelectorAll("#u-chat-list .u-chat-row")) {
    const item = rows.get(row.dataset.localChat);
    row.hidden = !`${item.id} ${item.nickname ?? ""} ${item.text}`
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
if (page === "chat" && fixture !== "anonymous") {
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
      ? ["choice1", "choice2"].map((key) => data.get(key).trim())
      : null;
  if (
    choices?.some((choice) => !choice) ||
    (choices && choices[0] === choices[1])
  ) {
    announce("Enter two different poll options.");
    return;
  }
  uWrite("latest-post", {
    title,
    text,
    choices,
    user: data.get("identity") === "nobody" ? "nobody" : "paper-moon",
    context: (data.get("context") ?? "").trim(),
    replyTo: form.dataset.reply,
  });
  location.assign(
    form.dataset.reply ? href("thread", form.dataset.reply) : href("mine"),
  );
});
document.querySelector("#u-edit-post")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const entry = uRead("latest-post", null);
  const text = new FormData(event.currentTarget).get("body").trim();
  if (entry && text) {
    uWrite("latest-post", { ...entry, text });
    location.reload();
  }
});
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
    const score = document.querySelector("#u-score");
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
    target.textContent = next ? "Saved" : "Save";
    target.setAttribute("aria-pressed", String(next));
    announce(
      next ? "Saved to your discussions." : "Removed from saved discussions.",
    );
  }
  if (data.uRequest) {
    const article = target.closest("article");
    article.querySelector('[role="status"]').textContent =
      data.uRequest + " in the preview.";
    article
      .querySelectorAll("button")
      .forEach((control) => (control.disabled = true));
  }
  if (target.hasAttribute("data-u-hide")) {
    const score = document.querySelector("#u-score");
    uWrite("hidden-" + score.dataset.post, true);
    location.assign(href("home"));
  }
  if (
    target.hasAttribute("data-u-delete") &&
    window.confirm("Delete this preview contribution?")
  ) {
    uWrite("latest-post", null);
    location.reload();
  }
  if (target.hasAttribute("data-preview-invite")) {
    const lifetime = document.querySelector("#invite-time").value.toLowerCase();
    announce("Example invitation selected. Link lifetime: " + lifetime + ".");
  }
});

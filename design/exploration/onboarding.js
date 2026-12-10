"use strict";

const joinIcons = {
  eye: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/>',
  shield:
    '<path d="M12 22s7-3 7-10V5l-7-3-7 3v7c0 7 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  eyeoff:
    '<path d="m3 3 18 18M10 6a11 11 0 0 1 2 0c6 0 10 6 10 6a15 15 0 0 1-3 3m-3 2a11 11 0 0 1-4 1c-6 0-10-6-10-6a18 18 0 0 1 4-4"/>',
};
Object.assign(icons, joinIcons);

function joinPasswordField(id, label, help) {
  return `<label for="${id}">${label}</label>
    <div class="u-entry">
      <input id="${id}" name="${id}" type="password" autocomplete="new-password" maxlength="256" spellcheck="false" aria-describedby="${help}" placeholder="${id === "confirm-password" ? "Enter your password again" : "Enter a password or passphrase"}">
      <button type="button" class="icon-control" data-join-toggle="${id}" aria-label="Show ${id === "confirm-password" ? "password confirmation" : "password"}" aria-pressed="false">${icon("eye", 18)}</button>
    </div>`;
}

function privacyIntroduction() {
  const group = (title, items, glyph) =>
    `<section><h2>${title}</h2><ul>${items.map((item) => `<li>${icon(glyph, 15)}<span>${item}</span></li>`).join("")}</ul></section>`;
  return `<section class="u-privacy-intro" data-join-step="0">${icon("eyeoff", 28)}
      <h1 tabindex="-1">A little privacy goes a long way.</h1>
      <p class="u-join-lede">Decognito gives you a place to communicate without requiring your real-world identity. But privacy also depends on what you choose to share.</p>
      <div class="u-privacy-groups">
        ${group("We don’t require:", ["Your real name", "Your email address", "Your phone number", "Your contact list"], "check")}
        ${group("Keep in mind:", ["Public posts can be copied.", "People can retain what you send.", "Connection information may be visible to the service and its infrastructure providers.", "Passwords cannot be recovered."], "info")}
      </div>
      <div class="u-join-callout"><strong>Keep your identities separate.</strong><p>Using your usual username or sharing identifying details can make it easier for people to recognize you.</p></div>
      <nav class="u-policy-links" aria-label="Policies">
        ${link("privacy", "Privacy policy")} ${link("terms", "Terms")} ${link("community", "Community principles")}
      </nav>
      <label class="checkbox"><input id="join-privacy" type="checkbox"><span class="checkbox-text">I’ve read and understood the information above.</span></label>
      <div class="u-signature-row"><button type="button" class="button" data-join-next="1">Continue</button></div>
    </section>`;
}

function joinView() {
  return `<main id="main" class="u-join u-join-intro">
    <header class="u-join-top">
      <span id="join-wordmark">${brand("landing")}</span>
      <button type="button" id="join-back" class="icon-control" aria-label="Previous step" hidden>${icon("back", 18)}</button>
      <span id="join-progress"></span>
    </header>
    <form id="join-form" novalidate>
      ${privacyIntroduction()}
      <section class="u-join-step" data-join-step="1" hidden>
        <h1 tabindex="-1">Who are you?<span>Actually, don’t tell us.</span></h1>
        <p class="u-join-lede">Pick a name that belongs to this part of your life. Preferably one you don’t use anywhere else.</p>
        <label for="join-name">Username</label>
        <div class="u-entry"><span class="u-entry-prefix" aria-hidden="true">@</span><input id="join-name" name="username" type="text" maxlength="24" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="join-name-rules join-name-status" placeholder="Choose a username"><span id="join-name-icon" hidden>${icon("check", 18)}</span></div>
        <p id="join-name-rules" class="u-join-hint">3–24 characters. Letters, numbers and hyphens.</p>
        <p id="join-name-status" class="u-a11y-status" role="status"></p>
        <p class="u-join-callout">${icon("info", 16)}<span>Choose carefully. Your username can’t be changed later.</span></p>
        <button class="button primary u-join-continue" type="button" data-join-next="2">Continue ${icon("arrow", 17)}</button>
        <p class="u-join-signin">Already have an identity? ${link("signin", "Sign in")} · <button type="button" class="inline-button" data-join-next="0">Review privacy</button></p>
      </section>
      <section class="u-join-step" data-join-step="2" hidden>
        <h1 tabindex="-1">Got a pen?</h1>
        <p class="u-join-lede">Your password is your way back into Decognito. If you lose it, we can’t recover your account.</p>
        ${joinPasswordField("new-password", "Create a password", "join-password-rules join-strength-text")}
        <div class="u-strength">
          <meter id="join-strength" min="0" max="4" value="0" aria-label="Local password strength estimate"></meter>
          <div class="u-strength-label"><span id="join-strength-text" role="status">Strength estimate</span><span>20 characters minimum</span></div>
        </div>
        <p id="join-password-rules" class="u-join-hint">A long passphrase works too. Avoid using passwords you use elsewhere.</p>
        <div class="u-safe">${icon("shield", 19)}<div><strong>Keep it somewhere safe.</strong><p>We recommend using a password manager.</p></div></div>
        <label class="checkbox"><input id="join-saved" type="checkbox"><span class="checkbox-text">I’ve saved my password and understand that Decognito cannot recover it for me.</span></label>
        <button type="button" class="button primary u-join-continue" data-join-next="3">Continue ${icon("arrow", 17)}</button>
      </section>
      <section class="u-join-step" data-join-step="3" hidden>
        <h1 tabindex="-1">Once more.</h1>
        <p class="u-join-lede">Let’s make sure you’ve got your password right.</p>
        ${joinPasswordField("confirm-password", "Confirm your password", "join-error")}
        <div class="u-identity-review">
          <p>Your new identity</p><h2 id="join-identity">@</h2>
          <p>This username is yours for as long as your account exists. It can’t be changed or reassigned.</p>
          <label class="checkbox"><input id="join-permanent" type="checkbox"><span class="checkbox-text">I understand my username is permanent.</span></label>
        </div>
        <div class="u-verify-box">
          <label class="checkbox"><input id="join-verify" type="checkbox"><span class="checkbox-text">Verify you are human</span> ${icon("shield", 17)}</label>
          <p id="join-verify-status" role="status">Design preview. No verification service is running.</p>
        </div>
        <div class="u-signature-row"><button id="join-submit" class="signature" type="submit"><span aria-hidden="true">[</span> Go decognito <span aria-hidden="true">]</span></button></div>
      </section>
      <section class="u-join-step" data-join-step="4" hidden>
        <h1 tabindex="-1">You’re in!</h1>
        <p class="u-join-lede">A name of your own. See what’s happening.</p>
        <p class="meta">This is a preview. No account was created.</p>
        ${action("early", "Continue to Home")}
      </section>
      <p id="join-error" class="u-a11y-status" role="alert"></p>
    </form>
  </main>`;
}

function setupJoin() {
  const form = document.querySelector("#join-form");
  if (!form) return;
  const main = form.closest("main");
  const sections = Array.from(form.querySelectorAll("[data-join-step]"));
  const name = form.querySelector("#join-name");
  const password = form.querySelector("#new-password");
  const confirmPassword = form.querySelector("#confirm-password");
  const privacy = form.querySelector("#join-privacy");
  const saved = form.querySelector("#join-saved");
  const permanent = form.querySelector("#join-permanent");
  const verify = form.querySelector("#join-verify");
  const verifyStatus = form.querySelector("#join-verify-status");
  const submit = form.querySelector("#join-submit");
  const error = form.querySelector("#join-error");
  const nameStatus = form.querySelector("#join-name-status");
  const nameIcon = form.querySelector("#join-name-icon");
  const progress = main.querySelector("#join-progress");
  const back = main.querySelector("#join-back");
  let stage = 0;
  let confirmedName = "";
  let busy = false;
  let triedVerification = false;
  let triedSubmission = false;
  let verifiedAt = 0;
  let usernameTimer;

  function renderStage(next, focus = true, record = true) {
    stage = next;
    if (record) window.history.pushState({ joinStep: next }, "");
    main.classList.toggle("u-join-intro", next === 0);
    back.hidden = next < 2 || next === 4;
    main.querySelector("#join-wordmark").hidden = next > 1;
    progress.textContent = next >= 1 && next <= 3 ? `${next} of 3` : "";
    for (const [index, section] of sections.entries())
      section.hidden = index !== next;
    form.querySelector("#join-identity").textContent = "@" + confirmedName;
    error.textContent = "";
    if (focus) {
      sections[next].querySelector("h1").focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }

  function reject(message, target) {
    error.textContent = message;
    target.setAttribute("aria-invalid", "true");
    target.focus();
  }

  function usernameFeedback() {
    clearTimeout(usernameTimer);
    name.removeAttribute("aria-invalid");
    const candidate = name.value.toLowerCase();
    confirmedName = "";
    nameIcon.hidden = true;
    if (!candidate) {
      nameStatus.textContent = "";
      return;
    }
    if (!/^(?=.{3,24}$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/i.test(name.value)) {
      nameStatus.textContent =
        "Use 3–24 ASCII letters, numbers or single hyphens. Start and end with a letter or number.";
      name.setAttribute("aria-invalid", "true");
      return;
    }
    nameStatus.textContent = "Checking the preview names…";
    usernameTimer = setTimeout(() => {
      const reserved = new Set([
        "abuse",
        "admin",
        "admins",
        "administration",
        "administrator",
        "administrators",
        "anonymous",
        "api",
        "cog",
        "decognito",
        "deleted",
        "help",
        "helpdesk",
        "login",
        "mod",
        "moderator",
        "moderators",
        "mods",
        "nobody",
        "official",
        "register",
        "root",
        "security",
        "settings",
        "staff",
        "superadmin",
        "support",
        "sysadmin",
        "system",
        "webmaster",
      ]);
      const segments = candidate.split("-");
      const restricted = [...segments, segments.join("")].some((part) =>
        reserved.has(part.replace(/^[0-9]+|[0-9]+$/g, "")),
      );
      if (
        restricted ||
        candidate.replaceAll("-", "").includes("decognito") ||
        inbox.some((item) => item.id === candidate) ||
        candidate === "paper-moon"
      ) {
        nameStatus.textContent =
          "That username is unavailable in this preview.";
        name.setAttribute("aria-invalid", "true");
        return;
      }
      confirmedName = candidate;
      nameStatus.textContent = "Available in this preview.";
      nameIcon.hidden = false;
    }, 160);
  }

  // An offline editorial estimate for the preview. Common patterns reduce the
  // estimate even when they meet the length requirement. It checks no breach list.
  function estimatePassword(value) {
    const letters = Array.from(value);
    const folded = value.toLowerCase();
    if (!letters.length) return [0, "Strength estimate"];
    if (letters.length < 20) return [1, "Too short"];
    const tokens = folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const variety = new Set(letters.map((letter) => letter.toLowerCase())).size;
    const predictable =
      /^(.)\1{5,}$/u.test(folded) ||
      /(.{2,8})\1{2,}/u.test(folded) ||
      /password|123456|abcdef|qwerty|letmein|iloveyou/u.test(folded) ||
      (confirmedName &&
        folded
          .replace(/[^a-z0-9]/g, "")
          .includes(confirmedName.replaceAll("-", "")));
    if (predictable || variety < 7) return [1, "Easy to guess"];
    if (new Set(tokens).size >= 4 || (letters.length >= 26 && variety >= 14))
      return [4, "Strong estimate"];
    if (variety >= 12) return [3, "Fair estimate"];
    return [2, "Could be stronger"];
  }

  function updateStrength() {
    const [score, text] = estimatePassword(password.value);
    form.querySelector("#join-strength").value = score;
    form.querySelector("#join-strength-text").textContent = text;
  }

  function nextStep(next) {
    if (next === 1 && !privacy.checked)
      return reject(
        "Please acknowledge the privacy information to continue.",
        privacy,
      );
    if (next === 2 && !confirmedName)
      return reject("Choose an available username to continue.", name);
    if (next === 3 && Array.from(password.value).length < 20)
      return reject("Use at least 20 characters.", password);
    if (next === 3 && !saved.checked)
      return reject("Confirm that you’ve saved your password.", saved);
    renderStage(next);
  }

  name.addEventListener("input", usernameFeedback);
  name.addEventListener("blur", () => {
    if (confirmedName) name.value = confirmedName;
  });
  password.addEventListener("input", updateStrength);
  form.addEventListener(
    "input",
    (event) => {
      event.target.removeAttribute("aria-invalid");
      error.textContent = "";
    },
    true,
  );
  back.addEventListener("click", () => window.history.back());
  window.history.replaceState({ joinStep: 0 }, "");
  window.addEventListener("popstate", (event) => {
    if (Number.isInteger(event.state?.joinStep))
      renderStage(
        event.state.joinStep === 3 && !password.value
          ? 0
          : event.state.joinStep,
        true,
        false,
      );
  });
  form.addEventListener("click", (event) => {
    const target = event.target.closest("button");
    if (!target) return;
    if (target.dataset.joinNext) nextStep(Number(target.dataset.joinNext));
    if (target.dataset.joinToggle) {
      const input = form.querySelector("#" + target.dataset.joinToggle);
      const shown = input.type === "password";
      input.type = shown ? "text" : "password";
      target.setAttribute(
        "aria-label",
        `${shown ? "Hide" : "Show"} ${input === confirmPassword ? "password confirmation" : "password"}`,
      );
      target.setAttribute("aria-pressed", String(shown));
      target.innerHTML = icon(shown ? "eyeoff" : "eye", 18);
    }
  });
  verify.addEventListener("change", () => {
    if (!verify.checked) {
      verifiedAt = 0;
      verifyStatus.textContent =
        "Design preview. No verification service is running.";
      return;
    }
    if (fixture === "failure" && !triedVerification) {
      triedVerification = true;
      verify.checked = false;
      verifyStatus.textContent =
        "The example verification couldn’t finish. Select the control to try again.";
      return;
    }
    verifiedAt =
      fixture === "expired" && !triedVerification
        ? Date.now() - 121000
        : Date.now();
    triedVerification = true;
    verifyStatus.textContent =
      "Example check selected. No verification service is running.";
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || stage === 4) return;
    if (stage < 3) return nextStep(stage + 1);
    if (!password.value || password.value !== confirmPassword.value)
      return reject("The passwords don’t match.", confirmPassword);
    if (!permanent.checked)
      return reject(
        "Confirm that you understand your username is permanent.",
        permanent,
      );
    if (!verify.checked || Date.now() - verifiedAt > 120000) {
      verify.checked = false;
      verifyStatus.textContent =
        "The example check is missing or has expired. Select it to retry.";
      return reject("Complete the verification example to continue.", verify);
    }
    busy = true;
    submit.disabled = true;
    submit.textContent = "Submitting the preview…";
    setTimeout(() => {
      busy = false;
      submit.disabled = false;
      submit.innerHTML =
        '<span aria-hidden="true">[</span> Go decognito <span aria-hidden="true">]</span>';
      if (fixture === "interrupted" && !triedSubmission) {
        triedSubmission = true;
        error.textContent =
          "The preview was interrupted. Your entries are still here. Try again.";
        submit.focus();
        return;
      }
      password.value = "";
      confirmPassword.value = "";
      updateStrength();
      renderStage(4);
    }, 300);
  });
}

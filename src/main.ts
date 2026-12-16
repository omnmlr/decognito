import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";

const target = document.getElementById("app")!;

if (location.pathname === "/admin") {
  void import("./Moderation.svelte")
    .then(({ default: Moderation }) => mount(Moderation, { target }))
    .catch(() => {
      target.textContent = "Couldn’t load moderation. Reload to try again.";
    });
} else {
  mount(App, { target });
}

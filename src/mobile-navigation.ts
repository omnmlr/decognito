/** Keep fixed mobile navigation from appearing over a tap as text focus ends. */
export function mobileNavigation(node: HTMLElement) {
  const narrow = matchMedia("(max-width: 799px)");
  let pointer: number | null = null;
  let frame = 0;

  function clear() {
    cancelAnimationFrame(frame);
    pointer = null;
    node.style.removeProperty("visibility");
  }
  function restore() {
    if (pointer === null) return;
    clear();
    const active = document.activeElement;
    if (
      !narrow.matches ||
      !(active instanceof HTMLElement) ||
      !active.closest("main") ||
      active.closest("dialog") ||
      getComputedStyle(node).display === "none"
    )
      return;
    const nav = node.getBoundingClientRect();
    const target = active.getBoundingClientRect();
    if (target.bottom > nav.top && target.top < nav.bottom)
      active.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  function down(event: PointerEvent) {
    if (!event.isPrimary) return;
    clear();
    if (
      narrow.matches &&
      event.target instanceof Element &&
      event.target.closest("main") &&
      !event.target.closest("dialog") &&
      getComputedStyle(node).display === "none"
    ) {
      // Leave the native gesture and compatibility click intact. Only keep the
      // navigation from covering their target between focus change and click.
      pointer = event.pointerId;
      node.style.visibility = "hidden";
    }
  }
  function afterActivation() {
    if (pointer !== null) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(restore);
    }
  }
  function up(event: PointerEvent) {
    // Reveal on the next paint after native activation, including a drag that
    // produces no click. No delayed navigation or intercepted default action.
    if (event.pointerId === pointer) afterActivation();
  }
  function cancel(event: PointerEvent) {
    if (event.pointerId === pointer) clear();
  }
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("click", afterActivation, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("blur", clear);
  narrow.addEventListener("change", clear);
  return {
    destroy() {
      clear();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("click", afterActivation, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("blur", clear);
      narrow.removeEventListener("change", clear);
    },
  };
}

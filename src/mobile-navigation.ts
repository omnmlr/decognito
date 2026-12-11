/** Keep fixed mobile navigation from appearing over a tap as text focus ends. */
export function mobileNavigation(node: HTMLElement) {
  const narrow = matchMedia("(max-width: 799px)");
  let pointer: {
    id: number;
    x: number;
    y: number;
    target: Element;
    href: string;
  } | null = null;
  let frame = 0;
  let observer: MutationObserver | undefined;
  const actions =
    'button, a[href], summary, input[type="checkbox"], input[type="radio"]';
  function enabled(target: Element) {
    return (
      target.isConnected &&
      target.matches(actions) &&
      !target.matches(':disabled, [aria-disabled="true"]') &&
      !target.closest("[inert], dialog") &&
      !!target.closest("main")
    );
  }

  function clear() {
    cancelAnimationFrame(frame);
    observer?.disconnect();
    observer = undefined;
    pointer = null;
    node.style.removeProperty("visibility");
  }
  function restore() {
    if (!pointer) return;
    const gesture = pointer;
    clear();
    const active = document.activeElement;
    if (
      !narrow.matches ||
      location.href !== gesture.href ||
      active !== gesture.target ||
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
    clear();
    if (
      !narrow.matches ||
      !event.isPrimary ||
      !(event.target instanceof Element)
    )
      return;
    const label = event.target.closest("label");
    const target =
      label?.control ??
      event.target.closest(
        'button, a[href], summary, input[type="checkbox"], input[type="radio"]',
      );
    if (
      target &&
      enabled(target) &&
      getComputedStyle(node).display === "none"
    ) {
      // Restrict the hold to native click-action controls. Disabled controls,
      // native picker/text fields and background taps may produce no click.
      pointer = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        target,
        href: location.href,
      };
      node.style.visibility = "hidden";
      observer = new MutationObserver(() => {
        if (!enabled(target)) clear();
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["disabled", "aria-disabled", "inert", "href", "type"],
      });
    }
  }
  // Pointerup is not activation: its compatibility click may arrive after
  // another paint. Only the actual click or a cancellation releases this hold.
  function afterActivation() {
    if (pointer) {
      // After activation, pending aria-disabled state is expected. It must not
      // cancel visibility repair for the same focused control. Removal, route
      // changes and focus moves are checked by restore instead.
      observer?.disconnect();
      observer = undefined;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(restore);
    }
  }
  function move(event: PointerEvent) {
    if (
      event.pointerId === pointer?.id &&
      Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 12
    )
      clear();
  }
  function cancel(event: PointerEvent) {
    if (event.pointerId === pointer?.id) clear();
  }
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("click", afterActivation, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("wheel", clear, { capture: true, passive: true });
  window.addEventListener("keydown", clear, true);
  window.addEventListener("contextmenu", clear, true);
  window.addEventListener("dragstart", clear, true);
  window.addEventListener("blur", clear);
  narrow.addEventListener("change", clear);
  return {
    destroy() {
      clear();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("click", afterActivation, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("wheel", clear, true);
      window.removeEventListener("keydown", clear, true);
      window.removeEventListener("contextmenu", clear, true);
      window.removeEventListener("dragstart", clear, true);
      window.removeEventListener("blur", clear);
      narrow.removeEventListener("change", clear);
    },
  };
}

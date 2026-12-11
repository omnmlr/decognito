# Mobile navigation and focus clearance

The fixed bottom navigation is hidden while a public-page text field is focused. Previously, it could reappear between focusing and activating a nearby checkbox or button, intercepting the intended tap. A rendered WebKit 320×800 reproduction placed Music at y768 while Bio retained focus: the navigation reappeared at y741, and the checkbox remained unchecked. Native Shift+Tab could also leave the focused readonly Username field behind the navigation.

The correction retains the existing layout, safe-area padding and text-focus behavior:

- Mobile document scroll padding reserves navigation clearance below and a small safe-area-aware clearance above. Both edges matter: bottom-only padding caused Firefox reverse-Tab to clip the Public feed checkbox above the viewport.
- When a main-content gesture begins while navigation is hidden, a small navigation action keeps it invisible through the native activation. It does not cancel pointer events, clicks or scrolling.
- Navigation is released at the next paint after activation, or pointer release without a click. Pointer cancellation, browser blur, breakpoint changes and unmount clean up immediately.
- Only a focused main-content control actually overlapped by the restored navigation is scrolled into view. Clear targets, desktop navigation and modal controls are not repositioned.

`tests/browser/mobile-navigation.spec.ts` covers all six reverse-Tab steps from Bio at 320×800, 320×420 and 640×360, asserting both upper and lower visibility edges, native wheel plus emulated touch at the lower edge, an ordinary tap without a scroll jump, touching outside the form, pointer cancellation/no-click release, desktop behavior and normal bottom-navigation access. The cancellation/no-click cases dispatch pointer events; the touch activation cases use browser touch input. These are browser-engine tests, not a claim of physical iOS/Android or virtual-keyboard certification.

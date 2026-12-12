import { expect, it } from "vitest";
import { postPreview } from "../src/post-preview";

it("keeps a short post verbatim, including line endings and directional text", () => {
  const original = "نص قصير\r\n\r\nFriday at the library.\n週末の図書館";
  expect(postPreview(original)).toBe(original);
  expect(postPreview("本".repeat(400))).toBe("本".repeat(400));
});

it.each(["👩🏽‍🔧", "🇳🇬", "👨‍👩‍👧‍👦", "e\u0301", "क्\u200dष", "✈️"])(
  "does not split %s at any point in a long unspaced excerpt",
  (grapheme) => {
    for (let i = 0; i < grapheme.length; i++) {
      const prefix = "本".repeat(399 - i);
      expect(postPreview(prefix + grapheme + "を返します")).toBe(prefix + "…");
    }
  },
);

it("prefers a nearby word boundary and bounds long lists independently of wrapping", () => {
  const sentence = "An afternoon at the workshop. ".repeat(13);
  expect(postPreview(sentence + "a".repeat(60))).toBe(
    sentence.trimEnd() + "\u00a0…",
  );
  for (const lineBreak of ["\n", "\r\n", "\r", "\u2028", "\u2029"]) {
    const list = ["الف", "two", "三", "🇳🇬", "last", "more"];
    expect(postPreview(list.join(lineBreak))).toBe("الف\ntwo\n三\n🇳🇬\nlast…");
  }
});

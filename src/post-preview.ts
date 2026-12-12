let boundaries: Intl.Segmenter | undefined;

// Bound the text exposed in the list as well as its visual line count. Keep
// the source unmodified in the discussion, including intentional line breaks.
export function postPreview(body: string) {
  const rows = body.split(/\r\n|[\n\r\u2028\u2029]/u, 6);
  let sample = rows.length > 5 ? rows.slice(0, 5).join("\n") : body;
  if (sample.length > 400 && typeof Intl.Segmenter === "function") {
    // Without native segmentation, let the layout engine fit the text. A
    // code-point fallback alone still cuts flags and connected emoji in half.
    boundaries ??= new Intl.Segmenter();
    const word = sample.slice(0, 400).search(/\s\S*$/u);
    const edge = boundaries
      .segment(sample)
      .containing(word >= 320 ? word : 399);
    if (edge) sample = sample.slice(0, edge.index);
  }
  if (sample === body) return body;
  const excerpt = sample.trimEnd();
  return excerpt + (excerpt.endsWith(".") ? "\u00a0…" : "…");
}

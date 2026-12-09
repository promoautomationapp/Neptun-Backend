// Older editors can submit an outer frame past the page edge after a drag.
// Keep the page frame valid without restricting the artwork inside it.
export function fitBannerFrames(input: unknown) {
  if (!input || typeof input !== "object" || !("pageArtworks" in input)) return input;
  const pages = input.pageArtworks;
  if (!pages || typeof pages !== "object" || Array.isArray(pages)) return input;
  for (const layers of Object.values(pages)) {
    if (!Array.isArray(layers)) continue;
    for (const layer of layers) {
      if (layer?.layoutRole !== "banner") continue;
      for (const key of ["x", "y", "width", "height"] as const) {
        const value = layer[key];
        const size = key === "width" || key === "height";
        if (typeof value !== "number" || !Number.isFinite(value) ||
            Math.abs(value) > 500 || (size && value <= 0)) continue;
        layer[key] = Math.min(100, Math.max(size ? 1 : 0, value));
      }
    }
  }
  return input;
}

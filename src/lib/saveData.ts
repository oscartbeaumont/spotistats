/**
 * Whether Saved Albums must be withheld from the network to save data.
 *
 * Saved Albums is the data-heavy list, and a save-data user is told so rather
 * than shown an empty library. The explicit override wins over the preference.
 */
export function withholdsSavedAlbums(options: {
  readonly kind: "tracks" | "albums";
  readonly saveData: boolean;
  readonly loadAnyway: boolean;
}): boolean {
  return options.kind === "albums" && options.saveData && !options.loadAnyway;
}

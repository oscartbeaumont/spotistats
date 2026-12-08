import type { ServiceId } from "~/api";

/** The service names the UI shows. Keys match ARCHITECTURE §6. */
export const serviceLabels: Record<ServiceId, string> = {
  spotify: "Spotify",
  "apple-music": "Apple Music",
  "youtube-music": "YouTube Music",
  lastfm: "Last.fm",
  soundcloud: "SoundCloud",
};

export function serviceLabel(service: ServiceId): string {
  return serviceLabels[service];
}

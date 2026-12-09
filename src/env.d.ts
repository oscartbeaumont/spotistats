/// <reference types="vite/client" />

/**
 * Vite inlines `import.meta.env` at build time. Only the variables the app
 * uses are declared here; the rest of the environment is untyped on purpose so
 * a new variable is a deliberate change.
 */
interface ImportMetaEnv {
  /**
   * The Spotify application's public client id, read only by the legacy
   * browser OAuth flow that the redesign replaces. Server code reads
   * `Env.SPOTIFY_CLIENT_ID` instead.
   */
  readonly VITE_SPOTIFY_CLIENT_ID: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

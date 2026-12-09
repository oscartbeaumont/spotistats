import { OverlayHost } from "@ui-sdk/solid/overlays";
import { onSettled } from "solid-js";

import { bootstrapClient } from "./client/bootstrap";
import {
  createSessionStore,
  readSessionSnapshot,
  SessionContext,
} from "./client/session";
import { RootLayout } from "./layout/RootLayout";
import { Router } from "./router";
import { Toaster } from "./ui/Toast";
import "./app.css";

/**
 * The app root.
 *
 * The server resolves the session cookie before this renders and embeds the
 * answer in the document, so the first client render already knows whether
 * someone is signed in. Both the landing page and the overview therefore
 * server-render their correct branch, with no flash after hydration.
 */
export default function App() {
  const session = createSessionStore(readSessionSnapshot());

  onSettled(() => bootstrapClient(session));

  return (
    <SessionContext value={session}>
      <Router>
        {(props) => <RootLayout>{props.children}</RootLayout>}
      </Router>
      <OverlayHost />
      <Toaster />
    </SessionContext>
  );
}

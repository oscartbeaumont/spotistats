import { useParams } from "@solidjs/router";

import { PlaceholderPage } from "~/components/PlaceholderPage";

/** A transfer, backup or import job (T32 owns the full page). */
export default function JobPage() {
  const params = useParams();

  return (
    <PlaceholderPage
      eyebrow="Job"
      title="Live progress."
      description="This page follows a job from its snapshot, streams progress while it runs, and keeps the result after the tab is closed."
      coming={`Job ${params.id ?? ""} will render here once the job page lands with T32.`}
    />
  );
}

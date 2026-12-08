import { PlaceholderPage } from "~/components/PlaceholderPage";

/** The transfer wizard (T32 owns the full page). */
export default function TransferNewPage() {
  return (
    <PlaceholderPage
      eyebrow="Library · Transfer"
      title="Move a library to another service."
      description="Pick a source, choose what to take, then review the matches before anything is written. Nothing is changed until you confirm."
      coming="The five-step wizard lands with T32. Transfer is behind the feature-transfers flag, so the entry point appears once it is on."
    />
  );
}

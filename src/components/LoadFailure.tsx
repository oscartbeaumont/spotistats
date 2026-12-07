import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";

/** Why a list's first page is missing, with the one action that helps. */
export function LoadFailure(props: {
  message: string;
  rateLimited: boolean;
  onRetry: () => void;
}) {
  return (
    <Alert
      tone="danger"
      title={props.rateLimited ? "Rate limited_" : "Could not load_"}
      class="mt-6"
    >
      <p>{props.message}</p>
      <Button variant="outline" class="btn-sm justify-self-start" onClick={props.onRetry}>
        Retry
      </Button>
    </Alert>
  );
}

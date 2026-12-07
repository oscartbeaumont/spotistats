/** Why a list's first page is missing, with the one action that helps. */
export function LoadFailure(props: {
  message: string;
  rateLimited: boolean;
  onRetry: () => void;
}) {
  return (
    <div class="mt-6 border-4 border-red-800 p-4">
      <p class="text-sm font-black uppercase tracking-[0.2em] text-red-700">
        {props.rateLimited ? "RATE LIMITED_" : "COULD NOT LOAD_"}
      </p>
      <p class="mt-2 text-sm text-red-700">{props.message}</p>
      <button
        type="button"
        onClick={props.onRetry}
        class="mt-3 border-[3px] border-[#0a0a0a] px-3 py-1.5 text-[0.65rem] font-black uppercase tracking-widest transition hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
      >
        Retry
      </button>
    </div>
  );
}

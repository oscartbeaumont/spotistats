import { buttonClass } from "~/ui/Button";

export default function NotFoundPage(props: {
  chrome?: "app" | "public";
}) {
  const publicChrome = () => props.chrome === "public";

  return (
    <main class={`page ${publicChrome() ? "md:p-16" : "app-main"}`}>
      <div class="eyebrow mb-4">Error 404</div>
      <h1 class="text-display-lg mb-6 font-black uppercase leading-none tracking-tighter">
        Not found
      </h1>
      <p class="prose mb-10 max-w-xs">
        The page you're looking for doesn't exist.
      </p>
      <a href="/" class={buttonClass("outline")}>
        {publicChrome() ? "← Back to Spotistats" : "← Back to Profile"}
      </a>
    </main>
  );
}

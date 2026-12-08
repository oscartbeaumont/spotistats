/**
 * The generated sentence at the top of the overview (DESIGN.md → Content
 * rules). The wording is decided by `~/lib/headline`; this only sets the type
 * and the width the sentence has to fit.
 */
export function HeadlineSentence(props: { text: string; class?: string }) {
  return (
    <h1 class={`text-headline text-ink ${props.class ?? ""}`}>{props.text}</h1>
  );
}

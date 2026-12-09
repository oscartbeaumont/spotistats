/**
 * The first tab stop in each shell. It is off-screen until a keyboard focuses
 * it, then jumps focus past the chrome to the page's `#main-content` target.
 */
export function SkipLink() {
  return (
    <a href="#main-content" class="skip-link">
      Skip to content
    </a>
  );
}

import { Link, Meta, Title } from "@solidjs/meta";
import { Show } from "solid-js";

import {
  canonicalUrl,
  jsonLdFor,
  siteImage,
  siteImageAlt,
  siteName,
  type Breadcrumb,
  type ProfileStructuredData,
} from "~/lib/seo";

/**
 * Site-wide SEO tags.
 *
 * Every route gets a unique title, description, canonical URL, Open Graph and
 * Twitter card. Public pages are indexable and carry the structured-data
 * graph; authenticated routes are canonicalised to the home page, marked
 * noindex and emit no JSON-LD.
 *
 * The `description`, `breadcrumbs` and `profile` props come from the page's
 * own metadata, so the tags and the visible page cannot drift apart.
 */
export function Seo(props: {
  title: string;
  /** Where the canonical tag points, relative to the site origin. */
  path: string;
  description: string;
  publicPage: boolean;
  /** The share image; a profile publishes its own versioned card. */
  image?: string;
  imageAlt?: string;
  /** Emit FAQPage structured data. Requires a visible FAQ on the page. */
  faq?: boolean;
  /** The trail shown in the page's header and emitted as BreadcrumbList. */
  breadcrumbs?: readonly Breadcrumb[];
  /** A public profile's facts, for the ProfilePage node. */
  profile?: ProfileStructuredData;
}) {
  const description = () => props.description;
  const image = () => props.image ?? siteImage;
  const imageAlt = () => props.imageAlt ?? siteImageAlt;
  const canonical = () => canonicalUrl(props.path);

  const robots = () =>
    props.publicPage
      ? "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"
      : "noindex, nofollow";

  const structuredData = () =>
    props.publicPage
      ? JSON.stringify(
          jsonLdFor({
            faq: props.faq,
            breadcrumbs: props.breadcrumbs,
            profile: props.profile,
          }),
        )
      : null;

  return (
    <>
      <Title>{props.title}</Title>
      <Meta name="description" content={description()} />
      <Meta name="author" content="Oscar Beaumont" />
      <Meta name="robots" content={robots()} />
      <Link rel="canonical" href={canonical()} />
      {/* The app is English-only; the pair tells crawlers there is no other
          translation to look for and gives the default an explicit URL. */}
      <Link key="hreflang-en" rel="alternate" hreflang="en" href={canonical()} />
      <Link
        key="hreflang-x-default"
        rel="alternate"
        hreflang="x-default"
        href={canonical()}
      />

      <Meta property="og:type" content={props.profile === undefined ? "website" : "profile"} />
      <Meta property="og:site_name" content={siteName} />
      <Meta property="og:title" content={props.title} />
      <Meta property="og:description" content={description()} />
      <Meta property="og:url" content={canonical()} />
      <Meta property="og:image" content={image()} />
      <Meta property="og:image:type" content="image/png" />
      <Meta property="og:image:width" content="1200" />
      <Meta property="og:image:height" content="630" />
      <Meta property="og:image:alt" content={imageAlt()} />
      <Meta property="og:locale" content="en_US" />

      <Meta name="twitter:card" content="summary_large_image" />
      <Meta name="twitter:title" content={props.title} />
      <Meta name="twitter:description" content={description()} />
      <Meta name="twitter:image" content={image()} />
      <Meta name="twitter:image:alt" content={imageAlt()} />

      <Show when={structuredData()}>
        {(data) => (
          <script type="application/ld+json" innerHTML={data()} />
        )}
      </Show>
    </>
  );
}
import type { Metadata } from "next";
import { PageContentView } from "@/components/PageContentView";
import { CHANGELOG_PAGE } from "@/lib/page-content";
import { pageMetadata } from "@/lib/page-metadata";

// Texte : `src/content/pages/nouveautes.json`.
export const metadata: Metadata = pageMetadata({
  path: CHANGELOG_PAGE.path,
  title: CHANGELOG_PAGE.title,
  description: CHANGELOG_PAGE.description,
});

export default function Page() {
  return <PageContentView content={CHANGELOG_PAGE} eyebrow="Journal du site" />;
}

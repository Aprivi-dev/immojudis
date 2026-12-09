import type { Metadata } from "next";
import { PageContentView } from "@/components/PageContentView";
import { COVERAGE_PAGE } from "@/lib/page-content";
import { pageMetadata } from "@/lib/page-metadata";

// Texte : `src/content/pages/couverture-et-fraicheur.json`.
export const metadata: Metadata = pageMetadata({
  path: COVERAGE_PAGE.path,
  title: COVERAGE_PAGE.title,
  description: COVERAGE_PAGE.description,
});

export default function Page() {
  return <PageContentView content={COVERAGE_PAGE} eyebrow="Transparence" />;
}

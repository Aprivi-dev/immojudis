"use client";

import { useState } from "react";
import type { ResourceSummary } from "@/lib/resource-articles";
import { ArticleList } from "./ArticleList";

/** Au-delà, la liste se déplie : les liens restent dans le HTML de la page. */
const GUIDES_SHOWN = 10;

export function ResourceLibrary({ articles }: { articles: ResourceSummary[] }) {
  const [category, setCategory] = useState("Tous");
  const categories = ["Tous", ...new Set(articles.map((article) => article.category))];
  const visible =
    category === "Tous" ? articles : articles.filter((article) => article.category === category);
  const folded = visible.slice(GUIDES_SHOWN);

  return (
    <section
      id="articles"
      aria-labelledby="articles-title"
      className="scroll-mt-2 px-(--page-gutter) py-12 lg:py-16"
    >
      <h2 id="articles-title" className="title-section">
        Tous les guides
      </h2>
      <p role="status" className="sr-only">
        {visible.length} guide{visible.length > 1 ? "s" : ""}
      </p>
      <div
        role="group"
        aria-label="Filtrer les guides par thème"
        className="mt-5 mb-5 flex flex-wrap gap-x-7"
      >
        {categories.map((item) => (
          <button
            key={item}
            type="button"
            className="point-tab"
            aria-pressed={item === category}
            onClick={() => setCategory(item)}
            aria-controls="resource-results"
          >
            {item}
          </button>
        ))}
      </div>
      <div id="resource-results">
        <ArticleList articles={visible.slice(0, GUIDES_SHOWN)} />
        {folded.length > 0 ? (
          <details key={category}>
            <summary className="ruled-link border-t-0">
              {folded.length === 1
                ? "Voir l’autre guide"
                : `Voir les ${folded.length} autres guides`}
            </summary>
            <ArticleList articles={folded} />
          </details>
        ) : null}
      </div>
    </section>
  );
}

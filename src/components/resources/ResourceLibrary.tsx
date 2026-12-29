"use client";

import { useState } from "react";
import type { ResourceSummary } from "@/lib/resource-articles";
import { ArticleList } from "./ArticleList";

export function ResourceLibrary({ articles }: { articles: ResourceSummary[] }) {
  const [category, setCategory] = useState("Tous");
  const categories = ["Tous", ...new Set(articles.map((article) => article.category))];
  const visible =
    category === "Tous" ? articles : articles.filter((article) => article.category === category);

  return (
    <section
      id="articles"
      aria-labelledby="articles-title"
      className="scroll-mt-20 px-(--page-gutter) pt-16 pb-20 lg:pt-26 lg:pb-26"
    >
      <div className="flex flex-wrap items-end justify-between gap-x-14 gap-y-3">
        <h2 id="articles-title" className="title-section">
          À chaque question, une&nbsp;lecture.
        </h2>
        <p role="status" className="text-ink-soft">
          {visible.length} article{visible.length > 1 ? "s" : ""}
        </p>
      </div>
      <div
        role="group"
        aria-label="Filtrer les articles par thème"
        className="mt-7 mb-6 flex flex-wrap gap-x-7"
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
        <ArticleList articles={visible} />
      </div>
    </section>
  );
}

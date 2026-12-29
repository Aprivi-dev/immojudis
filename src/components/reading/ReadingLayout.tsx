import Link from "next/link";
import type { ReactNode } from "react";
import { keepPunctuation } from "@/lib/format/typography";
import { cn } from "@/lib/utils";
import styles from "./Reading.module.css";

/** L'essentiel d'une page en une phrase, dans un bandeau bordeaux sous l'en-tête. */
export function ReadingAnswer({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="on-dark grid gap-x-20 gap-y-4 bg-brand-navy-soft px-(--page-gutter) py-12 lg:grid-cols-[15rem_minmax(0,1fr)] lg:py-20">
      <h2 className="title-row">{title}</h2>
      <p className="figure max-w-[34em] text-[clamp(26px,2.5vw,38px)] leading-[1.16] text-pretty">
        {children}
      </p>
    </section>
  );
}

type Contents = {
  label: string;
  title: string;
  items: readonly { href: string; label: string }[];
};

/** Le sommaire : un point par partie, plein pour celle que l'on lit. */
export function ReadingContents({
  label,
  title,
  items,
  className,
}: Contents & { className?: string }) {
  return (
    <nav aria-label={label} className={className}>
      <h2 className="mb-3.5 font-sans text-base font-semibold">{title}</h2>
      <ol className={cn(styles.contents, "border-b border-rule")}>
        {items.map((item) => (
          <li key={item.href}>
            <a href={item.href}>{item.label}</a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Le texte et son sommaire, qui reste à portée pendant la lecture sur un écran large. */
export function ReadingLayout({
  contents,
  children,
}: {
  /** Sans sommaire, le texte garde la même colonne. */
  contents?: Contents;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-x-20 gap-y-14 px-(--page-gutter) py-14 lg:grid-cols-[15rem_minmax(0,1fr)] lg:py-22">
      {contents ? (
        <ReadingContents
          {...contents}
          className="self-start lg:sticky lg:top-28 lg:max-h-[calc(100dvh-8.5rem)] lg:overflow-y-auto"
        />
      ) : null}
      <div className={cn(styles.text, "lg:col-start-2")}>{children}</div>
    </div>
  );
}

/** Une partie d'une page à lire : `id` est aussi l'ancre du sommaire. */
export function ReadingSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{keepPunctuation(title)}</h2>
      {children}
    </section>
  );
}

/** Le sommaire tiré des parties d'une page, dans leur ordre. */
export function readingContents(sections: readonly { id: string; title: string }[]) {
  return {
    label: "Sommaire",
    title: "Sommaire",
    items: sections.map(({ id, title }) => ({ href: `#${id}`, label: keepPunctuation(title) })),
  };
}

/** Des liens en lignes, à la fin d'une page à lire. */
export function ReadingLinks({ links }: { links: readonly { href: string; label: string }[] }) {
  return (
    <ul className="gap-0 border-b border-rule *:p-0 *:before:hidden">
      {links.map((link) => (
        <li key={link.href}>
          <Link href={link.href} className="ruled-link">
            {link.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

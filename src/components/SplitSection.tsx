import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

/** Une section entre deux filets : le titre tient la gauche, le contenu la droite. */
export function SplitSection({
  id,
  title,
  headingRef,
  compact = false,
  className,
  children,
}: {
  /** Identifiant du titre, qui nomme la section. */
  id: string;
  title: ReactNode;
  /** Le titre peut alors recevoir le focus. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** Moins d'air en haut et en bas : réglages et longues listes de sections. */
  compact?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "grid gap-x-20 gap-y-6 border-t border-rule lg:grid-cols-[1fr_1.25fr]",
        compact ? "py-10 lg:py-14" : "py-14 lg:py-20",
        className,
      )}
    >
      <h2
        id={id}
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="title-section scroll-mt-2 outline-none"
      >
        {title}
      </h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

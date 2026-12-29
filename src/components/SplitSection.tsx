import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Une section entre deux filets : le titre tient la gauche, le contenu la droite. */
export function SplitSection({
  id,
  title,
  className,
  children,
}: {
  /** Identifiant du titre, qui nomme la section. */
  id: string;
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "grid gap-x-20 gap-y-6 border-t border-rule py-14 lg:grid-cols-[1fr_1.25fr] lg:py-20",
        className,
      )}
    >
      <h2 id={id} className="title-section scroll-mt-28">
        {title}
      </h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

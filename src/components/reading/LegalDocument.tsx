"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import styles from "./LegalDocument.module.css";
import reading from "./Reading.module.css";
import { ReadingContents, readingContents } from "./ReadingLayout";

/**
 * La mise en page d'un texte juridique. Le fichier du document (src/routes) est soumis à une empreinte et garde son
 * balisage : la page donne donc les titres de ses parties pour le sommaire (`legal-panels.test.tsx` vérifie qu'ils
 * correspondent), et les ancres qui manquent se posent une fois la page affichée.
 */
export function LegalDocument({
  parts,
  children,
}: {
  parts: readonly { id: string; title: string }[];
  children: ReactNode;
}) {
  const sheet = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let placed = false;
    sheet.current?.querySelectorAll("section").forEach((section, index) => {
      if (section.id || !parts[index]) return;
      section.id = parts[index].id;
      placed ||= window.location.hash === `#${section.id}`;
    });
    if (placed) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [parts]);

  return (
    <div className={styles.document}>
      <ReadingContents {...readingContents(parts)} className={styles.contents} />
      <div ref={sheet} className={cn(styles.sheet, reading.text)}>
        {children}
      </div>
    </div>
  );
}

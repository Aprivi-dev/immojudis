"use client";

import { useState } from "react";

const LABELS = { idle: "Copier la phrase", copied: "Phrase copiée", failed: "Copie impossible" };

export function CopyCitationButton({ text, className }: { text: string; className: string }) {
  const [state, setState] = useState<keyof typeof LABELS>("idle");
  return (
    <button
      type="button"
      className={className}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => setState("copied"),
          () => setState("failed"),
        )
      }
    >
      <span aria-live="polite">{LABELS[state]}</span>
    </button>
  );
}

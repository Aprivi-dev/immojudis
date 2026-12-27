import { useState, type KeyboardEvent } from "react";

/**
 * Champ en cours de frappe, dans un formulaire qui garde le texte saisi : son erreur attend la sortie du
 * champ ou la touche Entrée.
 */
export function useTypingField<F extends string>() {
  const [typing, setTyping] = useState<F | null>(null);
  const settle = () => setTyping(null);
  return {
    typing,
    settle,
    track: (field: F) => ({
      onInput: () => setTyping(field),
      onBlur: settle,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Enter") settle();
      },
    }),
  };
}

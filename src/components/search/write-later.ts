/**
 * Écrit l'adresse après `delayMs`, sauf si la personne suit entre-temps un lien vers une autre page :
 * l'écriture annulerait cette navigation. Renvoie l'annulation.
 */
export function writeLater(write: () => void, delayMs: number): () => void {
  const cancel = () => {
    window.clearTimeout(timer);
    document.removeEventListener("click", cancelOnLeave);
  };
  const timer = window.setTimeout(() => {
    cancel();
    write();
  }, delayMs);
  function cancelOnLeave(event: MouseEvent) {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    // Un clic que le routeur prend en charge n'est pas laissé au navigateur (nouvel onglet).
    if (link && event.defaultPrevented && link.pathname !== window.location.pathname) cancel();
  }
  document.addEventListener("click", cancelOnLeave);
  return cancel;
}

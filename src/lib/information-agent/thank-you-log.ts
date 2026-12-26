/** Étape et nature de l'erreur seulement : ni adresse, ni nom, ni texte du message. */
export function logThankYouFailure(stage: string, error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    JSON.stringify({
      scope: "information_agent.thank_you",
      stage,
      errorName: error instanceof Error ? error.name : "Error",
      ...(typeof code === "string" ? { code } : {}),
    }),
  );
}

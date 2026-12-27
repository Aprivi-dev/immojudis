import { useEffect, useState } from "react";

/** Délai avant de pouvoir demander un nouvel email de confirmation. */
const RESEND_COOLDOWN_SECONDS = 30;

/**
 * Compte à rebours entre deux envois de l'email de confirmation. Il se recalcule depuis l'horloge à
 * chaque seconde : un onglet en veille ou une horloge avancée ne le figent pas.
 */
export function useResendCooldown() {
  /** Instant (ms) à partir duquel l'email peut être renvoyé. */
  const [availableAt, setAvailableAt] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(0);
  /** Secondes restantes avant de pouvoir renvoyer l'email (0 = disponible). */
  const secondsLeft =
    availableAt === null ? 0 : Math.max(0, Math.ceil((availableAt - clockNow) / 1000));

  const countingDown = secondsLeft > 0;
  useEffect(() => {
    if (!countingDown) return;
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [countingDown]);

  return {
    secondsLeft,
    start() {
      const now = Date.now();
      setClockNow(now);
      setAvailableAt(now + RESEND_COOLDOWN_SECONDS * 1000);
    },
    clear() {
      setAvailableAt(null);
    },
  };
}

"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { formatPrice } from "@/lib/format";
import styles from "./RollingAmount.module.css";

/**
 * Un chiffre en mouvement : la roue part de `start` et s'arrête à `stop`. Ces positions ne reviennent
 * pas à 0 après 9 : 12 montre « 2 » un tour plus loin, pour que la roue tourne toujours dans le sens du
 * montant. `low` et `high` bornent les chiffres à dessiner.
 */
type Wheel = { start: number; stop: number; low: number; high: number };

/** `wheels` suit les caractères du montant à partir de la droite : `null` pour qui ne bouge pas, et à l'arrêt. */
type Roll = { amount: number; wheels: Array<Wheel | null> | null };

/** La durée de la course et le plus long départ décalé (`RollingAmount.module.css`), avec une marge. */
const ROLL_MS = 900;

const digitOf = (character: string | undefined) =>
  character && /\d/.test(character) ? Number(character) : null;

const onWheel = (position: number) => ((position % 10) + 10) % 10;

function rollTo({ amount: previous, wheels }: Roll, amount: number): Roll {
  const before = Array.from(formatPrice(previous)).reverse();
  const after = Array.from(formatPrice(amount)).reverse();
  return {
    amount,
    wheels: after.map((character, rank) => {
      const digit = digitOf(character);
      if (digit == null) return null;
      const turning = wheels?.[rank];
      const from = turning?.stop ?? digitOf(before[rank]) ?? digit;
      const up = onWheel(digit - from);
      if (!turning && up === 0) return null;
      const stop = from + (amount < previous && up > 0 ? up - 10 : up);
      return {
        start: turning?.start ?? from,
        stop,
        low: Math.min(turning?.low ?? from, stop),
        high: Math.max(turning?.high ?? from, stop),
      };
    }),
  };
}

/**
 * Un montant dont les chiffres roulent quand il change, vers le haut s'il monte, vers le bas s'il baisse.
 * À l'arrêt, c'est un simple texte ; en mouvement, les lecteurs d'écran lisent déjà le nouveau montant.
 */
export function RollingAmount({ amount }: { amount: number }) {
  const [roll, setRoll] = useState<Roll>({ amount, wheels: null });
  if (roll.amount !== amount) setRoll(rollTo(roll, amount));
  useEffect(() => {
    if (!roll.wheels) return;
    const stop = setTimeout(() => setRoll({ amount: roll.amount, wheels: null }), ROLL_MS);
    return () => clearTimeout(stop);
  }, [roll]);

  const text = formatPrice(roll.amount);
  const { wheels } = roll;
  if (!wheels) return text;
  const characters = Array.from(text);
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {characters.map((character, index) => {
          const rank = characters.length - 1 - index;
          const wheel = wheels[rank];
          return (
            <span key={rank} className={wheel ? styles.digit : undefined}>
              {wheel ? (
                <>
                  <span className={styles.room}>{character}</span>
                  <span className={styles.window}>
                    <span
                      className={styles.wheel}
                      style={
                        {
                          "--start": wheel.start,
                          "--stop": wheel.stop,
                          "--turn": wheels.slice(0, rank).filter(Boolean).length,
                        } as CSSProperties
                      }
                    >
                      {Array.from({ length: wheel.high - wheel.low + 1 }, (_, step) => (
                        <span
                          key={wheel.low + step}
                          style={{ "--at": wheel.low + step } as CSSProperties}
                        >
                          {onWheel(wheel.low + step)}
                        </span>
                      ))}
                    </span>
                  </span>
                </>
              ) : (
                character
              )}
            </span>
          );
        })}
      </span>
    </>
  );
}

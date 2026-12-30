"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { FEES_SIMULATOR_DEPARTMENTS } from "@/components/fees-simulator/departments";
import { Button, buttonClasses } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import { alertCreationLoginPath, alertCreationPath } from "@/lib/discovery-alerts";
import { cn } from "@/lib/utils";

export const DEPARTMENT_ALERT_LABEL = "Être prévenu des ventes de mon département";

/**
 * Suite proposée sous les outils gratuits (simulateur, annonce exemple, observatoire, fin d'article) : une alerte
 * sur le département de la personne, en plus de la simple création de compte. Elle choisit son
 * département ; un visiteur passe par la connexion (motif « alerte ») et confirme l'alerte ensuite,
 * une personne connectée la crée ici même. Rien n'est envoyé par email sans la case dédiée, jamais
 * pré-cochée (`SectorAlertForm`).
 */
export function DepartmentAlertProposal({
  className,
  title = DEPARTMENT_ALERT_LABEL,
}: {
  className?: string;
  title?: string;
}) {
  const selectId = useId();
  const hintId = useId();
  const { user, loading } = useAuth();
  const [department, setDepartment] = useState("");
  const connected = Boolean(user) && !loading;

  return (
    <section
      aria-labelledby={`${selectId}-title`}
      className={cn("grid gap-x-20 gap-y-8 lg:grid-cols-[1fr_1.25fr]", className)}
    >
      <h2 id={`${selectId}-title`} className="title-section text-[clamp(32px,3.2vw,50px)]">
        {title}
      </h2>
      <div className="min-w-0">
        <label htmlFor={selectId} className="block text-sm font-semibold">
          Département
        </label>
        <select
          id={selectId}
          value={department}
          onChange={(event) => setDepartment(event.target.value)}
          className="field-line figure mt-1 min-h-14 text-[1.625rem]! lg:text-[1.75rem]! leading-tight [&>option]:bg-surface [&>option]:font-sans [&>option]:text-base [&>option]:text-ink-black"
        >
          <option value="">Choisir un département</option>
          {FEES_SIMULATOR_DEPARTMENTS.map((item) => (
            <option key={item.code} value={item.code}>
              {item.code} – {item.name}
            </option>
          ))}
        </select>
        <p className="mt-5 max-w-[78ch] text-note leading-relaxed text-ink-soft">
          Les nouvelles ventes du département arrivent dans votre compte. L’email récapitulatif est
          facultatif : il n’est envoyé que si vous l’activez.
        </p>
        {loading ? null : (
          <>
            <div className="mt-6">
              {department ? (
                <Link
                  href={
                    connected
                      ? alertCreationPath({ department })
                      : alertCreationLoginPath({ department })
                  }
                  className={buttonClasses({ variant: "primary" })}
                >
                  Créer l’alerte
                </Link>
              ) : (
                <Button variant="primary" disabled aria-describedby={hintId}>
                  Créer l’alerte
                </Button>
              )}
            </div>
            <p id={hintId} className="mt-3 min-h-lh text-note text-ink-soft">
              {!department
                ? "Choisissez d’abord un département."
                : connected
                  ? null
                  : "Compte gratuit, sans carte bancaire. Vous confirmez l’alerte après la connexion."}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

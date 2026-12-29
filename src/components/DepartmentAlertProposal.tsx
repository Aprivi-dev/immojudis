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
          Choisissez votre département : l’alerte vous prévient, dans votre compte, des nouvelles
          ventes référencées dans ce département. L’email récapitulatif est facultatif : il n’est
          activé que si vous cochez la case prévue à cet effet (décochée par défaut) ; il est
          hebdomadaire avec l’offre Découverte, quotidien avec l’offre Analyse. Si vous l’avez déjà
          activé dans votre compte, il s’applique aussi à cette alerte.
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
                  {DEPARTMENT_ALERT_LABEL}
                </Link>
              ) : (
                <Button variant="primary" disabled aria-describedby={hintId}>
                  {DEPARTMENT_ALERT_LABEL}
                </Button>
              )}
            </div>
            <p id={hintId} className="mt-3 text-note text-ink-soft">
              {!department
                ? "Choisissez d’abord un département."
                : connected
                  ? "Vous confirmez l’alerte sur la page suivante et y choisissez si vous voulez aussi l’email récapitulatif : la case est décochée par défaut."
                  : "Compte gratuit, sans carte bancaire. Après la connexion, vous confirmez l’alerte et choisissez si vous voulez aussi l’email récapitulatif : la case est décochée par défaut."}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

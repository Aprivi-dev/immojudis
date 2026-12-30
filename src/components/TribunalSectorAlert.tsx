"use client";

import { useId, useState } from "react";
import { SectorAlertCta } from "@/components/SectorAlertCta";
import { FEES_SIMULATOR_DEPARTMENTS } from "@/components/fees-simulator/departments";

/**
 * « Recevoir les nouvelles ventes de ce secteur » sur `/tribunaux`. Cette alerte suit un département
 * (tous tribunaux confondus) : la personne choisit le sien, puis passe par le bouton commun. L'alerte
 * d'un seul tribunal se crée depuis la page du tribunal (« Être prévenu des ventes de ce tribunal »).
 */
export function TribunalSectorAlert() {
  const selectId = useId();
  const titleId = useId();
  const [code, setCode] = useState("");
  return (
    <div className="on-dark grid gap-14 bg-brand-navy-soft px-(--page-gutter) py-16 lg:py-24">
      <section aria-labelledby={titleId} className="grid gap-x-16 gap-y-6 lg:grid-cols-2">
        <h2 id={titleId} className="title-section">
          Être prévenu des nouvelles ventes d’un département
        </h2>
        <div className="grid max-w-xl content-start gap-6">
          <p>
            Choisissez un département : l’alerte porte sur tous ses tribunaux. Pour ne suivre qu’un
            seul tribunal, ouvrez sa page et utilisez « Être prévenu des ventes de ce tribunal ».
          </p>
          <label htmlFor={selectId}>
            <span className="text-sm text-ink-soft">Département</span>
            <select
              id={selectId}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              className="field-line [&>option]:text-ink-black"
            >
              <option value="">Choisir un département</option>
              {FEES_SIMULATOR_DEPARTMENTS.map((department) => (
                <option key={department.code} value={department.code}>
                  {department.code} · {department.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>
      {code ? <SectorAlertCta key={code} criteria={{ department: code }} /> : null}
    </div>
  );
}

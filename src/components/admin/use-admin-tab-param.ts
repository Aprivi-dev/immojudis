"use client";

import { useEffect, useState } from "react";
import type { AdminTab } from "@/components/admin/AdminTabs";

/**
 * Onglet (`?onglet=…`) ou filtre (autre `param`) tenu dans l'adresse, lu au montage, écrit sans
 * navigation (`useSearchParams` sortirait la page du HTML préfabriqué, voir `AuthGate`). Vaut `null`
 * avant la lecture : aucun onglet n'est encore monté, l'onglet par défaut ne charge donc rien quand
 * l'adresse en demande un autre (anciennes adresses redirigées vers un onglet).
 */
export function useAdminTabParam<Id extends string>(
  tabs: readonly AdminTab<Id>[],
  fallback: Id,
  param = "onglet",
): [Id | null, (id: Id) => void] {
  const [tab, setTab] = useState<Id | null>(null);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get(param);
    setTab(tabs.find((item) => item.id === requested)?.id ?? fallback);
  }, [tabs, fallback, param]);

  function select(id: Id) {
    setTab(id);
    const url = new URL(window.location.href);
    url.searchParams.set(param, id);
    window.history.replaceState(window.history.state, "", url);
  }

  return [tab, select];
}

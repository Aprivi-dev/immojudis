import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/primitives";
import { SALES_RESULTS_ID } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { SaveSearchButton } from "./SearchHeader";

/** En dessous de ce nombre de ventes, la recherche propose d'être prévenu des nouvelles. */
export const FEW_RESULTS_ALERT_THRESHOLD = 5;

function AlertPromptCard({
  label,
  title,
  text,
  className,
  children,
}: {
  label: string;
  title: string;
  text: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn("rounded-md border border-line-soft bg-white p-4 shadow-sm", className)}
    >
      <p className="text-sm font-semibold text-brand-navy">{title}</p>
      <p className="mt-1 text-sm text-ink-soft">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">{children}</div>
    </section>
  );
}

/**
 * Sous les résultats vides ou peu nombreux : « Recevoir les nouvelles ventes de ce secteur ».
 * C'est le bouton d'alerte du catalogue (fréquence et case « email récapitulatif » non cochée
 * dans la fenêtre qui s'ouvre) ; un visiteur passe par la connexion et revient sur cette
 * recherche, ses filtres intacts.
 */
export function SectorAlertPrompt({
  resultCount,
  alertButton,
}: {
  resultCount: number;
  /** Droits et actions du bouton d'alerte de la recherche, les mêmes partout sur la page. */
  alertButton: Omit<ComponentProps<typeof SaveSearchButton>, "label">;
}) {
  return (
    <AlertPromptCard
      label="Être prévenu des nouvelles ventes"
      className="mx-3 mb-6 sm:mx-5"
      title={
        resultCount === 0
          ? "Rien pour ces critères aujourd’hui."
          : `Seulement ${resultCount} ${resultCount > 1 ? "ventes correspondent" : "vente correspond"} à ces critères.`
      }
      text="Les ventes sont référencées au fil des publications : recevez les nouvelles dès qu’elles correspondent à votre recherche."
    >
      <SaveSearchButton {...alertButton} label="Recevoir les nouvelles ventes de ce secteur" />
    </AlertPromptCard>
  );
}

/**
 * Alerte demandée avant d'avoir un compte, retrouvée dans un autre navigateur (`useAlertRequest`).
 * Un clic crée l'alerte comme l'aurait fait le navigateur de la demande : fréquence de l'offre, sans
 * email récapitulatif (il garde sa case, dans la fenêtre du bouton d'alerte du catalogue).
 */
export function RequestedAlertPrompt({
  open,
  saving,
  unfollowedNote,
  onCreate,
  onDismiss,
}: {
  /** Rendu même fermé : la zone d'annonce doit exister avant que son texte n'arrive. */
  open: boolean;
  saving: boolean;
  /** Critères de la recherche que l'alerte ne suivra pas (`unfollowedAlertNote`). */
  unfollowedNote: string | null;
  /** Rend `true` si l'invitation n'a plus lieu d'être. */
  onCreate: () => Promise<boolean>;
  onDismiss: () => void;
}) {
  // Le bouton utilisé disparaît avec l'invitation : le focus va aux résultats au lieu de se perdre.
  const focusResults = () =>
    document.getElementById(SALES_RESULTS_ID)?.focus({ preventScroll: true });
  // `aria-disabled` et non `disabled`, qui ferait perdre le focus : il reste là si la création échoue.
  const busy = {
    "aria-disabled": saving || undefined,
    className: "aria-disabled:cursor-wait aria-disabled:opacity-60",
  };
  const title = "Votre alerte n’est pas encore créée.";
  return (
    <>
      <p role="status" className="sr-only">
        {open ? title : null}
      </p>
      {open ? (
        <AlertPromptCard
          label="Votre alerte"
          className="mx-4 my-3 max-w-[1260px] xl:mx-auto"
          title={title}
          text={[
            "Elle reprendra les critères de cette recherche.",
            unfollowedNote,
            "Vous retrouverez les nouvelles ventes dans vos alertes.",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <Button
            {...busy}
            variant="primary"
            onClick={() => {
              if (!saving) void onCreate().then((done) => done && focusResults());
            }}
          >
            {saving ? "Création…" : "Créer l’alerte"}
          </Button>
          <Button
            {...busy}
            onClick={() => {
              if (saving) return;
              onDismiss();
              focusResults();
            }}
          >
            Fermer
          </Button>
        </AlertPromptCard>
      ) : null}
    </>
  );
}

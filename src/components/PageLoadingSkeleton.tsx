/**
 * Squelette générique d'une page. Il sert de `loading.tsx` au seul segment qui en a besoin
 * (connexion), et d'attente à `AuthGate`. Le catalogue `/sales` et la fiche d'une vente n'en ont plus : leur contenu partait
 * dans un bloc masqué du HTML (voir `src/app/sales/[id]/page.tsx`). Il n'y a volontairement pas de `app/loading.tsx` à la
 * racine : sur une page rendue à la demande, une frontière Suspense au-dessus d'un appel à
 * `notFound()` fige le statut HTTP à 200 dès le premier morceau diffusé (c'était le cas de
 * `/comparaisons/<jeton inconnu>`). Ne l'ajouter qu'à des segments sans `notFound()` dynamique ;
 * `/login` en a besoin parce que `useSearchParams()` y exige une frontière Suspense.
 */
export function PageLoadingSkeleton({
  label,
}: {
  /** Ce qui est attendu, dit aux lecteurs d'écran. */
  label?: string;
} = {}) {
  return (
    <main id="contenu" className="min-h-screen px-(--page-gutter) pt-10 pb-20 lg:pt-20">
      {label ? (
        <p role="status" className="sr-only">
          {label}
        </p>
      ) : null}
      <div aria-hidden className="animate-pulse *:bg-sand">
        <div className="h-16 w-3/5 lg:h-24" />
        <div className="mt-14 h-px" />
        <div className="mt-14 h-8 w-2/5" />
        <div className="mt-6 h-52" />
      </div>
    </main>
  );
}

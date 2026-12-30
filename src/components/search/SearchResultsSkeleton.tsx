import styles from "./SearchResults.module.css";

/** Une annonce en cours de chargement : la mise en page de `ListingCard`, vide. */
export function SearchResultsSkeleton() {
  return (
    <div aria-hidden="true" className={styles.lot}>
      <div className={styles.frame}>
        <div className={`${styles.row} animate-pulse motion-reduce:animate-none`}>
          <div className={styles.visual} />
          <div className={`${styles.facts} space-y-3`}>
            <div className="h-7 w-4/5 bg-surface-tint" />
            <div className="h-4 w-3/5 bg-surface-tint" />
            <div className="h-9 w-3/4 bg-surface-tint" />
          </div>
          <div className={`${styles.price} space-y-3`}>
            <div className="h-8 w-32 bg-surface-tint" />
            <div className="h-14 w-28 bg-surface-tint" />
          </div>
        </div>
      </div>
    </div>
  );
}

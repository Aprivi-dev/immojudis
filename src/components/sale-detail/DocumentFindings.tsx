import {
  OPEN_STATE_LABELS,
  proofSource,
  WITHHELD_QUOTE,
  type DocumentFinding,
  type DocumentFindingProof,
  type FindingState,
} from "@/lib/document-findings";
import styles from "./DossierBlocks.module.css";

const GROUPS: ReadonlyArray<{ state: FindingState; title: string; intro?: string }> = [
  { state: "present", title: OPEN_STATE_LABELS.present },
  { state: "to_check", title: OPEN_STATE_LABELS.to_check },
  {
    state: "absent",
    title: "Écarté par une pièce",
    intro:
      "Une pièce dit que le problème n’a pas été trouvé, ou qu’il a été réglé. Cela ne dit rien des parties non visitées, ni de ce qui a changé depuis.",
  },
];

/** « Relevé dans l’annonce et les pièces » : chaque sujet une fois, avec la phrase qui le prouve. */
export function DocumentFindings({
  findings,
  listingOnly,
}: {
  findings: readonly DocumentFinding[];
  /** La vente n'a aucune pièce : seule l'annonce a été lue. */
  listingOnly: boolean;
}) {
  return (
    <div className={styles.findings}>
      <h4>{listingOnly ? "Relevé dans l’annonce" : "Relevé dans l’annonce et les pièces"}</h4>
      {GROUPS.map(({ state, title, intro }) => {
        const found = findings.filter((finding) => finding.state === state);
        if (!found.length) return null;
        const titleId = `findings-${state}`;
        return (
          <div key={state} className={state === "absent" ? styles.quiet : undefined}>
            <h5 id={titleId}>{title}</h5>
            {intro ? <p className={styles.itemDetail}>{intro}</p> : null}
            <ul aria-labelledby={titleId}>
              {found.map((finding) => (
                <li key={finding.subject} className={styles.item}>
                  <p className={styles.itemTitle}>{finding.title}</p>
                  {finding.note ? <p className={styles.itemDetail}>{finding.note}</p> : null}
                  {finding.proofs.map((proof, index) => (
                    <Proof key={index} proof={proof} />
                  ))}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <p className={styles.note}>
        Liste établie par une IA à partir de l’annonce{listingOnly ? "" : " et des pièces"}, sans
        relecture humaine. Elle peut se tromper ou manquer un passage. Ce n’est pas un
        diagnostic&nbsp;: {listingOnly ? "demandez les pièces" : "lisez la pièce entière"} et faites
        le point avec votre avocat avant d’enchérir. Un sujet absent de cette liste n’a pas été
        trouvé dans les textes lus&nbsp;; cela ne veut pas dire que le bien n’est pas concerné.
      </p>
    </div>
  );
}

function Proof({ proof }: { proof: DocumentFindingProof }) {
  const { quote, href } = proof;
  const source = proofSource(proof);
  return (
    <>
      {quote ? (
        <blockquote className={styles.quote}>« {quote} »</blockquote>
      ) : (
        <p className={styles.itemDetail}>{WITHHELD_QUOTE}</p>
      )}
      <p className={styles.source}>
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {source}
            <span className="sr-only"> (nouvel onglet)</span>
          </a>
        ) : (
          source
        )}
      </p>
    </>
  );
}

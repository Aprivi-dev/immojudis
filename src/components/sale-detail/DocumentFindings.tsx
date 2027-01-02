import {
  WITHHELD_QUOTE,
  type DocumentFinding,
  type DocumentFindingProof,
  type FindingState,
} from "@/lib/document-findings";
import styles from "./DossierBlocks.module.css";

const GROUPS: ReadonlyArray<{ state: FindingState; title: string; intro?: string }> = [
  { state: "present", title: "Constaté" },
  { state: "to_check", title: "À vérifier" },
  {
    state: "absent",
    title: "Rien relevé dans les pièces lues",
    intro: "Cela ne dit rien des parties non visitées, ni de ce qui a changé depuis.",
  },
];

/** « Relevé dans les pièces » : chaque sujet une fois, avec la phrase de la pièce qui le prouve. */
export function DocumentFindings({ findings }: { findings: readonly DocumentFinding[] }) {
  return (
    <div className={styles.findings}>
      <h4>Relevé dans les pièces</h4>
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
        Liste établie par une IA à partir des pièces. Elle peut se tromper ou manquer un passage :
        relisez la phrase citée dans la pièce avant d’enchérir. Un sujet qui n’apparaît pas ici n’a
        pas été trouvé dans les pièces lues ; cela ne veut pas dire que le bien n’est pas concerné.
      </p>
    </div>
  );
}

function Proof({ proof: { quote, label, page, href } }: { proof: DocumentFindingProof }) {
  const source = `${label}, page ${page}`;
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

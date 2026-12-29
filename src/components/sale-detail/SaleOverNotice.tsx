import type { SaleOverNotice as Notice } from "@/lib/sale-over-notice";
import styles from "./SaleListing.module.css";

/** L'état d'une vente reportée, annulée ou passée, et ce qu'il reste à faire (`saleOverNotice`). */
export function SaleOverNotice({ notice }: { notice: Notice }) {
  return (
    <p className={`title-row ${styles.verdict}`} data-testid="sale-over-notice">
      <span>{notice.status}</span>
      {notice.text}
    </p>
  );
}

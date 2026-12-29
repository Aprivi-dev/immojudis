import { PointStrip } from "@/components/PointStrip";
import type { ResourceTable } from "@/lib/resource-articles";
import { cn } from "@/lib/utils";

/** Un tableau d'article : des filets, ou des points quand l'article dit ce que vaut un point. */
export function ArticleTable({ title, table }: { title: string; table: ResourceTable }) {
  if (table.points?.sum) return <SumTable title={title} table={table} />;
  return (
    <>
      <table aria-label={title}>
        <Headers headers={table.headers} />
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, index) => (
                <td key={index} data-label={table.headers[index]}>
                  {cell}
                  {table.points && index === row.length - 1 ? (
                    <PointStrip
                      segments={[{ points: Math.round(amountOf(cell) / table.points.value) }]}
                      grid={{ rows: 1, size: 9, gap: 4 }}
                      className="mt-2 max-w-full"
                    />
                  ) : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.points ? <Legend points={table.points} /> : null}
    </>
  );
}

/**
 * Un prix, ce qui s'y ajoute et le total : la première ligne puis les suivantes, bout à bout, dans un
 * bandeau noir qui va jusqu'au bord de l'écran. Les deux dernières lignes sont des totaux.
 */
function SumTable({ title, table }: { title: string; table: ResourceTable }) {
  const points = table.points!;
  const amounts = table.rows.map((row) => amountOf(row.at(-1)!));
  const costs = amounts.slice(1, -2).reduce((sum, amount) => sum + amount, 0);
  const segments = [
    { points: Math.round(amounts[0] / points.value) },
    { points: Math.round(costs / points.value), className: "text-(--gold)" },
  ];
  return (
    <div className="on-dark -mx-(--page-gutter) mt-9 bg-ink-black px-(--page-gutter) py-10 lg:ml-0 lg:py-14 lg:pl-14">
      <PointStrip
        segments={segments}
        grid={{ rows: 10, size: 13, gap: 6 }}
        className="max-w-full sm:hidden"
      />
      <PointStrip
        segments={segments}
        grid={{ rows: 6, size: 14, gap: 6 }}
        className="max-w-full max-sm:hidden"
      />
      <Legend points={points} />
      <table aria-label={title} className="[&_th:last-child]:text-right">
        <Headers headers={table.headers} />
        <tbody>
          {table.rows.map((row, rowIndex) => {
            const total = rowIndex >= table.rows.length - 2;
            return (
              <tr
                key={rowIndex}
                className="max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-4"
              >
                {row.map((cell, index) => (
                  <td
                    key={index}
                    className={cn(
                      total && index !== 1 && "figure text-[1.5rem]",
                      index === 1 && "text-ink-soft max-md:row-start-2 max-md:mt-1 max-md:text-sm",
                      index === row.length - 1 &&
                        "text-right font-semibold max-md:mt-0 md:whitespace-nowrap",
                    )}
                  >
                    {index === 0 && !total ? (
                      <span className="flex gap-3">
                        <span
                          aria-hidden
                          className={cn(
                            "mt-[0.45em] size-2.5 shrink-0 bg-current",
                            rowIndex > 0 && "text-(--gold)",
                          )}
                        />
                        {cell}
                      </span>
                    ) : (
                      cell
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Headers({ headers }: { headers: readonly string[] }) {
  return (
    <thead>
      <tr>
        {headers.map((header) => (
          <th key={header} scope="col">
            {header}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function Legend({ points }: { points: NonNullable<ResourceTable["points"]> }) {
  return (
    <p className="text-caption text-ink-soft">
      Un point vaut {new Intl.NumberFormat("fr-FR").format(points.value)}
      {"\u00a0"}
      {points.unit}.
    </p>
  );
}

/** Le premier nombre d'une cellule : « environ 19 719 € » donne 19719. */
export function amountOf(cell: string): number {
  const match = /\d[\d\s]*(?:,\d+)?/.exec(cell);
  return match ? Number(match[0].replace(/\s/g, "").replace(",", ".")) : 0;
}

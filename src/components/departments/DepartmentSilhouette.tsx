import Link from "next/link";
import { PointMap } from "@/components/PointMap";
import type { DepartmentRef } from "@/lib/department-pages";
import { departmentShape } from "@/lib/department-points.server";

const count = new Intl.NumberFormat("fr-FR");

/** Un département dans une liste : sa silhouette en points, son nom et ses ventes à venir. */
export function DepartmentSilhouette({
  department,
}: {
  department: DepartmentRef & { upcomingCount: number };
}) {
  const shape = departmentShape(department.code);
  return (
    <li>
      <Link href={department.path} className="group flex h-full flex-col justify-end gap-5">
        {shape ? (
          <PointMap
            shape={shape}
            className="text-brand-navy transition-colors [--map-height:8rem] group-hover:text-gold-text lg:[--map-height:12rem]"
          />
        ) : null}
        <span>
          <span className="title-row block">{department.name}</span>
          <span className="mt-1 block text-note text-ink-soft tabular-nums">
            {count.format(department.upcomingCount)}{" "}
            {department.upcomingCount > 1 ? "ventes" : "vente"}
            <span className="sr-only"> à venir</span>
          </span>
        </span>
      </Link>
    </li>
  );
}

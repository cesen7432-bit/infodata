import { Car } from "lucide-react";
import { Vehicle } from "../../api/types";
import { SectionCard } from "./SectionCard";

export function VehicleSection({ vehicles }: { vehicles: Vehicle[] }) {
  return (
    <SectionCard
      title="Vehículos"
      icon={Car}
      tint="var(--accent-2)"
      isEmpty={vehicles.length === 0}
      emptyLabel="No hay vehículos registrados."
    >
      <ul className="fact-list">
        {vehicles.map((v) => (
          <li key={v.id} className="fact-item fact-item-row">
            <div className="fact-main">
              <span>{v.plate || "Placa no disponible"}</span>
              <span className="fact-meta">
                {[v.vehicleType, v.brand, v.model, v.year, v.color, v.cylinderCapacity && `${v.cylinderCapacity} cc`]
                  .filter(Boolean)
                  .join(" · ") || "Sin detalle adicional"}
              </span>
              {(v.city || v.appraisalValue || v.lastPaymentYear) && (
                <span className="fact-meta">
                  {[
                    v.city,
                    v.appraisalValue && `Avalúo $${v.appraisalValue}`,
                    v.lastPaymentYear && `Matrícula pagada ${v.lastPaymentYear}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

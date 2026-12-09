-- Combustible que usa cada vehiculo (benzina o diesel), para estimar el gasto de combustible del Resumen. Los que ya existen quedan sin cargar.
CREATE TYPE "TipoCombustible" AS ENUM ('BENZINA', 'DIESEL');

ALTER TABLE "vehiculos" ADD COLUMN "combustible" "TipoCombustible";

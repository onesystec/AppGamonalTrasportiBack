-- Km que reclama el chofer por un servicio anulado o reprogramado despues de empezado: no cuentan hasta que se aprueban.
CREATE TYPE "KmReclamoEstado" AS ENUM ('POR_DECLARAR', 'POR_APROBAR', 'APROBADO', 'RECHAZADO');

ALTER TABLE "records" ADD COLUMN "kmReclamoEstado" "KmReclamoEstado",
ADD COLUMN "kmReclamo" JSONB;

CREATE INDEX "records_kmReclamoEstado_idx" ON "records"("kmReclamoEstado");

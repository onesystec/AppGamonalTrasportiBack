-- Historial de matriculas de cada servicio: con cual se retiro (al aceptar), con cual se entrego y las correcciones de la oficina.
CREATE TABLE "record_vehiculo_historial" (
  "id" TEXT NOT NULL,
  "recordId" TEXT NOT NULL,
  "evento" TEXT NOT NULL,
  "targa" TEXT NOT NULL,
  "modelo" TEXT,
  "driverNombre" TEXT NOT NULL,
  "autorNombre" TEXT,
  "fecha" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "record_vehiculo_historial_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "record_vehiculo_historial_recordId_fecha_idx" ON "record_vehiculo_historial"("recordId", "fecha");
ALTER TABLE "record_vehiculo_historial" ADD CONSTRAINT "record_vehiculo_historial_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

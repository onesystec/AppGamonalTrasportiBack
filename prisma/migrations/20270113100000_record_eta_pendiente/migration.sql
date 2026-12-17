-- La oficina puede crear un servicio sin ETA: "eta" guarda el final del dia y esto marca que todavia falta.
ALTER TABLE "records" ADD COLUMN "etaPendiente" BOOLEAN NOT NULL DEFAULT false;

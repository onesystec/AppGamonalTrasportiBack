-- Mercancia del servicio: peso, dimensiones y numero de bultos (columnas nuevas, opcionales).
ALTER TABLE "records" ADD COLUMN "mercePesoKg" DOUBLE PRECISION;
ALTER TABLE "records" ADD COLUMN "merceDimensiones" TEXT;
ALTER TABLE "records" ADD COLUMN "merceBultos" INTEGER;

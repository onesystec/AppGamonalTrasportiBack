-- Peajes por los que pasa cada servicio (del GPS o de la ruta planificada), para estimar el costo cuando no hay comprobantes.
ALTER TABLE "records" ADD COLUMN "peajesRuta" JSONB;

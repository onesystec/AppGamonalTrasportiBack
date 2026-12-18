-- Pedido del chofer de reprogramar/anular un servicio, pendiente de aprobacion del supervisor.
ALTER TABLE "records" ADD COLUMN "cierreSolicitado" JSONB;

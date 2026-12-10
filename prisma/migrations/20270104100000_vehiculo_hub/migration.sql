-- GMNL Logistic (el hub) pasa a ser la fuente principal de la flota.
-- hubId: id del vehiculo en el hub, para enlazar aunque cambie la matricula. Los vehiculos de antes quedan sin enlazar (null)
-- hasta la primera sincronizacion, que los enlaza por matricula.
-- archivado: el vehiculo ya no esta en la flota del hub. No se borra: sus servicios, km y costos siguen contando en las
-- estadisticas; solo deja de salir en las listas y para elegir en un servicio nuevo.
ALTER TABLE "vehiculos" ADD COLUMN "hubId" INTEGER;
ALTER TABLE "vehiculos" ADD COLUMN "archivado" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "vehiculos_hubId_key" ON "vehiculos"("hubId");

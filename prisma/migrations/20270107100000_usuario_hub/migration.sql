-- GMNL Logistic (el hub) pasa a ser la fuente principal del personal interno (choferes y oficina). Los usuarios Cliente siguen aqui.
-- hubId: id de la persona en el hub. Los usuarios de antes quedan sin enlazar (null) hasta la carga inicial.
-- hubClaveVersion: ultima version de la contrasena creada en GMNL que ya se aplico aqui (GMNL manda solo el hash bcrypt).
ALTER TABLE "users" ADD COLUMN "hubId" INTEGER;
ALTER TABLE "users" ADD COLUMN "hubClaveVersion" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "users_hubId_key" ON "users"("hubId");
-- Documentos que GMNL tiene y aqui no existian.
ALTER TYPE "TipoDocumento" ADD VALUE IF NOT EXISTS 'TESSERA_SANITARIA';
ALTER TYPE "TipoDocumento" ADD VALUE IF NOT EXISTS 'OTRO_DOCUMENTO';

-- Tipos de servicio (areas) cuyos registros puede ver una app conectada (App Piazza).
ALTER TABLE "collegamenti" ADD COLUMN "areasCondivise" TEXT[] DEFAULT ARRAY[]::TEXT[];

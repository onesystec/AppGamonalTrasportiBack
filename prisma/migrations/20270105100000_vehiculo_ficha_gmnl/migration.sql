-- Ficha del vehiculo que llega de GMNL Logistic (solo lectura aqui) y sus documentos extra.
ALTER TABLE "vehiculos"
  ADD COLUMN "marca" TEXT,
  ADD COLUMN "tipo" TEXT,
  ADD COLUMN "anio" INTEGER,
  ADD COLUMN "vin" TEXT,
  ADD COLUMN "codigo" TEXT,
  ADD COLUMN "notas" TEXT,
  ADD COLUMN "estadoNota" TEXT,
  ADD COLUMN "fechaCompra" DATE,
  ADD COLUMN "titular" TEXT,
  ADD COLUMN "companiaSeguro" TEXT,
  ADD COLUMN "estadoCobertura" TEXT,
  ADD COLUMN "bolloKey" TEXT,
  ADD COLUMN "bolloVence" DATE,
  ADD COLUMN "otroDocKey" TEXT,
  ADD COLUMN "otroDocVence" DATE;

-- AlterTable
ALTER TABLE "solicitudes_servicio" ADD COLUMN     "servicioRemoto" TEXT;

-- CreateTable
CREATE TABLE "pruebas_entrega" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "recibidoPor" TEXT,
    "motivo" TEXT,
    "firmaKey" TEXT,
    "enviadaAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pruebas_entrega_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pruebas_entrega_recordId_key" ON "pruebas_entrega"("recordId");

-- CreateIndex
CREATE INDEX "pruebas_entrega_enviadaAt_createdAt_idx" ON "pruebas_entrega"("enviadaAt", "createdAt");

-- AddForeignKey
ALTER TABLE "pruebas_entrega" ADD CONSTRAINT "pruebas_entrega_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;


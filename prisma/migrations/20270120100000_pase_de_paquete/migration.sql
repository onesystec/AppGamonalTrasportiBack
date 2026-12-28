-- AlterTable
ALTER TABLE "records" ADD COLUMN     "traspasoDesde" TEXT;

-- CreateTable
CREATE TABLE "pases_paquete" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "deId" TEXT NOT NULL,
    "paraId" TEXT,
    "codigo" TEXT NOT NULL,
    "lugar" TEXT NOT NULL,
    "expiraAt" TIMESTAMP(3) NOT NULL,
    "confirmadoAt" TIMESTAMP(3),
    "recibidoPorId" TEXT,
    "canceladoAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pases_paquete_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pases_paquete_codigo_idx" ON "pases_paquete"("codigo");

-- CreateIndex
CREATE INDEX "pases_paquete_recordId_idx" ON "pases_paquete"("recordId");

-- CreateIndex
CREATE INDEX "pases_paquete_paraId_idx" ON "pases_paquete"("paraId");

-- AddForeignKey
ALTER TABLE "pases_paquete" ADD CONSTRAINT "pases_paquete_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;


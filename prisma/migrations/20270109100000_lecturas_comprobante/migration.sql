-- CreateTable
CREATE TABLE "lecturas_comprobante" (
    "id" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "formato" TEXT NOT NULL DEFAULT 'GENERICO',
    "textoOcr" TEXT,
    "propuestaBot" JSONB,
    "propuestaIa" JSONB,
    "final" JSONB,
    "fuente" TEXT NOT NULL,
    "modelo" TEXT,
    "tokensEntrada" INTEGER NOT NULL DEFAULT 0,
    "tokensSalida" INTEGER NOT NULL DEFAULT 0,
    "costoUsd" DECIMAL(10,6) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmadoAt" TIMESTAMP(3),

    CONSTRAINT "lecturas_comprobante_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lecturas_comprobante_tipo_confirmadoAt_idx" ON "lecturas_comprobante"("tipo", "confirmadoAt");

-- CreateIndex
CREATE INDEX "lecturas_comprobante_userId_createdAt_idx" ON "lecturas_comprobante"("userId", "createdAt");

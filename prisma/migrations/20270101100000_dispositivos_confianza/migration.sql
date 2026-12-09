-- Acceso con huella / Face ID / PIN del dispositivo: un token por movil (solo su hash).
CREATE TABLE "dispositivos_confianza" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenAnteriorHash" TEXT,
    "rotadoEn" TIMESTAMP(3),
    "cargo" "Cargo" NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ultimoUso" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "revocadoEn" TIMESTAMP(3),

    CONSTRAINT "dispositivos_confianza_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "dispositivos_confianza_userId_idx" ON "dispositivos_confianza"("userId");

ALTER TABLE "dispositivos_confianza" ADD CONSTRAINT "dispositivos_confianza_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

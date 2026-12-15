-- La oficina envia la multa al chofer: desde enviadaChoferAt el chofer la ve en su app (con el PDF). null = no enviada.
ALTER TABLE "multas" ADD COLUMN "enviadaChoferAt" TIMESTAMP(3);

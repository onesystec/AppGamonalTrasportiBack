-- true cuando GMNL manda el odometro del vehiculo; si no, los km se siguen contando aqui (GPS o a mano).
ALTER TABLE "vehiculos" ADD COLUMN "kmGmnl" BOOLEAN NOT NULL DEFAULT false;

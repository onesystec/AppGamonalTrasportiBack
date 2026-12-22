ALTER TABLE "users" ADD COLUMN "clienteVehiculos" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "collegamenti" ADD COLUMN "vehiculosCondivisos" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Lo que se hubiera marcado con el interruptor general pasa a la lista de cada cliente.
UPDATE "users" SET "clienteVehiculos" = ARRAY(SELECT "id" FROM "vehiculos" WHERE "visibleCliente") WHERE "cargo" = 'CLIENTE';
UPDATE "collegamenti" SET "vehiculosCondivisos" = ARRAY(SELECT "id" FROM "vehiculos" WHERE "visibleCliente");

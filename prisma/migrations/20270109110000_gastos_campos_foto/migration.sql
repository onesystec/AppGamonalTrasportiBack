ALTER TABLE "mancato_pagamentos" ADD COLUMN "entrada" TEXT, ADD COLUMN "salida" TEXT;

ALTER TABLE "registros_combustible" ADD COLUMN "numero" TEXT, ADD COLUMN "litros" DECIMAL(10,3), ADD COLUMN "precioLitro" DECIMAL(10,3), ADD COLUMN "direccion" TEXT;

ALTER TABLE "otros_gastos" ADD COLUMN "hora" TEXT, ADD COLUMN "direccion" TEXT;

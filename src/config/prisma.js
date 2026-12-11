import { PrismaClient } from "@prisma/client";
import { noteRecordChange, recordChangeDays } from "../utils/recordChanges.js";
import { bumpCacheVersion } from "../utils/responseCache.js";
import { env } from "./env.js";

const base = new PrismaClient({
  log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
});

// Tablas de las que dependen las respuestas cacheadas (listado de servicios con su combustible). Los
// nombres de chofer/vehiculo/cliente tambien salen en ese listado, pero cambian poco (y esas tablas
// se escriben seguido por la ubicacion y el GPS), asi que quedan cubiertas solo por el TTL.
// AreaCEntry (el Area C pagada es gasto del Resumen) y Configuracion (precio del litro, importe del Area C) tambien: se escriben poco.
// CategoriaPagoChofer: lo que la oficina ajusta a mano en el calculo por categoria cambia lo que se paga (Pago a choferes, Resumen y dashboard).
const CACHE_MODELS = new Set(["Record", "RegistroCombustible", "MancatoPagamento", "Multa", "AreaCEntry", "Configuracion", "CategoriaPagoChofer"]);
const WRITE_OPERATIONS = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
]);

export const prisma = base.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const result = await query(args);
        if (CACHE_MODELS.has(model) && WRITE_OPERATIONS.has(operation)) {
          bumpCacheVersion();
          // Que dia de servicios cambio, para que las pantallas de Registros refresquen solo ese dia (ver utils/recordChanges.js).
          if (model === "Record") recordChangeDays(result, args, operation).forEach(noteRecordChange);
        }
        return result;
      },
    },
  },
});

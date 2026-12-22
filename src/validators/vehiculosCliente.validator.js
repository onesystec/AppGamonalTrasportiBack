import { z } from "zod";

export const vehiculosClienteSchema = z.object({ vehiculos: z.array(z.string().uuid("Id invalido")).max(1000) });
export const vehiculosClienteParamSchema = z.object({ id: z.string().uuid("Id invalido") });

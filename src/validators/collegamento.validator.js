import { z } from "zod";
import { AREA_KEYS } from "../constants/areas.js";

const id = z.string().trim().min(1).max(100);
const testo = (max) => z.string().trim().max(max);
const opz = (max) => testo(max).nullish();

export const idParamSchema = z.object({ id });
export const annulloParamSchema = z.object({ id, recordId: id });
export const fotoParamSchema = z.object({ id, registroId: id });

// Oficina (solo Owner, salvo "Reinvia")
export const accettaSchema = z.object({ clientId: id.nullish() });

// API publica (la llama la otra app One Driver). Mismo contrato que App Piazza: no se cambia la forma en que ella habla.
export const richiestaRemotaSchema = z.object({
  segreto: testo(20),
  idRemoto: id,
  url: z.string().url().max(300),
  nome: testo(200).min(1),
  partitaIva: opz(40),
  token: z.string().min(20).max(200),
});
export const servizioRemotoSchema = z
  .object({
    recordId: id,
    // Tipo de servicio si la otra app lo manda (DHL, AB Service, Extra Piazza); si no, se deduce del texto.
    tipo: opz(40),
    codigo: opz(100),
    cliente: opz(200),
    destinazione: testo(500).min(1),
    ritiro: opz(500),
    tappe: z.array(testo(500)).max(30).optional(),
    ciudad: opz(200),
    pais: opz(5),
    eta: z.coerce.date().nullish(),
    fechaServicio: z.coerce.date().nullish(),
    shipment: opz(100),
    orderNumero: opz(100),
    // Km planificados del servicio, tal cual los manda la otra app (en DHL y AB Service son los de ida del cliente): se muestran sin interpretar.
    km: z.number().nonnegative().max(100000).nullish(),
    pesoKg: z.number().nonnegative().max(100000).nullish(),
    dimensioni: opz(200),
    colli: z.number().int().nonnegative().max(100000).nullish(),
    mittente: opz(200),
    note: opz(4000),
    // Tipo de servicio como lo nombra la otra app ("DHL", "AB_SERVICE"...). Con "DHL" se pide el nombre de quien recibe al entregar.
    servicio: opz(100),
  })
  .refine((s) => s.eta || s.fechaServicio, { message: "Manca la data del servizio" });
// POST /vivo no lleva datos: el cuerpo es {} (lo que sobre se descarta).
export const vivoRemotoSchema = z.object({});
export const condivisioneSchema = z.object({ condividiServiziInCorso: z.boolean() });
export const annulloRemotoSchema = z.object({ motivo: opz(300) });

// Tipos de servicio (areas) que se comparten con una app conectada (solo Owner). [] = ninguno.
export const areeSchema = z.object({ areas: z.array(z.enum(AREA_KEYS)).max(AREA_KEYS.length) });
// POST /registri (la pide la otra app): mes opcional ("AAAA-MM"), pagina por cursor (id del ultimo registro recibido).
export const registriRemotiSchema = z.object({
  mese: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  cursor: id.optional(),
  limite: z.coerce.number().int().min(1).max(200).optional(),
});

// Antes de terminar un servicio el chofer tiene que haber confirmado el retiro con la foto de la bolla (ver confirmarRetiroForActor).
import { AppError } from "./AppError.js";
import { romeDay } from "./romeTime.js";

// Los servicios de dias anteriores se terminan sin ella: cuando se empezo a pedir ya habian entregado la bolla de retiro.
export const RETIRO_OBLIGATORIO_DESDE = "2026-12-17";

// Quien recibe el paquete de otro chofer (servicioOrigenId) no tiene bolla de retiro que fotografiar.
export const faltaRetiro = (record) =>
  !record.retiroConfirmadoAt &&
  !record.servicioOrigenId &&
  !record.servicioOrigen &&
  ["IN_SOSPESO", "IN_CONSEGNA"].includes(record.estado) &&
  romeDay(record.fechaServicio) >= RETIRO_OBLIGATORIO_DESDE;

export const assertRetiroConfirmado = (actor, records, actualId) => {
  if (actor.cargo !== "CHOFER") return;
  const falta = records.find((r) => r.driverId === actor.id && faltaRetiro(r));
  if (!falta) return;
  const cual = falta.id === actualId ? "" : ` de ${falta.codigo}, que va en este viaje`;
  throw new AppError(`Confirma primero el retiro${cual} con la foto de la bolla`, 409);
};

// La oficina ya no escribe la "Fecha retiro": la marca la confirmacion del chofer. Solo si llega antes de la ETA y en las 24 horas previas;
// una confirmacion tardia (al terminar) daria horas falsas.
const VENTANA_RETIRO_MS = 24 * 60 * 60 * 1000;
export const salidaAlConfirmar = (record, ahora) => {
  if (record.fechaRetiro || !record.eta) return {};
  const faltan = new Date(record.eta).getTime() - ahora.getTime();
  return faltan >= 0 && faltan <= VENTANA_RETIRO_MS ? { fechaRetiro: ahora, fechaServicio: ahora } : {};
};

// Para terminar el servicio tambien hace falta la foto de la bolla de entrega. Solo se le exige a quien lo maneja (la oficina que
// cierra por otro no la tiene) y, como el retiro, no a los servicios de dias anteriores a que empezara a pedirse.
export const BOLLA_ENTREGA_OBLIGATORIA_DESDE = "2026-12-30";

export const exigeBollaEntrega = (actor, record) =>
  Boolean(actor?.id) && record.driverId === actor.id && romeDay(record.fechaServicio) >= BOLLA_ENTREGA_OBLIGATORIA_DESDE;

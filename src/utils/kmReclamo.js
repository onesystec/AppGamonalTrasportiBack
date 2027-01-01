// Reglas de los km que reclama el chofer por un servicio anulado o reprogramado despues de empezado: no cuentan (ni pago ni horas)
// hasta que un Admin o Responsable los apruebe. Sin dependencias: lo usan las reglas de pago y los servicios.

export const PLAZO_DECLARAR_HORAS = 48;
export const ESTADOS_CORTADOS = ["ANNULLATO", "RISCHEDULATO"];
export const RECLAMO_SIN_APROBAR = ["POR_DECLARAR", "POR_APROBAR", "RECHAZADO"];
// Desde cuando un servicio cortado con 0 km no paga km (antes se pagaba la ruta guardada; lo anterior no se toca).
export const CERO_KM_DESDE = new Date("2027-01-01T00:00:00+01:00");

// Un servicio cortado (anulado o reprogramado) con km sin aprobar todavia no cuenta como trabajado.
export const reclamoSinAprobar = (record) =>
  ESTADOS_CORTADOS.includes(record?.estado) && RECLAMO_SIN_APROBAR.includes(record?.kmReclamoEstado);

const RECIENTE_MS = 7 * 24 * 60 * 60 * 1000;

// El servicio ya habia empezado (en camino, retirado, entregado o con la salida ya pasada) y es de los ultimos dias.
export const haEmpezado = (record, now = Date.now()) => {
  const salida = record.fechaRetiro ?? record.fechaServicio;
  if (salida && now - new Date(salida).getTime() > RECIENTE_MS) return false;
  if (["IN_CONSEGNA", "RITIRATO", "CONSEGNATO"].includes(record.estado) || record.retiroConfirmadoAt) return true;
  return Boolean(record.fechaRetiro) && new Date(record.fechaRetiro).getTime() <= now;
};

// Si al cortarse un servicio (record: como estaba ANTES) hay que pedirle al chofer que declare sus km. Los viajes compactos y los
// traspasos quedan fuera: sus km ya se reparten entre servicios y pedirlos de nuevo podria pagarlos dos veces.
export const debeAbrirReclamo = (record, now = Date.now()) =>
  Boolean(record?.driverId) &&
  !ESTADOS_CORTADOS.includes(record.estado) &&
  !record.compactadoId &&
  !record.servicioOrigenId &&
  !record.continuaciones?.length &&
  !record.kmReclamoEstado &&
  !record.anuladoAt &&
  !record.reprogramadoAt &&
  haEmpezado(record, now);

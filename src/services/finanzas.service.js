import { canManageFinance } from "../utils/financeAccess.js";
import { viajesAplican } from "../config/viajes.js";
import { cuentaComoHecho, tariffForDisplay, tariffForMonth } from "../config/payRates.js";
import {
  findCombustibleLite,
  findRecordsForFuelAudit,
  findRecordsDetailed,
  findRecordsLite,
} from "../models/finanzas.model.js";
import { combustibleAreaWhere, recordAreaKey, recordAreaWhere } from "../utils/areaAccess.js";
import { AppError } from "../utils/AppError.js";
import { countRecordsByHorasEstado } from "../models/record.model.js";
import { spedizzioneFilterForActor } from "./record.service.js";
import { countCombustibleByAsignacion } from "../models/combustible.model.js";
import { fuelNeedsAudit } from "../utils/fuelCost.js";
import { esFestivoIT } from "../utils/feriadosIt.js";
import { romeHHMM, romeDay, romeWeekdayShort } from "../utils/romeTime.js";
import { computeShiftHours, isDayTime, splitDayNightMinutes } from "../utils/workHours.js";
import { kmFacturables } from "../utils/kmFacturables.js";
import { cortadoConKm } from "../utils/workedRecords.js";
import { CERO_KM_DESDE, reclamoSinAprobar } from "../utils/kmReclamo.js";
import { withEffectiveTolls } from "../utils/tollCost.js";
import { attachPeajesEstimados } from "./peajesEstimados.service.js";
import { getMancatoStatsForActor } from "./mancato.service.js";
import { getMultaStatsForActor } from "./multa.service.js";
import { getApprovedPermisosForMonth, getAttendanceByDriver } from "./permiso.service.js";
import { ensureCircuitSafe } from "./rutaEstimada.service.js";
import { approvedByDriverForMonth, approvedListForMonth } from "./trabajoAdicional.service.js";
import { ensureKmhPago, kmhPagoFor, kmhPagoInfo, pagoAparteFor, VELOCIDADES_PAGO } from "./velocidadPago.service.js";
import { actorAreaKeys } from "../utils/areaAccess.js";
import { findEntriesInRange } from "../models/areaCEntry.model.js";
import { consumoMedioL100, estimarCombustible, getCostosEstimados } from "./costosEstimados.service.js";
import { calcularCategoriaPago, esNavettaWizz, repartirPorServicio, TARIFAS_CATEGORIA } from "../utils/categoriaPago.js";
import { getAjustesCategoriaDelMes } from "./categoriaPago.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_LABELS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const SERIES_MONTHS = 6;


const round2 = (value) => Math.round(value * 100) / 100;
const pctChange = (current, previous) =>
  previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

// "2026-10" -> primer dia del mes siguiente / n meses antes, siempre como "AAAA-MM".
const shiftMonth = (month, delta) => {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m - 1 + delta, 1)).toISOString().slice(0, 7);
};
const monthStartDate = (month) => new Date(`${month}-01T00:00:00.000Z`);
const monthLabel = (month) => `${MONTH_LABELS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

// Ventana de consulta con un dia de margen a cada lado: la zona horaria de Roma mueve el
// limite del mes unas horas y despues se filtra por el dia de Roma real.
const windowFor = (firstMonth, lastMonth) => ({
  from: new Date(monthStartDate(firstMonth).getTime() - DAY_MS),
  to: new Date(monthStartDate(shiftMonth(lastMonth, 1)).getTime() + DAY_MS),
});

const resolveMonth = (month) => month ?? romeDay().slice(0, 7);

// En el mes en curso se compara contra el mismo tramo del mes anterior (si no, a mitad de
// mes siempre parece que se gasta menos); en un mes cerrado, contra el mes anterior entero.
const comparisonLimitDay = (month) => (month === romeDay().slice(0, 7) ? Number(romeDay().slice(8, 10)) : 31);

// ---------------------------------------------------------------- pago a choferes

const numberOr0 = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

// Servicio que cambio de manos (traspaso entre choferes): el que entrego su paquete a otro chofer o el que lo recibio.
// Sus km planificados o los de su ruta son los del servicio ENTERO (por ejemplo Milano - Napoli), no los que
// hizo cada chofer.
const enTraspaso = (record) =>
  viajesAplican(record.fechaServicio) && (Boolean(record.servicioOrigenId) || (record._count?.continuaciones ?? 0) > 0);

const ROME_WEEKDAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const romeWeekday = (date) =>
  ROME_WEEKDAYS[romeWeekdayShort(date)];

// Redondea al multiplo mas cercano (0 = no redondea).
const roundTo = (value, step) => (step > 0 ? Math.round(value / step) * step : value);

// Un circuito con muchos mas km que los planificados casi siempre es una parada mal ubicada (un nombre o un cliente leido como lugar...), no un
// viaje real: se avisa a la oficina para que lo revise antes de pagar. No cambia el importe.
const KM_DUDOSO_RATIO = 2.5;
const KM_DUDOSO_DIF_MIN = 80;

// Servicio de noche: sale fuera de la banda de dia, o la mayor parte de su duracion cae en la noche. El fin es el declarado por el
// chofer; sin el, la salida mas la duracion del circuito/ruta (un servicio sin duracion conocida solo cuenta por su hora de salida).
const esServicioNocturno = (record, salida, banda, rutaMin) => {
  if (!isDayTime(romeHHMM(salida), banda)) return true;
  const startMs = new Date(salida).getTime();
  const finMs = record.horaFinReal ? new Date(record.horaFinReal).getTime() : null;
  const durMin = finMs && finMs > startMs ? (finMs - startMs) / 60000 : numberOr0(rutaMin) || numberOr0(record.circuitoMin) || numberOr0(record.rutaDuracionMin);
  if (!(durMin > 0)) return false;
  const { diaMin, nocheMin } = splitDayNightMinutes(startMs, startMs + durMin * 60000);
  return nocheMin > diaMin;
};

// Pago de UN servicio, con la tarifa vigente el mes en que se hizo (config/payRates.js).
//  - Con horas APROBADAS por el responsable se paga por hora, de dia o de noche; sin horas aprobadas
//    (no las cargo, estan pendientes o fueron devueltas) se paga por distancia: cada bloque de km (85)
//    vale lo de una hora, de dia o de noche segun la hora de salida.
//  - La espera solo se suma con horas aprobadas.
//  - Reperibilidad: si el servicio es fuera del horario laboral (sale en fin de semana o festivo, o es de noche) se suma
//    un solo extra, con cualquiera de las dos modalidades.
// Distancia: la que reporto el chofer si la cargo, si no la del servicio y, de ultima, la de la ruta.
export const computeServicePay = (record, { kmViaje = null, viajeMin = 0, viajeSinCircuito = false, kmFijado = false } = {}) => {
  const month = romeDay(record.fechaServicio).slice(0, 7);
  const tariff = tariffForMonth(month);
  // Con pago por km (tarifa desde 2026-10) no hay horas declaradas ni aprobacion: siempre se paga por distancia y la espera
  // declarada cuenta tal cual (la oficina puede corregirla).
  const porKm = Boolean(tariff.pagoPorKm);
  // Km/h con los que se pasan los km a horas de manejo: el que la oficina eligio para este chofer (85, 90 o 95), si no el de la tarifa.
  const kmBloque = (porKm ? kmhPagoFor(record.driverId, month) : null) ?? tariff.kmBloque;
  const aprobadas = porKm || record.horasEstado === "APROBADAS";
  // Km planificados: se pagan los que cargo el responsable/admin, y los km del circuito que haga falta (traspasos, viajes, sin planificados) son los del circuito
  // estandar (con peajes). El TIEMPO de ruta de los servicios cortos, en cambio, es el del circuito segun lo que declaro el chofer: quien vuelve "sin peaje"
  // tarda mas y se le paga ese tiempo.
  const kmPlanificado = porKm && Boolean(tariff.pagoKmPlanificado);
  // La espera solo suma con la aprobacion de un responsable, y la salida (dia/noche, reperibilidad) es la planificada por la oficina.
  const esperaAprobada = porKm && Boolean(tariff.esperaAprobada);
  const salidaPlanificada = porKm && Boolean(tariff.salidaPlanificada);
  const circuitoKmPago = numberOr0(kmPlanificado ? (record.circuitoKmBase ?? record.circuitoKm) : record.circuitoKm);
  const circuitoMinPago = numberOr0(record.circuitoMin);

  // Las horas de dia/noche salen del inicio y fin declarados con la banda de ESTA tarifa (si estan);
  // si no, se usan las guardadas al cargar la jornada.
  let horasDia = numberOr0(record.horasDia);
  let horasNoche = numberOr0(record.horasNoche);
  let esperaBruta = numberOr0(record.tiempoEspera);
  if (tariff.jornadaDesdeInicioFin && !salidaPlanificada && record.horaInicioReal && record.horaFinReal) {
    const shift = computeShiftHours({
      inicio: record.horaInicioReal,
      fin: record.horaFinReal,
      esperaMin: Math.round(esperaBruta * 60),
      pausaMin: record.pausaMin ?? 0,
    });
    if (!shift.error) {
      horasDia = shift.horasDia;
      horasNoche = shift.horasNoche;
      esperaBruta = shift.tiempoEspera;
    }
  }
  horasDia = roundTo(horasDia, tariff.redondeoHoras);
  horasNoche = roundTo(horasNoche, tariff.redondeoHoras);
  const horas = horasDia + horasNoche;
  const esperaCuenta = esperaAprobada ? record.horasEstado === "APROBADAS" : aprobadas;
  const esperaHoras = esperaCuenta ? roundTo(esperaBruta, tariff.redondeoHoras) : 0;
  // Espera declarada que todavia espera la aprobacion de un responsable (no suma al pago).
  const esperaPendienteHoras = esperaAprobada && !esperaCuenta ? roundTo(esperaBruta, tariff.redondeoHoras) : 0;

  // Hora de salida del servicio: la jornada real si existe, si no la que cargo la oficina.
  const salida = salidaPlanificada ? (record.fechaRetiro ?? record.fechaServicio) : (record.horaInicioReal ?? record.fechaRetiro ?? record.fechaServicio);

  let modo = "HORAS";
  let km = null;
  let kmFuente = null;
  let franja = null;
  let rutaMin = 0;
  let tiempoRuta = false;
  let pagoBase;
  if (!porKm && aprobadas && horas > 0) {
    pagoBase = horasDia * tariff.horaDiaEur + horasNoche * tariff.horaNocheEur;
  } else {
    modo = "KM";
    if (kmViaje != null && kmViaje > 0) {
      // Servicio principal de un viaje compacto: los km de todo el viaje, pagados una sola vez. Si la oficina fijo los km a pagar, esos.
      km = kmViaje;
      kmFuente = kmFijado ? "FIJADO" : "VIAJE";
      rutaMin = numberOr0(viajeMin);
    } else if (numberOr0(record.kmPago?.km) > 0) {
      // Km fijados por la oficina para este servicio: mandan sobre el circuito y los km planificados o reales.
      km = record.kmPago.km;
      kmFuente = "FIJADO";
      rutaMin = 0;
    } else if (viajeSinCircuito) {
      // Viaje compacto sin circuito calculado: no se paga la suma de sus servicios por separado (contaria varias vueltas al
      // lugar de espera). Queda en 0, marcado para revisar, hasta que el circuito del viaje se calcule.
      km = 0;
      kmFuente = "VIAJE_SIN_CIRCUITO";
    } else if (cortadoConKm(record) && !(kmFacturables(record) > 0) && new Date(record.reprogramadoAt ?? record.anuladoAt) >= CERO_KM_DESDE) {
      // Cortado sin km (por ejemplo solo se aprobo la espera): no se paga la ruta guardada, que no se hizo.
      km = 0;
      kmFuente = "SIN_DATO";
    } else if (!kmPlanificado && numberOr0(record.kilometrosReales) > 0) {
      km = record.kilometrosReales;
      kmFuente = "REAL";
    } else if (enTraspaso(record) && !(porKm && !cortadoConKm(record) && circuitoKmPago > 0)) {
      // Sin horas aprobadas ni sus km reales no se sabe cuanto manejo cada uno: no se paga por los km del
      // servicio entero. En cuanto cargue sus horas o sus km reales, se calcula solo.
      km = 0;
      kmFuente = "TRASPASO_SIN_KM";
    } else if (kmPlanificado && !enTraspaso(record) && kmFacturables(record) > 0) {
      // Pago por km planificados: los que cargo el responsable o admin (DHL y AB x2). Para la regla de los servicios cortos se usa el tiempo del
      // circuito estandar; un servicio reprogramado paga solo lo que se hizo (sus km), sin tiempo de circuito.
      km = kmFacturables(record);
      kmFuente = "PLANIFICADO";
      rutaMin = cortadoConKm(record) ? 0 : circuitoMinPago;
    } else if (porKm && !cortadoConKm(record) && circuitoKmPago > 0) {
      // Pago por km: se paga el circuito completo del sistema (lugar de espera, retiro, entrega y vuelta). Un servicio
      // reprogramado por la oficina no: solo se paga lo que se hizo hasta ahi (sus km, no el circuito entero). Con km planificados
      // esto solo pasa en traspasos (cada chofer hace un tramo) o si el servicio no trae km planificados.
      km = circuitoKmPago;
      kmFuente = "CIRCUITO";
      rutaMin = circuitoMinPago;
    } else if (kmFacturables(record) > 0) {
      // Km planificados: en DHL y AB Service los del cliente son de ida, se cuentan x2.
      km = kmFacturables(record);
      kmFuente = "SERVICIO";
    } else if (numberOr0(record.rutaDistanciaKm) > 0) {
      km = record.rutaDistanciaKm;
      kmFuente = "RUTA";
    } else {
      km = 0;
      kmFuente = "SIN_DATO";
    }
    franja = isDayTime(romeHHMM(salida), tariff.banda) ? "DIA" : "NOCHE";
    // Servicio corto con circuito: se paga el tiempo de ruta (ida + vuelta) y no km / 85.
    tiempoRuta = Boolean(tariff.tiempoRutaHastaKm) && rutaMin > 0 && km > 0 && km < tariff.tiempoRutaHastaKm;
    pagoBase = tiempoRuta
      ? (rutaMin / 60) * (franja === "DIA" ? tariff.horaDiaEur : tariff.horaNocheEur)
      : (km / kmBloque) * (franja === "DIA" ? tariff.kmBloqueDiaEur : tariff.kmBloqueNocheEur);
  }
  // Horas de manejo equivalentes a los km (km / 85 km/h): lo que se muestra a la oficina cuando se paga por distancia.
  const horasManejo = modo === "KM" && km > 0 ? (tiempoRuta ? rutaMin / 60 : km / kmBloque) : 0;
  const pagoEspera = esperaHoras * tariff.esperaHoraEur;

  let reperibilidad = null;
  let pagoReperibilidad = 0;
  if (tariff.reperibilidad) {
    const day = romeDay(new Date(salida));
    if (tariff.reperibilidad.festivosCuentan && esFestivoIT(day)) reperibilidad = "FESTIVO";
    else if (!tariff.reperibilidad.diasLaborales.includes(romeWeekday(salida))) reperibilidad = "FIN_DE_SEMANA";
    else if (tariff.reperibilidad.nocheCuenta && esServicioNocturno(salidaPlanificada ? { ...record, horaFinReal: null } : record, salida, tariff.banda, rutaMin)) reperibilidad = "NOCHE";
    if (reperibilidad) pagoReperibilidad = tariff.reperibilidad.extraEur;
  }

  const kmPlan = modo === "KM" ? numberOr0(kmFacturables(record)) : 0;
  const kmDudoso =
    modo === "KM" && kmFuente === "CIRCUITO" && kmPlan > 0 && km > kmPlan * KM_DUDOSO_RATIO && km - kmPlan > KM_DUDOSO_DIF_MIN;

  return {
    modo,
    franja,
    horasEstado: record.horasEstado ?? null,
    horas: round2(modo === "HORAS" ? horas : 0),
    horasDia: round2(modo === "HORAS" ? horasDia : 0),
    horasNoche: round2(modo === "HORAS" ? horasNoche : 0),
    km: km == null ? null : round2(km),
    kmPlan: round2(kmPlan),
    kmDudoso,
    // Servicio fuera del horario laboral (noche, fin de semana o festivo): es lo que va "aparte del basico" en los choferes con el pago aparte activado.
    fueraHorario: reperibilidad !== null,
    horasManejo: round2(horasManejo),
    // Las horas de manejo "reales": los km que se pagan / km por hora, sin el tiempo de ruta de los servicios cortos (el calculo antiguo lo usaba).
    horasManejoKm: round2(modo === "KM" && km > 0 ? km / kmBloque : 0),
    tiempoRuta,
    kmFuente,
    esperaHoras: round2(esperaHoras),
    esperaPendienteHoras: round2(esperaPendienteHoras),
    reperibilidad,
    pagoBase: round2(pagoBase),
    pagoEspera: round2(pagoEspera),
    pagoReperibilidad: round2(pagoReperibilidad),
    total: round2(pagoBase + pagoEspera + pagoReperibilidad),
  };
};

// Pago que tendria un servicio si sus horas actuales se aprobaran tal cual (para mostrarle al
// responsable el efecto de aprobar, y al chofer una estimacion mientras espera).
export const computePayIfApproved = (record) =>
  computeServicePay({ ...record, horasEstado: "APROBADAS" });

// Un servicio reprogramado por la oficina (reprogramadoAt) o anulado con km (anuladoAt) se paga por lo que el chofer hizo hasta ahi.
const isPayable = (record) =>
  !reclamoSinAprobar(record) &&
  (cuentaComoHecho(record) ||
    (record.estado === "RISCHEDULATO" && Boolean(record.reprogramadoAt)) ||
    (record.estado === "ANNULLATO" && Boolean(record.anuladoAt)));

// ---------------------------------------------------------------- viajes compactados
// Varios servicios de un chofer en un solo viaje se pagan UNA vez, como un solo servicio: el principal (el de
// menor orden) lleva la jornada de todo el viaje y los km sumados; los demas quedan incluidos (pago 0). Asi una
// jornada, una reperibilidad y una espera no se pagan por cada servicio del viaje.
// La continuacion de un traspaso (servicio recibido de otro chofer) copia la ruta del servicio original: esos km
// no son los que hace quien la recibe, asi que solo cuentan si el servicio trae los suyos.
const kmOfRecord = (r) =>
  enTraspaso(r)
    ? numberOr0(r.kilometrosReales)
    : numberOr0(r.kilometrosReales) || kmFacturables(r) || numberOr0(r.rutaDistanciaKm);

export const buildViajeContext = (records) => {
  const byGroup = new Map();
  for (const r of records) {
    if (!r.compactadoId || !viajesAplican(r.fechaServicio)) continue;
    if (!byGroup.has(r.compactadoId)) byGroup.set(r.compactadoId, []);
    byGroup.get(r.compactadoId).push(r);
  }
  const ctx = new Map();
  for (const members of byGroup.values()) {
    const payable = members.filter(isPayable).sort((a, b) => (a.compactadoOrden ?? 0) - (b.compactadoOrden ?? 0));
    const principal = payable[0];
    if (!principal) continue;
    // Los km del viaje son la suma de lo que hizo cada servicio (el chofer anota el total y se reparte entre ellos).
    // Un viaje anterior al reparto lleva el total entero en el principal y nada en los demas.
    const sinReparto = !principal.kmReparto && members.every((m) => m.id === principal.id || m.kilometrosReales == null);
    // Con km planificados no cuentan los km que anote el chofer: se paga el circuito estandar del viaje.
    const tarifaViaje = tariffForMonth(romeDay(principal.fechaServicio).slice(0, 7));
    const planificado = Boolean(tarifaViaje.pagoPorKm && tarifaViaje.pagoKmPlanificado);
    const conReales = !planificado && members.some((m) => typeof m.kilometrosReales === "number");
    const circuitoKmDe = (m) => numberOr0(planificado ? (m?.circuitoKmBase ?? m?.circuitoKm) : m?.circuitoKm);
    const circuitoMinDe = (m) => numberOr0(m?.circuitoMin);
    // Con pago por km, el circuito de todo el viaje (guardado en el principal) es lo que se paga si nadie anoto km reales.
    const porKmViaje = tariffForMonth(romeDay(principal.fechaServicio).slice(0, 7)).pagoPorKm;
    // El circuito del viaje se guarda en el primer servicio del viaje (por orden); si el principal es otro, se lee de ahi.
    const holder = [...members].sort((a, b) => (a.compactadoOrden ?? 0) - (b.compactadoOrden ?? 0))[0];
    const circuitoViaje = !conReales && porKmViaje ? circuitoKmDe(principal) || circuitoKmDe(holder) : 0;
    const sinCircuito = porKmViaje && !conReales && circuitoViaje === 0;
    // Km a pagar fijados por la oficina (van en el primer servicio del viaje): mandan sobre el circuito y los km reales.
    const fijado = numberOr0(members.find((m) => numberOr0(m.kmPago?.km) > 0)?.kmPago?.km);
    const km =
      fijado > 0
        ? fijado
        : circuitoViaje > 0
        ? circuitoViaje
        : sinReparto && numberOr0(principal.kilometrosReales) > 0
          ? principal.kilometrosReales
          : members.reduce((sum, m) => sum + (typeof m.kilometrosReales === "number" ? m.kilometrosReales : kmOfRecord(m)), 0);
    ctx.set(principal.compactadoId, {
      principalId: principal.id,
      principalCodigo: principal.codigo,
      principalHorasEstado: principal.horasEstado ?? null,
      km: fijado > 0 ? fijado : sinCircuito ? 0 : km,
      fijado: fijado > 0,
      min: fijado > 0 ? 0 : circuitoViaje > 0 ? circuitoMinDe(circuitoKmDe(principal) ? principal : holder) : 0,
      sinCircuito: fijado > 0 ? false : sinCircuito,
      holderId: holder?.id ?? principal.id,
      servicios: members.length,
    });
  }
  return ctx;
};

const includedPay = (record, viaje) => ({
  modo: "VIAJE",
  franja: null,
  horasEstado: null,
  horas: 0,
  horasDia: 0,
  horasNoche: 0,
  km: null,
  kmFuente: null,
  esperaHoras: 0,
  esperaPendienteHoras: 0,
  reperibilidad: null,
  fueraHorario: false,
  pagoBase: 0,
  pagoEspera: 0,
  pagoReperibilidad: 0,
  total: 0,
  incluidoEnViaje: true,
  viajeCodigo: viaje.principalCodigo,
  // Las horas del viaje viven en el servicio principal: su id y el estado de esas horas.
  viajeId: viaje.principalId,
  viajeHorasEstado: viaje.principalHorasEstado,
});

// Pago de un servicio teniendo en cuenta su viaje compacto (si lo tiene).
export const payOf = (record, ctx) => {
  const viaje = record.compactadoId ? ctx?.get(record.compactadoId) : null;
  if (!viaje) return computeServicePay(record);
  if (record.id !== viaje.principalId) return includedPay(record, viaje);
  return { ...computeServicePay(record, { kmViaje: viaje.km, viajeMin: viaje.min, viajeSinCircuito: viaje.sinCircuito, kmFijado: viaje.fijado }), viajeServicios: viaje.servicios };
};

// Desde que se paga por categoria, las horas de manejo que se muestran son las de los km (km / km por hora), no el tiempo de ruta del calculo antiguo.
// El pago antiguo sigue usando su propio calculo (por eso se pasa una copia y no se toca el original).
const conHorasDeManejo = (pay, tarifa) =>
  tarifa.pagoPorCategoria && pay.modo === "KM" && pay.horasManejoKm != null ? { ...pay, horasManejo: pay.horasManejoKm, tiempoRuta: false } : pay;

const emptyPay = () => ({ total: 0, base: 0, espera: 0, reperibilidad: 0, salidas: 0, salidasNoche: 0, kmDudosos: 0, servicios: 0, choferes: new Set() });
const addPay = (acc, record, pay) => {
  acc.total += pay.total;
  acc.base += pay.pagoBase;
  acc.espera += pay.pagoEspera;
  acc.reperibilidad += pay.pagoReperibilidad;
  if (pay.reperibilidad) acc.salidas += 1;
  if (pay.reperibilidad === "NOCHE") acc.salidasNoche += 1;
  if (pay.kmDudoso) acc.kmDudosos += 1;
  acc.servicios += 1;
  acc.choferes.add(record.driverId);
};
const finishPay = (acc) => ({
  total: round2(acc.total),
  base: round2(acc.base),
  espera: round2(acc.espera),
  reperibilidad: round2(acc.reperibilidad),
  salidasReperibilidad: acc.salidas,
  salidasNoche: acc.salidasNoche,
  serviciosKmRevisar: acc.kmDudosos,
  servicios: acc.servicios,
  choferes: acc.choferes.size,
});

// ---------------------------------------------------------------- pago por categoria (desde Octubre 2026)
// Con la tarifa pagoPorCategoria, lo que se paga a cada chofer en el mes es su calculo por categoria (utils/categoriaPago.js) y no la suma del pago de cada
// servicio. Para que todo lo que trabaja por servicio (dashboard, reportes, Pago a choferes) sume lo mismo, el resultado del chofer se reparte entre sus servicios
// (repartirPorServicio). El pago antiguo de cada servicio (payOf) sigue calculandose solo como referencia.
// records: TODOS los servicios pagables del mes (de todas las areas: el pago del chofer depende de todo su mes); viajes: su contexto de viajes compactados.
const pagoCategoriaDelMes = async (month, records, viajes) => {
  const choferes = new Map();
  for (const r of records) {
    const pay = payOf(r, viajes);
    const c = choferes.get(r.driverId) ?? { km: 0, salidas: 0, esperaHoras: 0, navettas: 0, kmNavettas: 0, servicios: [] };
    const kmServicio = pay.modo === "KM" ? (pay.km ?? 0) : 0;
    const navette = esNavettaWizz(r.client?.nombre);
    c.km += kmServicio;
    c.esperaHoras += pay.esperaHoras ?? 0;
    if (pay.reperibilidad) c.salidas += 1;
    if (navette) {
      c.navettas += 1;
      c.kmNavettas += Number(pay.km) || 0;
    }
    c.servicios.push({ id: r.id, km: kmServicio, navette, reperibilidad: Boolean(pay.reperibilidad), esperaHoras: pay.esperaHoras ?? 0, enViaje: Boolean(pay.incluidoEnViaje) });
    choferes.set(r.driverId, c);
  }
  const ids = [...choferes.keys()].filter(Boolean);
  const [asistencia, ajustes] = await Promise.all([getAttendanceByDriver(ids, month), getAjustesCategoriaDelMes(month)]);
  const porChofer = new Map();
  const porServicio = new Map();
  for (const [driverId, c] of choferes) {
    // Los mismos numeros que ve la oficina en Pago a choferes (km y espera redondeados a 2 decimales).
    const calc = calcularCategoriaPago(
      { km: round2(c.km), salidas: c.salidas, esperaHoras: round2(c.esperaHoras), navettas: c.navettas, kmNavettas: c.kmNavettas, asistencia: asistencia.get(driverId) ?? null },
      ajustes.get(driverId) ?? {}
    );
    porChofer.set(driverId, calc);
    for (const [id, parte] of repartirPorServicio(calc, c.servicios)) porServicio.set(id, parte);
  }
  return { porChofer, porServicio };
};

// El pago de un servicio con lo que le toca del pago por categoria de su chofer; el antiguo queda en los campos "...Antiguo".
const conCategoria = (pay, parte) => ({
  ...pay,
  pagoBase: parte.base,
  pagoEspera: parte.espera,
  pagoReperibilidad: parte.reperibilidad,
  total: parte.total,
  totalAntiguo: pay.total,
  pagoBaseAntiguo: pay.pagoBase,
  pagoEsperaAntiguo: pay.pagoEspera,
  pagoReperibilidadAntiguo: pay.pagoReperibilidad,
  pagoPorCategoria: true,
});

// Servicios pagables de un mes de TODAS las areas (para calcular el pago por categoria cuando el actor solo ve algunas): { records, viajes }.
const serviciosDelMesTodasAreas = async (month, driverId) => {
  const { from, to } = windowFor(month, month);
  const rows = await findRecordsDetailed({ from, to, driverId });
  const records = rows.filter((r) => monthOfRecord(r) === month && isPayable(r));
  return { records, viajes: buildViajeContext(records) };
};

// ---------------------------------------------------------------- gastos de servicios

// Gastos que se cargan en el formulario del servicio. "Espera" (costoEspera) no entra: es
// lo que se le cobra al cliente por la espera, no un gasto. El combustible tampoco: se toma
// de Registro Combustible (los comprobantes), para no contarlo dos veces.
export const GASTO_CONCEPTOS = [
  { key: "peajes", label: "Peajes", color: "#2f8dff" },
  { key: "areaC", label: "Area C", color: "#ff8a1a" },
  { key: "costoTraforoFrejusBrennero", label: "Traforo Frejus/Brennero", color: "#a78bfa" },
  { key: "vignetta", label: "Vignetta", color: "#22d3ee" },
  { key: "costoHotel", label: "Hotel", color: "#ff3b57" },
  { key: "costoOtros", label: "Otros", color: "#8ea3c9" },
];

const recordGastos = (record) =>
  GASTO_CONCEPTOS.map((c) => ({ key: c.key, amount: numberOr0(record[c.key]) }));
const recordGastosTotal = (record) => recordGastos(record).reduce((sum, g) => sum + g.amount, 0);

const groupByConcepto = (records) =>
  GASTO_CONCEPTOS.map((c) => {
    const withAmount = records.filter((r) => numberOr0(r[c.key]) > 0);
    return {
      key: c.key,
      label: c.label,
      color: c.color,
      count: withAmount.length,
      total: round2(withAmount.reduce((sum, r) => sum + r[c.key], 0)),
    };
  })
    .filter((c) => c.count > 0)
    .sort((a, b) => b.total - a.total);

// ---------------------------------------------------------------- combustible a auditar

const fuelAuditItem = (r) => {
  const comprobantes = r.combustibles.reduce((sum, c) => sum + Number(c.monto), 0);
  return {
    id: r.id,
    codigo: r.codigo,
    fecha: r.fechaServicio,
    cliente: r.client?.nombre ?? null,
    destinazione: r.destinazione,
    driver: r.driver ? `${r.driver.nombre} ${r.driver.apellido}` : null,
    manual: round2(r.costoCombustible),
    comprobantes: round2(comprobantes),
    cargas: r.combustibles.length,
  };
};

// Servicios cuyo combustible a mano es casi el doble (o mas) de lo que suman sus comprobantes.
const loadFuelToAudit = async ({ from, to }, areaWhere) => {
  const rows = await findRecordsForFuelAudit({ from, to, areaWhere });
  return rows
    .filter((r) =>
      fuelNeedsAudit({
        manual: r.costoCombustible,
        receiptsTotal: r.combustibles.reduce((sum, c) => sum + Number(c.monto), 0),
        receiptsCount: r.combustibles.length,
      })
    )
    .map(fuelAuditItem);
};

// ---------------------------------------------------------------- resumen

const monthOfRecord = (record) => romeDay(record.fechaServicio).slice(0, 7);

export const getFinanzasResumenForActor = async (actor, query) => {
  await ensureKmhPago();
  const privileged = canManageFinance(actor);
  const month = resolveMonth(query.month);
  const firstMonth = shiftMonth(month, -(SERIES_MONTHS - 1));
  const { from, to } = windowFor(firstMonth, month);
  const driverId = privileged ? undefined : actor.id;
  // Un Responsable solo ve los costos de las areas que tiene marcadas.
  const recordArea = recordAreaWhere(actor);
  const fuelArea = combustibleAreaWhere(actor);

  const [rawRecords, fuel, mancato, multas, fuelAsignaciones, fuelToAudit, horasPorAprobar] = await Promise.all([
    findRecordsLite({ from, to, driverId, areaWhere: recordArea }),
    findCombustibleLite({
      from: monthStartDate(firstMonth),
      to: new Date(monthStartDate(shiftMonth(month, 1)).getTime() - DAY_MS),
      driverId,
      areaWhere: fuelArea,
    }),
    getMancatoStatsForActor(actor, {}),
    getMultaStatsForActor(actor, {}),
    // Cargas esperando servicio: sin rango de fechas, no vencen.
    countCombustibleByAsignacion(privileged ? { ...(fuelArea ?? {}) } : { driverId: actor.id }),
    privileged ? loadFuelToAudit({ from, to }, recordArea) : Promise.resolve([]),
    // Horas enviadas por los choferes que esperan aprobacion (sin rango de fechas: no vencen).
    privileged ? countRecordsByHorasEstado({ estado: "PENDIENTE", spedizzioneFilter: spedizzioneFilterForActor(actor) }) : Promise.resolve(0),
  ]);

  const records = (await attachPeajesEstimados(rawRecords)).map(withEffectiveTolls);

  const limitDay = comparisonLimitDay(month);
  const prevMonth = shiftMonth(month, -1);
  const dayOfMonth = (iso) => Number(iso.slice(8, 10));

  const buckets = new Map();
  for (let i = 0; i < SERIES_MONTHS; i += 1) {
    buckets.set(shiftMonth(firstMonth, i), {
      combustible: 0,
      combustibleEstimado: 0,
      gastos: 0,
      pago: emptyPay(),
      gastosRecords: [],
    });
  }
  const prevSame = { combustible: 0, gastos: 0, pago: emptyPay() };

  const viajes = buildViajeContext(records);

  // Los meses desde Octubre 2026 se pagan por categoria (ver pagoCategoriaDelMes): el pago a choferes de esos meses es el del calculo por categoria, repartido por
  // servicio. Solo la oficina ve importes; un Responsable con areas limitadas calcula con todas las areas y suma luego solo lo suyo.
  const categoriaMeses = new Map();
  const mesesCategoria = privileged ? [...buckets.keys()].filter((key) => tariffForMonth(key).pagoPorCategoria) : [];
  if (mesesCategoria.length) {
    const todas = recordArea === undefined ? { records, viajes } : await findRecordsLite({ from, to }).then((rows) => ({ records: rows, viajes: buildViajeContext(rows) }));
    for (const key of mesesCategoria) {
      const delMes = todas.records.filter((r) => romeDay(r.fechaServicio).startsWith(key) && isPayable(r));
      categoriaMeses.set(key, await pagoCategoriaDelMes(key, delMes, todas.viajes));
    }
  }
  const pagoDe = (r, key) => {
    const pay = payOf(r, viajes);
    const parte = categoriaMeses.get(key)?.porServicio.get(r.id);
    return parte ? conCategoria(pay, parte) : pay;
  };
  for (const r of records) {
    const day = romeDay(r.fechaServicio);
    const bucket = buckets.get(day.slice(0, 7));
    if (!bucket) continue;
    const gastosTotal = recordGastosTotal(r);
    bucket.gastos += gastosTotal;
    if (gastosTotal > 0) bucket.gastosRecords.push(r);
    // Combustible cargado a mano en un servicio SIN comprobantes: cuenta como estimado (si tiene
    // comprobantes, el gasto real ya esta en las cargas y esto no se suma otra vez). Es dato
    // economico del servicio: el chofer no lo ve.
    const estimado = privileged && r.combustibles.length === 0 ? numberOr0(r.costoCombustible) : 0;
    bucket.combustibleEstimado += estimado;
    if (day.startsWith(prevMonth) && dayOfMonth(day) <= limitDay) prevSame.combustible += estimado;
    if (isPayable(r)) addPay(bucket.pago, r, pagoDe(r, day.slice(0, 7)));
    if (day.startsWith(prevMonth) && dayOfMonth(day) <= limitDay) {
      prevSame.gastos += gastosTotal;
      if (isPayable(r)) addPay(prevSame.pago, r, pagoDe(r, prevMonth));
    }
  }
  for (const f of fuel) {
    const day = f.fecha.toISOString().slice(0, 10);
    const bucket = buckets.get(day.slice(0, 7));
    if (!bucket) continue;
    bucket.combustible += Number(f.monto);
    if (day.startsWith(prevMonth) && dayOfMonth(day) <= limitDay) prevSame.combustible += Number(f.monto);
  }

  // Trabajos adicionales aprobados: tambien son pago a choferes (igual que en Pago a choferes: sus horas de dia y de noche a la tarifa del mes).
  const areasAdicionales = privileged ? actorAreaKeys(actor) ?? undefined : undefined;
  await Promise.all(
    [...buckets.entries()].map(async ([key, b]) => {
      const tarifa = tariffForMonth(key);
      const porChofer = await approvedByDriverForMonth(key, { driverId, areaKeys: areasAdicionales });
      for (const a of porChofer.values()) {
        const pago = a.horasDia * tarifa.horaDiaEur + a.horasNoche * tarifa.horaNocheEur;
        b.pago.total += pago;
        b.pago.base += pago;
        b.pago.choferes.add(a.driverId);
      }
    })
  );

  const current = buckets.get(month);
  const pagoMes = finishPay(current.pago);
  const gastosMes = round2(current.gastos);
  const combustibleEstimadoMes = round2(current.combustibleEstimado);
  const combustibleMes = round2(current.combustible + current.combustibleEstimado);
  const cargasMes = fuel.filter((f) => f.fecha.toISOString().startsWith(month)).length;
  const prevPago = finishPay(prevSame.pago);

  const serie = [...buckets.entries()].map(([key, b]) => ({
    label: MONTH_LABELS[Number(key.slice(5, 7)) - 1],
    combustible: round2(b.combustible + b.combustibleEstimado),
    gastosServicios: privileged ? round2(b.gastos) : 0,
    // El chofer no ve importes de pago (ver redactPagosForChofer).
    pagoChoferes: privileged ? finishPay(b.pago).total : null,
  }));

  const rec = mancato.recomendacion;
  const recM = multas.recomendacion;
  const atencion = [];
  if (rec.vencidos > 0) {
    atencion.push({
      tone: "danger",
      title: `${rec.vencidos} ${rec.vencidos === 1 ? "mancato vencido" : "mancatos vencidos"}`,
      total: rec.totalVencido,
      to: "/finanzas/mancato",
    });
  }
  const fuelCount = (value) => fuelAsignaciones.find((a) => a.asignacion === value)?._count._all ?? 0;
  if (privileged && fuelToAudit.length > 0) {
    atencion.push({
      tone: "warning",
      title: `${fuelToAudit.length} ${fuelToAudit.length === 1 ? "servicio con combustible" : "servicios con combustible"} a auditar`,
      total: round2(fuelToAudit.reduce((sum, i) => sum + (i.manual - i.comprobantes), 0)),
      to: "/finanzas/gastos",
    });
  }
  if (privileged && fuelCount("SUGERIDO") > 0) {
    atencion.push({
      tone: "warning",
      title: `${fuelCount("SUGERIDO")} ${fuelCount("SUGERIDO") === 1 ? "carga de combustible por confirmar" : "cargas de combustible por confirmar"} su servicio`,
      to: "/finanzas/combustible?asignacion=SUGERIDO",
    });
  }
  if (privileged && fuelCount("EN_ESPERA") > 0) {
    atencion.push({
      tone: "info",
      title: `${fuelCount("EN_ESPERA")} ${fuelCount("EN_ESPERA") === 1 ? "carga de combustible espera" : "cargas de combustible esperan"} su servicio`,
      to: "/finanzas/combustible?asignacion=EN_ESPERA",
    });
  }
  if (privileged && rec.sugeridos > 0) {
    atencion.push({
      tone: "warning",
      title: `${rec.sugeridos} ${rec.sugeridos === 1 ? "mancato por confirmar" : "mancatos por confirmar"} su servicio`,
      to: "/finanzas/mancato?asignacion=SUGERIDO",
    });
  }
  if (privileged && rec.enEspera > 0) {
    atencion.push({
      tone: "warning",
      title: `${rec.enEspera} ${rec.enEspera === 1 ? "mancato espera" : "mancatos esperan"} que se cargue su servicio`,
      to: "/finanzas/mancato?asignacion=EN_ESPERA",
    });
  }
  if (privileged && horasPorAprobar > 0) {
    atencion.push({
      tone: "warning",
      title: `${horasPorAprobar} ${horasPorAprobar === 1 ? "servicio con horas" : "servicios con horas"} por aprobar`,
      to: "/finanzas/horas",
    });
  }
  if (privileged && recM.comprobantesPorConfirmar > 0) {
    atencion.push({
      tone: "warning",
      title: `${recM.comprobantesPorConfirmar} ${
        recM.comprobantesPorConfirmar === 1 ? "multa con comprobante del chofer" : "multas con comprobante del chofer"
      } por confirmar`,
      to: "/finanzas/multas",
    });
  }
  if (recM.vencidas > 0) {
    atencion.push({
      tone: "danger",
      title: `${recM.vencidas} ${recM.vencidas === 1 ? "multa vencida" : "multas vencidas"}`,
      total: recM.totalVencido,
      to: "/finanzas/multas",
    });
  }
  if (rec.porVencer3Dias > 0) {
    atencion.push({
      tone: "warning",
      title: `${rec.porVencer3Dias} ${rec.porVencer3Dias === 1 ? "mancato vence" : "mancatos vencen"} en 3 dias`,
      to: "/finanzas/mancato",
    });
  }
  if (recM.porVencer7Dias > 0) {
    atencion.push({
      tone: "warning",
      title: `${recM.porVencer7Dias} ${recM.porVencer7Dias === 1 ? "multa vence" : "multas vencen"} en 7 dias`,
      to: "/finanzas/multas",
    });
  }
  if (recM.aDescontarPendiente > 0) {
    atencion.push({
      tone: "warning",
      title: `${recM.aDescontarPendiente} ${recM.aDescontarPendiente === 1 ? "multa" : "multas"} por descontar`,
      total: recM.totalADescontar,
      to: "/finanzas/multas",
    });
  }

  return {
    month,
    mesLabel: monthLabel(month),
    esMesActual: month === romeDay().slice(0, 7),
    pendiente: {
      mancato: {
        total: mancato.totalPorPagar,
        abiertos: mancato.avisosAbiertos,
        vencidos: rec.vencidos,
        totalVencido: rec.totalVencido,
        porVencer3Dias: rec.porVencer3Dias,
      },
      multas: {
        total: multas.totalPorPagar,
        abiertas: multas.multasAbiertas,
        vencidas: recM.vencidas,
        totalVencido: recM.totalVencido,
        porVencer7Dias: recM.porVencer7Dias,
        aDescontar: multas.aDescontar,
      },
    },
    mes: {
      combustible: {
        total: combustibleMes,
        // Parte del total que sale de servicios con combustible a mano y sin comprobantes.
        estimado: combustibleEstimadoMes,
        cargas: cargasMes,
        deltaPct: pctChange(combustibleMes, round2(prevSame.combustible)),
      },
      gastosServicios: privileged
        ? {
            total: gastosMes,
            servicios: current.gastosRecords.length,
            porConcepto: groupByConcepto(current.gastosRecords),
            deltaPct: pctChange(gastosMes, round2(prevSame.gastos)),
          }
        : null,
      pagoChoferes: privileged
        ? { ...pagoMes, deltaPct: pctChange(pagoMes.total, prevPago.total) }
        : { servicios: pagoMes.servicios },
    },
    serie,
    atencion,
  };
};

// ---------------------------------------------------------------- detalle: pagos

const serviceItem = (record, pay) => ({
  id: record.id,
  codigo: record.codigo,
  fecha: record.fechaServicio,
  cliente: record.client?.nombre ?? null,
  destinazione: record.destinazione,
  horaInicioReal: record.horaInicioReal ?? null,
  horaFinReal: record.horaFinReal ?? null,
  horasNota: record.horasNota ?? null,
  ...pay,
  // Lo que se pagaria si las horas cargadas se aprobaran (solo tiene sentido si hay horas).
  estimadoSiAprobada: pay.horasEstado && pay.horasEstado !== "APROBADAS" ? computePayIfApproved(record).total : null,
  incluidoEnViaje: pay.incluidoEnViaje ?? false,
  viajeCodigo: pay.viajeCodigo ?? null,
  viajeServicios: pay.viajeServicios ?? null,
});

// El chofer ve sus horas, sus km y el estado de cada servicio, pero NINGUN importe en dinero (ni su pago, ni las tarifas):
// los importes de uno no tienen que prestarse a comparaciones con los de otros choferes.
const MONEY_KEYS = ["pagoBase", "pagoEspera", "pagoReperibilidad", "total", "totalAntiguo", "pagoBaseAntiguo", "pagoEsperaAntiguo", "pagoReperibilidadAntiguo", "categoriaPago", "estimadoSiAprobada", "aDescontar", "neto", "kmhPago", "kmDudoso", "kmRevisar", "aparte", "basico", "pagoAparte", "desglose"];
const withoutMoney = (row) => {
  const clean = Object.fromEntries(Object.entries(row).filter(([key]) => !MONEY_KEYS.includes(key)));
  // Los trabajos adicionales: el chofer ve cuantos y cuantas horas, no el importe.
  if (clean.adicionales) clean.adicionales = { count: clean.adicionales.count, horas: clean.adicionales.horas };
  return clean;
};
const redactPagosForChofer = (result) => ({
  month: result.month,
  mesLabel: result.mesLabel,
  // Solo lo que hace falta para repartir una jornada entre horas de dia y de noche, sin tarifas.
  reglas: { banda: result.reglas.banda, redondeoHoras: result.reglas.redondeoHoras },
  total: { servicios: result.total.servicios, choferes: result.total.choferes },
  porChofer: result.porChofer.map(withoutMoney),
  servicios: result.servicios?.map(withoutMoney) ?? null,
});

const newBucket = () => ({ servicios: 0, km: 0, horas: 0, pago: 0 });
const newDesglose = () => ({
  dia: { porKm: newBucket(), porRuta: newBucket(), porHoras: newBucket() },
  noche: { porKm: newBucket(), porRuta: newBucket(), porHoras: newBucket() },
  espera: { horas: 0, pago: 0, pendienteHoras: 0, servicios: 0 },
  reperibilidad: { salidas: 0, noche: 0, finDeSemana: 0, festivo: 0, pago: 0 },
  viajesIncluidos: 0,
});
const addToBucket = (bucket, { km = 0, horas = 0, pago = 0 }) => {
  bucket.servicios += 1;
  bucket.km += km;
  bucket.horas += horas;
  bucket.pago += pago;
};
// Suma el pago de UN servicio al desglose del chofer.
const addDesglose = (d, pay, tariff) => {
  if (pay.incluidoEnViaje) {
    d.viajesIncluidos += 1;
    return;
  }
  if (pay.modo === "KM") {
    const franja = pay.franja === "NOCHE" ? d.noche : d.dia;
    addToBucket(pay.tiempoRuta ? franja.porRuta : franja.porKm, { km: pay.km ?? 0, horas: pay.horasManejo ?? 0, pago: pay.pagoBase });
  } else {
    // Antes del pago por km: horas de jornada de dia y de noche a la tarifa por hora.
    if (pay.horasDia > 0) addToBucket(d.dia.porHoras, { horas: pay.horasDia, pago: pay.horasDia * tariff.horaDiaEur });
    if (pay.horasNoche > 0) addToBucket(d.noche.porHoras, { horas: pay.horasNoche, pago: pay.horasNoche * tariff.horaNocheEur });
  }
  if (pay.esperaHoras > 0) {
    d.espera.horas += pay.esperaHoras;
    d.espera.pago += pay.pagoEspera;
    d.espera.servicios += 1;
  }
  d.espera.pendienteHoras += pay.esperaPendienteHoras ?? 0;
  if (pay.reperibilidad) {
    d.reperibilidad.salidas += 1;
    d.reperibilidad.pago += pay.pagoReperibilidad;
    if (pay.reperibilidad === "NOCHE") d.reperibilidad.noche += 1;
    else if (pay.reperibilidad === "FESTIVO") d.reperibilidad.festivo += 1;
    else d.reperibilidad.finDeSemana += 1;
  }
};
const round2Bucket = (b) => ({ servicios: b.servicios, km: round2(b.km), horas: round2(b.horas), pago: round2(b.pago) });

const newPayEntry = (driverId, nombre) => ({
  driverId,
  nombre,
  servicios: 0,
  horas: 0,
  horasDia: 0,
  horasNoche: 0,
  km: 0,
  esperaHoras: 0,
  esperaPendienteHoras: 0,
  horasManejo: 0,
  serviciosPorKm: 0,
  horasPorAprobar: 0,
  horasDevueltas: 0,
  horasSinCargar: 0,
  pagoBase: 0,
  pagoEspera: 0,
  pagoReperibilidad: 0,
  salidasReperibilidad: 0,
  salidasNoche: 0,
  total: 0,
  // Con el pago por categoria: lo que daba el calculo antiguo (por servicio), solo de referencia.
  totalAntiguo: 0,
  serviciosSinDato: 0,
  // Servicios cuyo circuito tiene muchos mas km que los planificados (revisar la ruta antes de pagar).
  kmRevisar: [],
  // Lo que se paga por servicios fuera del horario laboral (noche, fin de semana, festivo): base, reperibilita y espera de esos servicios.
  aparte: { servicios: 0, km: 0, horasManejo: 0, base: 0, espera: 0, reperibilidad: 0, total: 0 },
  // Trabajos adicionales aprobados (tareas fuera de los servicios): sus horas se suman a las del chofer y se pagan a tarifa de horas.
  adicionales: { count: 0, horas: 0, pago: 0 },
  // De donde sale cada euro: servicios de dia y de noche (por km y por tiempo de ruta, o por horas de jornada), espera, reperibilidad y otros datos que se validan.
  desglose: newDesglose(),
});

// Desglose del pago de un chofer para mostrarlo: cada concepto con su cantidad, su tarifa y su pago, mas los datos que se validan. La suma de los pagos es el total.
const desgloseFinal = (e, tariff, kmh) => {
  const d = e.desglose;
  const rep = tariff.reperibilidad;
  return {
    tarifas: {
      kmh,
      horaDiaEur: tariff.horaDiaEur,
      horaNocheEur: tariff.horaNocheEur,
      kmBloqueDiaEur: tariff.kmBloqueDiaEur,
      kmBloqueNocheEur: tariff.kmBloqueNocheEur,
      esperaHoraEur: tariff.esperaHoraEur,
      reperibilidadEur: rep ? rep.extraEur : 0,
      tiempoRutaHastaKm: tariff.tiempoRutaHastaKm ?? null,
      pagoPorKm: Boolean(tariff.pagoPorKm),
    },
    dia: { porKm: round2Bucket(d.dia.porKm), porRuta: round2Bucket(d.dia.porRuta), porHoras: round2Bucket(d.dia.porHoras) },
    noche: { porKm: round2Bucket(d.noche.porKm), porRuta: round2Bucket(d.noche.porRuta), porHoras: round2Bucket(d.noche.porHoras) },
    espera: { horas: round2(d.espera.horas), pago: round2(d.espera.pago), pendienteHoras: round2(d.espera.pendienteHoras), pendientePago: round2(d.espera.pendienteHoras * tariff.esperaHoraEur), servicios: d.espera.servicios },
    reperibilidad: { ...d.reperibilidad, pago: round2(d.reperibilidad.pago) },
    adicionales: { count: e.adicionales.count, horas: round2(e.adicionales.horas), pago: round2(e.adicionales.pago) },
    validaciones: {
      serviciosSinKm: e.serviciosSinDato,
      kmARevisar: e.kmRevisar.length,
      viajesIncluidos: d.viajesIncluidos,
      horasPorAprobar: e.horasPorAprobar,
    },
  };
};

export const getPagosChoferesForActor = async (actor, query) => {
  await ensureKmhPago();
  const privileged = canManageFinance(actor);
  const month = resolveMonth(query.month);
  const { from, to } = windowFor(month, month);
  // El chofer solo ve lo suyo, aunque pida otro.
  const driverId = privileged ? query.driverId : actor.id;

  // El pago a choferes es el pago completo: las multas pendientes NO se restan aca (se ven en Multas).
  const allRecords = await findRecordsDetailed({ from, to, driverId, areaWhere: recordAreaWhere(actor) }).then(attachPeajesEstimados).then((rows) => rows.map(withEffectiveTolls));
  const records = allRecords.filter((r) => monthOfRecord(r) === month && isPayable(r));

  const byDriver = new Map();
  const total = emptyPay();
  const tarifaMes = tariffForMonth(month);
  const viajes = buildViajeContext(records);
  // Viajes sin circuito: se calcula en segundo plano para que la proxima vez ya tengan los km (no hace esperar esta consulta).
  for (const viaje of viajes.values()) if (viaje.sinCircuito) void ensureCircuitSafe(viaje.holderId);

  // Desde Octubre 2026 lo que se paga es el calculo por categoria (ver pagoCategoriaDelMes): cada servicio lleva la parte que le toca; el calculo antiguo queda de referencia.
  let categoria = null;
  if (privileged && tarifaMes.pagoPorCategoria) {
    // Un Responsable solo ve algunas areas, pero el pago de un chofer depende de todo su mes: se calcula con todas y luego se muestra lo suyo.
    const restringido = actorAreaKeys(actor) !== null;
    const base = restringido ? await serviciosDelMesTodasAreas(month, driverId) : { records, viajes };
    categoria = await pagoCategoriaDelMes(month, base.records, base.viajes);
  }
  const pagos = new Map();
  for (const r of records) {
    const pagoAntiguo = payOf(r, viajes);
    const parte = categoria?.porServicio.get(r.id);
    const pay = conHorasDeManejo(parte ? conCategoria(pagoAntiguo, parte) : pagoAntiguo, tarifaMes);
    pagos.set(r.id, pay);
    addPay(total, r, pay);
    const entry = byDriver.get(r.driverId) ?? newPayEntry(r.driverId, r.driver ? `${r.driver.nombre} ${r.driver.apellido}` : "Sin chofer");
    entry.servicios += 1;
    entry.horas += pay.horas;
    entry.horasDia += pay.horasDia;
    entry.horasNoche += pay.horasNoche;
    if (pay.modo === "KM" && !pay.incluidoEnViaje) entry.serviciosPorKm += 1;
    // Un servicio incluido en un viaje compacto no lleva horas propias: las del viaje estan en el principal.
    if (pay.incluidoEnViaje) {
      // sin contadores de horas
    } else if (r.horasEstado === "PENDIENTE") entry.horasPorAprobar += 1;
    else if (r.horasEstado === "DEVUELTAS") entry.horasDevueltas += 1;
    else if (!r.horasEstado) entry.horasSinCargar += 1;
    entry.km += pay.modo === "KM" ? (pay.km ?? 0) : 0;
    entry.horasManejo += pay.horasManejo ?? 0;
    entry.esperaHoras += pay.esperaHoras;
    entry.esperaPendienteHoras += pay.esperaPendienteHoras ?? 0;
    // El desglose y estas tres piezas describen el calculo antiguo (por servicio); el pago por categoria va en el total y en cada servicio.
    entry.pagoBase += pagoAntiguo.pagoBase;
    entry.pagoEspera += pagoAntiguo.pagoEspera;
    entry.pagoReperibilidad += pagoAntiguo.pagoReperibilidad;
    addDesglose(entry.desglose, pagoAntiguo, tarifaMes);
    if (pay.reperibilidad) entry.salidasReperibilidad += 1;
    if (pay.reperibilidad === "NOCHE") entry.salidasNoche += 1;
    if (pay.fueraHorario && !pay.incluidoEnViaje) {
      entry.aparte.servicios += 1;
      entry.aparte.km += pay.modo === "KM" ? (pay.km ?? 0) : 0;
      entry.aparte.horasManejo += pay.horasManejo ?? 0;
      entry.aparte.base += pay.pagoBase;
      entry.aparte.espera += pay.pagoEspera;
      entry.aparte.reperibilidad += pay.pagoReperibilidad;
      entry.aparte.total += pay.total;
    }
    if (pay.kmDudoso) entry.kmRevisar.push({ id: r.id, codigo: r.codigo, destino: r.destinazione, km: pay.km, kmPlan: pay.kmPlan });
    entry.total += pay.total;
    entry.totalAntiguo += pagoAntiguo.total;
    if (["SIN_DATO", "TRASPASO_SIN_KM", "VIAJE_SIN_CIRCUITO"].includes(pay.kmFuente)) entry.serviciosSinDato += 1;
    byDriver.set(r.driverId, entry);
  }

  // Trabajos adicionales aprobados del mes: suman horas y pago (horas de dia y de noche a la tarifa vigente).
  const tariff = tariffForMonth(month);
  const adicionales = await approvedByDriverForMonth(month, {
    driverId,
    areaKeys: privileged ? actorAreaKeys(actor) ?? undefined : undefined,
  });
  for (const a of adicionales.values()) {
    const entry = byDriver.get(a.driverId) ?? newPayEntry(a.driverId, a.nombre);
    const pago = a.horasDia * tariff.horaDiaEur + a.horasNoche * tariff.horaNocheEur;
    entry.horasDia += a.horasDia;
    entry.horasNoche += a.horasNoche;
    entry.horas += a.horasDia + a.horasNoche;
    entry.adicionales = { count: a.count, horas: round2(a.horasDia + a.horasNoche), pago: round2(pago) };
    entry.total += pago;
    entry.totalAntiguo += pago;
    total.total += pago;
    total.base += pago;
    total.choferes.add(a.driverId);
    byDriver.set(a.driverId, entry);
  }

  const asistencia = await getAttendanceByDriver([...byDriver.keys()], month);
  const porChofer = [...byDriver.values()]
    .map((e) => {
      const totalPago = round2(e.total);
      return {
        ...e,
        // Velocidad de pago (km/h) que rige este mes y si se eligio en este mes o se hereda de uno anterior.
        kmhPago: kmhPagoInfo(e.driverId, month, tariff.kmBloque),
        // Interruptor de pago aparte: con true, lo de fuera de horario y la reperibilita se muestran y se pagan aparte del basico.
        // El total a pagar es siempre el de todo el trabajo junto; "basico" + "aparte" lo reparte (no cambia el importe).
        pagoAparte: Boolean(tariff.reperibilidad) && pagoAparteFor(e.driverId),
        aparte: Object.fromEntries(Object.entries(e.aparte).map(([k, v]) => [k, round2(v)])),
        basico: round2(totalPago - e.aparte.total),
        horas: round2(e.horas),
        horasDia: round2(e.horasDia),
        horasNoche: round2(e.horasNoche),
        km: round2(e.km),
        // Con el pago por categoria: las horas de los km (sin sumar redondeos servicio por servicio).
        horasManejo: round2(tarifaMes.pagoPorCategoria ? e.km / kmhPagoInfo(e.driverId, month, tarifaMes.kmBloque).valor : e.horasManejo),
        esperaHoras: round2(e.esperaHoras),
        esperaPendienteHoras: round2(e.esperaPendienteHoras),
        pagoBase: round2(e.pagoBase),
        pagoEspera: round2(e.pagoEspera),
        pagoReperibilidad: round2(e.pagoReperibilidad),
        total: totalPago,
        // Con el pago por categoria: el calculo del chofer (categoria, factor, resultado) y lo que daba el antiguo.
        pagoPorCategoria: categoria ? true : false,
        totalAntiguo: round2(e.totalAntiguo),
        categoriaPago: categoria?.porChofer.has(e.driverId)
          ? (({ categoria: cat, categoriaLabel, factor, resultado }) => ({ categoria: cat, categoriaLabel, factor, resultado }))(categoria.porChofer.get(e.driverId))
          : null,
        desglose: desgloseFinal(e, tariff, kmhPagoInfo(e.driverId, month, tariff.kmBloque).valor),
        // Dias del mes: trabajados, sin justificar y justificados. Informativo: no cambia el importe.
        asistencia: asistencia.get(e.driverId) ?? null,
      };
    })
    .sort((a, b) => b.total - a.total);

  const showItems = !privileged || Boolean(driverId);
  const result = {
    month,
    mesLabel: monthLabel(month),
    reglas: tariffForDisplay(month),
    // Velocidades que la oficina puede elegir por chofer (solo cuando se paga por km).
    velocidadesPago: tariff.pagoPorKm ? VELOCIDADES_PAGO : [],
    total: finishPay(total),
    porChofer,
    servicios: showItems
      ? records.map((r) => serviceItem(r, pagos.get(r.id) ?? payOf(r, viajes))).sort((a, b) => b.fecha - a.fecha)
      : null,
  };
  return privileged ? result : redactPagosForChofer(result);
};

// ---------------------------------------------------------------- pago por servicio (dashboard)
// Lo que se paga al chofer por CADA servicio de uno o varios meses, para que el dashboard use el pago real y no una estimacion: { items: [{ id, total }], meses,
// adicionales: { "AAAA-MM": EUR } }. Es el mismo calculo que Pago a choferes (viajes compactados incluidos: el viaje se paga una vez, en su servicio principal).
// Solo la oficina.
const MAX_MESES_PAGO = 14;
// Las entradas al Area C son de Milano: se cuentan en las areas Milano de su vehiculo (DHL o Extras Piazza); el resto (Farmacia, sin asignar)
// solo entra en la vista de todas las areas.
const AREA_C_KEY = { DHL: "dhl-milano", EXTRAS_PIAZZA: "piazza-milano" };

export const getPagoServiciosForActor = async (actor, { desde, hasta }) => {
  if (!canManageFinance(actor)) throw new AppError("No autorizado", 403);
  const meses = [];
  for (let m = desde; m <= hasta && meses.length < MAX_MESES_PAGO; m = shiftMonth(m, 1)) meses.push(m);
  const areaKeys = actorAreaKeys(actor) ?? undefined;
  const [, costos] = await Promise.all([ensureKmhPago(), getCostosEstimados()]);
  const delMes = async (month) => {
    const { from, to } = windowFor(month, month);
    const tarifa = tariffForMonth(month);
    // Las lecturas del mes no dependen entre si: se piden a la vez.
    const [rows, todasLasAreas, extra] = await Promise.all([
      findRecordsDetailed({ from, to, areaWhere: recordAreaWhere(actor) }).then(attachPeajesEstimados).then((list) => list.map(withEffectiveTolls)),
      tarifa.pagoPorCategoria && areaKeys !== undefined ? serviciosDelMesTodasAreas(month) : null,
      approvedByDriverForMonth(month, { areaKeys }),
    ]);
    const records = rows.filter((r) => monthOfRecord(r) === month && isPayable(r));
    const viajes = buildViajeContext(records);
    // Desde Octubre 2026: el pago es el calculo por categoria, repartido entre los servicios de cada chofer (ver pagoCategoriaDelMes).
    let categoria = null;
    if (tarifa.pagoPorCategoria) {
      const base = todasLasAreas ?? { records, viajes };
      categoria = await pagoCategoriaDelMes(month, base.records, base.viajes);
    }
    let adicionales = 0;
    for (const a of extra.values()) adicionales += a.horasDia * tarifa.horaDiaEur + a.horasNoche * tarifa.horaNocheEur;
    return {
      month,
      items: records.map((r) => {
        const pagoAntiguo = payOf(r, viajes);
        const parte = categoria?.porServicio.get(r.id);
        const pay = parte ? conCategoria(pagoAntiguo, parte) : pagoAntiguo;
        // Combustible aproximado: los km que se pagan (un viaje compactado cuenta una sola vez) x el consumo medio de la categoria del vehiculo x el precio del litro de su combustible (benzina o diesel).
        const kmCombustible = pay.incluidoEnViaje ? 0 : kmOfPay(r, pay);
        const fuel = pay.incluidoEnViaje
          ? { litros: 0, costo: 0 }
          : estimarCombustible({ km: kmCombustible, categoria: r.vehicle?.categoria, combustible: r.vehicle?.combustible, costos });
        return {
          id: r.id,
          total: pay.total,
          // Con el pago por categoria: lo que daba el calculo antiguo (solo referencia).
          ...(parte ? { pagoPorCategoria: true, totalAntiguo: pagoAntiguo.total } : {}),
          // Las tres piezas del pago: km (base), horas de espera y reperibilidad.
          base: pay.pagoBase,
          espera: pay.pagoEspera,
          reperibilidad: pay.pagoReperibilidad,
          // Con que se calcularon (para explicarlo en el detalle del Resumen): km pagados, franja (dia/noche), si es un servicio corto que se paga por tiempo de ruta
          // (y las horas), horas de espera aprobadas y pendientes, y el tipo de reperibilidad.
          km: pay.km,
          franja: pay.franja,
          tiempoRuta: pay.tiempoRuta,
          horasManejo: pay.horasManejo,
          esperaHoras: pay.esperaHoras,
          esperaPendienteHoras: pay.esperaPendienteHoras,
          reperibilidadTipo: pay.reperibilidad,
          incluidoEnViaje: Boolean(pay.incluidoEnViaje),
          // Combustible: null = no se pudo estimar (vehiculo sin categoria o sin combustible cargado, o servicio sin km); un servicio que va dentro del viaje de otro no suma (ya lo cuenta el principal).
          combustible: fuel ? round2(fuel.costo) : null,
          litros: fuel ? round2(fuel.litros) : null,
          kmCombustible: round2(kmCombustible),
          consumoL100: consumoMedioL100(r.vehicle?.categoria),
          combustibleTipo: r.vehicle?.combustible ?? null,
        };
      }),
      adicionales: round2(adicionales),
    };
  };
  const porMes = async () => {
    const lista = [];
    for (let i = 0; i < meses.length; i += 4) lista.push(...(await Promise.all(meses.slice(i, i + 4).map(delMes))));
    return lista;
  };
  // Area C: entradas del rango con su estado de pago; el dia es el de Roma. Las pagadas son gasto (a "areaCEur" cada una).
  const [resultados, entradas] = await Promise.all([porMes(), findEntriesInRange(windowFor(meses[0], meses[meses.length - 1]))]);
  const areaC = entradas
    .map((e) => ({ id: e.id, targa: e.targa, enteredAt: e.enteredAt, pagado: e.pagado, paidAt: e.paidAt, areaKey: AREA_C_KEY[e.vehicle?.area] ?? null }))
    .filter((e) => meses.includes(romeDay(e.enteredAt).slice(0, 7)))
    .filter((e) => areaKeys === undefined || (e.areaKey != null && areaKeys.includes(e.areaKey)));

  return {
    meses,
    items: resultados.flatMap((r) => r.items),
    adicionales: Object.fromEntries(resultados.map((r) => [r.month, r.adicionales])),
    areaC,
    costos,
    // Tarifa de cada mes (para explicar el calculo de cada pieza del pago).
    tarifas: Object.fromEntries(
      meses.map((m) => {
        const t = tariffForMonth(m);
        return [
          m,
          {
            pagoPorKm: Boolean(t.pagoPorKm),
            kmBloque: t.kmBloque,
            kmBloqueDiaEur: t.kmBloqueDiaEur,
            kmBloqueNocheEur: t.kmBloqueNocheEur,
            horaDiaEur: t.horaDiaEur,
            horaNocheEur: t.horaNocheEur,
            esperaHoraEur: t.esperaHoraEur,
            reperibilidadEur: t.reperibilidad?.extraEur ?? null,
            tiempoRutaHastaKm: t.tiempoRutaHastaKm ?? null,
            // Pago por categoria: conduccion = km / factor x conduccionEur, reperibilidad y espera a tarifa fija (utils/categoriaPago.js).
            pagoPorCategoria: Boolean(t.pagoPorCategoria),
            ...(t.pagoPorCategoria ? { categoria: { conduccionEur: TARIFAS_CATEGORIA.conduccionEur, reperibilidadEur: TARIFAS_CATEGORIA.reperibilidadEur, esperaEur: TARIFAS_CATEGORIA.esperaEur } } : {}),
          },
        ];
      })
    ),
  };
};

// ---------------------------------------------------------------- ranking de km
// Los km del ranking son LOS MISMOS que se pagan (payOf): con la tarifa de km planificados, los que cargo el responsable o admin (DHL x2); en las demas,
// los km reales que anoto el chofer o, si no, el circuito del sistema. Un viaje compactado cuenta una sola vez y solo servicios pagables.
const KM_CATEGORIA = {
  "dhl-milano": "DHL",
  "dhl-roma": "DHL",
  "ab-service": "AB_SERVICE",
  "piazza-milano": "EXTRA_PIAZZA",
  "piazza-roma": "EXTRA_PIAZZA",
  otros: "EXTRAS_STEFANIA",
};
const kmOfPay = (record, pay) => {
  if (pay.incluidoEnViaje) return 0;
  if (pay.modo === "KM") return numberOr0(pay.km);
  return numberOr0(record.kilometrosReales) || numberOr0(kmFacturables(record));
};
const addDaysTo = (day, n) => new Date(new Date(`${day}T00:00:00.000Z`).getTime() + n * DAY_MS).toISOString().slice(0, 10);

export const getKmRankingForActor = async (actor, query) => {
  if (!canManageFinance(actor)) throw new AppError("No autorizado", 403);
  await ensureKmhPago();
  const periodo = query.periodo ?? "mes";
  const today = romeDay();
  const month = today.slice(0, 7);
  // Semana: de lunes a hoy (hora de Roma). Mes: el mes en curso.
  const firstDay = periodo === "semana" ? addDaysTo(today, -(romeWeekday(new Date()) - 1)) : `${month}-01`;
  const from = new Date(new Date(`${firstDay}T00:00:00.000Z`).getTime() - DAY_MS);
  const to = new Date(Date.now() + 2 * DAY_MS);

  const allRecords = await findRecordsDetailed({ from, to, areaWhere: recordAreaWhere(actor) }).then(attachPeajesEstimados).then((rows) => rows.map(withEffectiveTolls));
  const keys = actorAreaKeys(actor);
  const records = allRecords.filter((r) => {
    const day = romeDay(r.fechaServicio);
    if (day < firstDay || (periodo === "mes" && day.slice(0, 7) !== month) || !isPayable(r)) return false;
    if (query.zona && r.extrasPiazzaZona !== query.zona) return false;
    // Sin areas pedidas, las 5 principales (sin "Otros"); un Responsable solo ve las suyas.
    const area = recordAreaKey(r);
    if (keys && !keys.includes(area)) return false;
    return query.areas ? query.areas.includes(area) : keys !== null || area !== "otros";
  });

  const viajes = buildViajeContext(records);
  for (const viaje of viajes.values()) if (viaje.sinCircuito) void ensureCircuitSafe(viaje.holderId);

  const choferes = new Map();
  const vehiculos = new Map();
  const add = (map, id, nombre, record, km) => {
    if (!id) return;
    const entry = map.get(id) ?? { id, nombre, km: 0, servicios: 0, breakdown: { EXTRA_PIAZZA: 0, DHL: 0, AB_SERVICE: 0, EXTRAS_STEFANIA: 0 } };
    entry.km += km;
    entry.servicios += 1;
    entry.breakdown[KM_CATEGORIA[recordAreaKey(record)]] += km;
    map.set(id, entry);
  };
  for (const r of records) {
    const km = kmOfPay(r, payOf(r, viajes));
    add(choferes, r.driverId, r.driver ? `${r.driver.nombre} ${r.driver.apellido}` : "Sin chofer", r, km);
    add(vehiculos, r.vehicleId, r.vehicle ? `${r.vehicle.targa}${r.vehicle.modelo ? ` - ${r.vehicle.modelo}` : ""}` : "Sin vehiculo", r, km);
  }
  const finish = (map) =>
    [...map.values()]
      .map((e) => ({ ...e, km: round2(e.km), breakdown: Object.fromEntries(Object.entries(e.breakdown).map(([k, v]) => [k, round2(v)])) }))
      .sort((a, b) => b.km - a.km);
  return { periodo, choferes: finish(choferes), vehiculos: finish(vehiculos) };
};

// Km pagados de cada chofer en un mes ("AAAA-MM"), de todas las areas: lo que cuenta para la meta de km de su nivel (meta.service.js). Mismos km
// que el pago y el ranking. Con driverId, solo de ese chofer.
export const getPaidKmByDriver = async (month, { driverId } = {}) => {
  await ensureKmhPago();
  const { from, to } = windowFor(month, month);
  const records = await findRecordsDetailed({ from, to, driverId }).then((rows) =>
    rows.map(withEffectiveTolls).filter((r) => monthOfRecord(r) === month && isPayable(r))
  );
  const viajes = buildViajeContext(records);
  for (const viaje of viajes.values()) if (viaje.sinCircuito) void ensureCircuitSafe(viaje.holderId);
  const totals = new Map();
  for (const r of records) {
    if (!r.driverId) continue;
    const entry = totals.get(r.driverId) ?? { km: 0, servicios: 0 };
    entry.km += kmOfPay(r, payOf(r, viajes));
    entry.servicios += 1;
    totals.set(r.driverId, entry);
  }
  return totals;
};

// ---------------------------------------------------------------- planilla de presencias
// Horas de cada chofer por dia del mes para la planilla de presencias del comercialista: las mismas horas que ya usa el pago
// (tiempo de circuito, o km / 85 en un circuito largo, o las horas aprobadas) mas la espera declarada. Un viaje compactado cuenta
// una sola vez. Ademas: los trabajos adicionales aprobados (horas varias) y los permisos aprobados.
export const getPresenciasDataForActor = async (actor, query) => {
  await ensureKmhPago();
  if (!canManageFinance(actor)) throw new AppError("No autorizado", 403);
  const month = resolveMonth(query.month);
  const { from, to } = windowFor(month, month);
  const allRecords = await findRecordsDetailed({ from, to, areaWhere: recordAreaWhere(actor) }).then((rows) =>
    rows.map(withEffectiveTolls)
  );
  const records = allRecords.filter((r) => monthOfRecord(r) === month && isPayable(r));
  const viajes = buildViajeContext(records);
  for (const viaje of viajes.values()) if (viaje.sinCircuito) void ensureCircuitSafe(viaje.holderId);

  const drivers = new Map();
  const entryOf = (driverId, nombre, apellido) => {
    if (!drivers.has(driverId)) drivers.set(driverId, { driverId, nombre, apellido, dias: new Map(), servicios: [], permisos: new Map() });
    return drivers.get(driverId);
  };
  const dayOf = (entry, day) => {
    if (!entry.dias.has(day)) entry.dias.set(day, { trabajo: 0, espera: 0, varias: 0 });
    return entry.dias.get(day);
  };

  for (const r of records) {
    if (!r.driverId) continue;
    const pay = payOf(r, viajes);
    const entry = entryOf(r.driverId, r.driver?.nombre ?? "", r.driver?.apellido ?? "Sin chofer");
    const day = romeDay(r.fechaServicio);
    const trabajo = pay.incluidoEnViaje ? 0 : pay.modo === "KM" ? pay.horasManejo ?? 0 : pay.horas;
    const espera = pay.incluidoEnViaje ? 0 : pay.esperaHoras ?? 0;
    const cell = dayOf(entry, day);
    cell.trabajo += trabajo;
    cell.espera += espera;
    entry.servicios.push({
      dia: day,
      fecha: r.fechaServicio,
      codigo: r.codigo,
      cliente: r.client?.nombre ?? "",
      destino: r.destinazione ?? "",
      trabajo: round2(trabajo),
      espera: round2(espera),
      incluidoEnViaje: Boolean(pay.incluidoEnViaje),
      viajeCodigo: pay.viajeCodigo ?? null,
      sinDato: ["SIN_DATO", "TRASPASO_SIN_KM", "VIAJE_SIN_CIRCUITO"].includes(pay.kmFuente),
    });
  }

  const adicionales = await approvedListForMonth(month, { areaKeys: actorAreaKeys(actor) ?? undefined });
  for (const a of adicionales) {
    if (!a.dia.startsWith(month)) continue;
    dayOf(entryOf(a.driverId, a.nombre, a.apellido), a.dia).varias += a.horas;
  }

  for (const p of await getApprovedPermisosForMonth(month)) {
    const entry = entryOf(p.driverId, p.nombre, p.apellido);
    for (const day of p.dias) if (!entry.permisos.has(day)) entry.permisos.set(day, p.tipo);
  }

  const choferes = [...drivers.values()]
    .map((e) => ({
      ...e,
      dias: Object.fromEntries([...e.dias].map(([day, v]) => [day, { trabajo: round2(v.trabajo), espera: round2(v.espera), varias: round2(v.varias) }])),
      permisos: Object.fromEntries(e.permisos),
      servicios: e.servicios.sort((a, b) => a.fecha - b.fecha),
    }))
    .sort((a, b) => `${a.apellido} ${a.nombre}`.localeCompare(`${b.apellido} ${b.nombre}`, "es"));
  return { month, choferes };
};

// ---------------------------------------------------------------- detalle: gastos de servicios

export const getGastosServiciosForActor = async (actor, query) => {
  await ensureKmhPago();
  // Son datos economicos del servicio: el chofer no los ve (igual que en Registros).
  if (!canManageFinance(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  const month = resolveMonth(query.month);
  const { from, to } = windowFor(month, month);

  const auditWindow = windowFor(shiftMonth(month, -(SERIES_MONTHS - 1)), month);
  const [all, combustibleRevisar] = await Promise.all([
    findRecordsDetailed({ from, to, areaWhere: recordAreaWhere(actor) }).then(attachPeajesEstimados).then((rows) => rows.map(withEffectiveTolls)),
    loadFuelToAudit(auditWindow, recordAreaWhere(actor)),
  ]);
  const records = all.filter((r) => monthOfRecord(r) === month && recordGastosTotal(r) > 0);

  const items = records
    .map((r) => ({
      id: r.id,
      codigo: r.codigo,
      fecha: r.fechaServicio,
      cliente: r.client?.nombre ?? null,
      destinazione: r.destinazione,
      driver: r.driver ? `${r.driver.nombre} ${r.driver.apellido}` : null,
      conceptos: Object.fromEntries(
        recordGastos(r)
          .filter((g) => g.amount > 0)
          .map((g) => [g.key, round2(g.amount)])
      ),
      total: round2(recordGastosTotal(r)),
    }))
    .sort((a, b) => b.fecha - a.fecha);

  return {
    month,
    mesLabel: monthLabel(month),
    total: round2(items.reduce((sum, i) => sum + i.total, 0)),
    servicios: items.length,
    porConcepto: groupByConcepto(records),
    items,
    // Servicios (de los ultimos 6 meses) donde el combustible a mano es casi el doble o mas de lo
    // que suman los comprobantes: a revisar para detectar un gasto inflado o comprobantes que
    // faltan.
    combustibleRevisar,
  };
};

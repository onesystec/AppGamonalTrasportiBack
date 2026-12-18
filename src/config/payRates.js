import { festivosDelAnio } from "../utils/feriadosIt.js";

// UNICO lugar con las tarifas de pago a choferes. Si algo cambia, se agrega una tarifa nueva al
// final de PAY_TARIFFS con su mes de inicio ("desde") y NO se toca la anterior: cada servicio se paga
// con la tarifa vigente en el mes en que se hizo, asi los meses ya pagados no se mueven. El pago no
// se guarda: se calcula en cada consulta (ver computeServicePay en services/finanzas.service.js).
//
// Campos de cada tarifa:
//  - horaDiaEur / horaNocheEur: pago por hora trabajada.
//  - kmBloque / kmBloqueDiaEur / kmBloqueNocheEur: sin horas aprobadas se paga por distancia:
//    cada kmBloque km valen tantos EUR segun salga de dia o de noche (equivale a 1 hora de manejo).
//  - esperaHoraEur: hora de espera, se suma encima de cualquiera de las dos modalidades.
//  - banda: de diaInicio a nocheInicio es de dia; el resto es de noche (hora de pared de Roma).
//  - redondeoHoras: las horas (dia, noche y espera) se redondean al multiplo mas cercano (0 = sin redondeo).
//  - reperibilidad: extra por servicio fuera del horario laboral (un solo extra por servicio). Horario laboral = los
//    dias de diasLaborales (1 = lunes ... 7 = domingo); sabado, domingo y festivos son reperibilidad. Con nocheCuenta,
//    tambien lo es el servicio que SALE de noche (fuera de la banda de dia) o que pasa la mayor parte de su duracion en la noche.
//  - pagoPorKm: el chofer NO declara horas: se le paga siempre por distancia (km del sistema / kmBloque = horas de manejo, de
//    dia o de noche segun la salida) mas la espera que declara, sin aprobacion de horas.
//  - tiempoRutaHastaKm: con pago por km, los servicios de menos de estos km se pagan por el TIEMPO de ruta del circuito (ida + vuelta) a la
//    tarifa por hora; desde estos km, km / kmBloque como siempre (en trayectos cortos km / 85 sale muy por debajo del tiempo real de manejo).
//  - esperaAprobada: con pago por km, la espera que declara el chofer solo suma al pago cuando un responsable la aprueba (horasEstado = APROBADAS).
//  - salidaPlanificada: el dia/noche y la reperibilidad se toman de la fecha y hora de retiro que carga la oficina (fechaRetiro), no de la hora de inicio o
//    fin que declare el chofer.
//  - pagoKmPlanificado: los km que se pagan son los PLANIFICADOS por el responsable o admin (km del servicio, con el criterio de utils/kmFacturables.js:
//    DHL y AB x2), no los del circuito del sistema ni los reales que declare el chofer. Los km de los viajes compactados y traspasos salen del circuito
//    ESTANDAR (siempre con peajes): marcar "sin peaje" no cambia lo que se paga por km. En cambio el tiempo de ruta de los servicios cortos (menos de
//    tiempoRutaHastaKm) es el del circuito segun lo declarado: quien hace el tramo "sin peaje" tarda mas y se le paga ese tiempo.
//  - pagoPorCategoria: lo que se paga a cada chofer en el mes es el CALCULO POR CATEGORIA (utils/categoriaPago.js: Junior, Senior o Master segun sus km,
//    conduccion = km / factor x 10, reperibilita, esperas y bonos, con lo que la oficina haya ajustado a mano). El calculo por servicio de arriba (horas o bloques
//    de km, con el plus de noche) sigue calculandose, pero solo como referencia ("calculo antiguo"). Cada servicio recibe la parte que le toca del pago del chofer
//    (ver repartirPorServicio) para que el dashboard y los reportes por servicio sumen lo mismo que Pago a choferes.
//  - jornadaDesdeInicioFin: las horas de dia/noche se recalculan del inicio y fin declarados con la
//    banda de esta tarifa (en vez de usar lo guardado al cargar la jornada).
export const PAY_TARIFFS = [
  {
    desde: "2000-01",
    horaDiaEur: 10,
    horaNocheEur: 12,
    kmBloque: 100,
    kmBloqueDiaEur: 10,
    kmBloqueNocheEur: 10,
    esperaHoraEur: 10,
    banda: { diaInicio: "07:00", nocheInicio: "19:00" },
    redondeoHoras: 0,
    reperibilidad: null,
    jornadaDesdeInicioFin: false,
  },
  {
    desde: "2026-10",
    horaDiaEur: 10,
    horaNocheEur: 12,
    kmBloque: 85,
    kmBloqueDiaEur: 10,
    kmBloqueNocheEur: 12,
    esperaHoraEur: 7,
    banda: { diaInicio: "06:30", nocheInicio: "22:00" },
    redondeoHoras: 0, // sin redondeo: se paga minuto a minuto lo que se declara
    reperibilidad: { extraEur: 10, diasLaborales: [1, 2, 3, 4, 5], festivosCuentan: true, nocheCuenta: true },
    jornadaDesdeInicioFin: true,
    pagoPorKm: true,
    tiempoRutaHastaKm: 200,
    pagoKmPlanificado: true,
    esperaAprobada: true,
    salidaPlanificada: true,
    pagoPorCategoria: true,
  },
];

// Tarifa vigente en un mes "AAAA-MM" (la ultima cuyo "desde" ya empezo).
export const tariffForMonth = (month) => {
  let found = PAY_TARIFFS[0];
  for (const tariff of PAY_TARIFFS) if (tariff.desde <= month) found = tariff;
  return found;
};

export const CURRENT_TARIFF = PAY_TARIFFS[PAY_TARIFFS.length - 1];

// Lo que se le muestra al front: la tarifa + el valor por 100 km (para pantallas viejas) + los
// festivos del año (para que la vista previa del chofer use la misma lista que el servidor).
export const tariffForDisplay = (month) => {
  const tariff = tariffForMonth(month);
  const year = Number(month.slice(0, 4));
  return {
    ...tariff,
    cada100KmEur: Math.round((tariff.kmBloqueDiaEur / tariff.kmBloque) * 10000) / 100,
    festivos: tariff.reperibilidad ? [...festivosDelAnio(year), ...festivosDelAnio(year + 1)] : [],
  };
};

// Solo se paga lo que ya se hizo: entregado o retirado. Anulado, en espera o en curso no generan pago todavia. Un
// servicio reprogramado por la oficina (con reprogramadoAt) o anulado con km (anuladoAt) tambien se paga: por los km y las horas que hizo el chofer.
export const PAYABLE_STATUSES = ["CONSEGNATO", "RITIRATO"];

// Desde esta fecha (dia de Roma del servicio) solo cuenta como hecho lo ENTREGADO: "Retirado" es que el chofer ya tiene el paquete y sigue en la calle.
// Lo anterior se deja como estaba (Retirado ya se habia contado como hecho).
export const SOLO_ENTREGADO_DESDE = "2026-12-18";
const diaRoma = (fecha) => new Date(fecha ?? Date.now()).toLocaleDateString("en-CA", { timeZone: "Europe/Rome" });
export const soloEntregado = (fechaServicio) => diaRoma(fechaServicio) >= SOLO_ENTREGADO_DESDE;
// Lo mismo para consultas a la base: entregado, o retirado de antes del cambio.
export const hechoWhere = () => ({
  OR: [{ estado: "CONSEGNATO" }, { estado: "RITIRATO", fechaServicio: { lt: new Date("2026-12-18T00:00:00+01:00") } }],
});
export const cuentaComoHecho = (record) =>
  record.estado === "CONSEGNATO" || (record.estado === "RITIRATO" && !soloEntregado(record.fechaServicio));

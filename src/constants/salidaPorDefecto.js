import { DEPOT_ORIGIN } from "./depot.js";
import { WORK_PLACES } from "./workPlaces.js";
import { romeDay } from "../utils/romeTime.js";

// De donde sale (retira) un servicio cuando la oficina no escribio una "Salida": el circuito de todo servicio es lugar de
// espera -> retiro -> paradas -> lugar de espera, y el retiro depende del tipo de servicio.
//  - Extras Piazza Roma: tampoco retira en ningun deposito; sale de su lugar de espera (Cargo City, Fiumicino FCO) directo al primer punto.
//  - Los demas servicios de zona Roma (DHL Roma, AB Service Roma): retiran en el deposito de DHL Roma.
//  - AB Service (Milano): retira en AB Service.
//  - Extras Piazza Milano: no retira en ningun deposito, va del lugar de espera directo al primer punto planificado; su "salida" es
//    el propio lugar de espera (asi el circuito no se desvia por Via Walter Tobagi).
//  - Todo lo demas (DHL Milano, Extras Stefania...): el deposito de DHL Milano (Via Walter Tobagi), como siempre.
// Coinciden con las sugerencias de salida del frontend (SALIDA_SUGERENCIAS en lib/constants.js).
export const SALIDA_AB_SERVICE = { direccion: "AB Service", lat: 45.37563890454172, lng: 9.79930539971582 };
const ESPERA_MILANO = WORK_PLACES.find((p) => p.nombre === "Lugar de espera Milano");
export const SALIDA_ESPERA_MILANO = { direccion: ESPERA_MILANO.nombre, lat: ESPERA_MILANO.lat, lng: ESPERA_MILANO.lng };
const ESPERA_ROMA_PIAZZA = WORK_PLACES.find((p) => p.nombre === "Lugar de espera Roma (Extras Piazza)");
export const SALIDA_ESPERA_ROMA_PIAZZA = { direccion: ESPERA_ROMA_PIAZZA.nombre, lat: ESPERA_ROMA_PIAZZA.lat, lng: ESPERA_ROMA_PIAZZA.lng };
// Base de World Courier / Cencora en Lainate: de ahi salen sus giros (mismas coordenadas que el atajo del formulario).
export const SALIDA_LAINATE = { direccion: "Lainate World Courier/Cencora", lat: 45.56605997279036, lng: 9.009437343673945 };
export const SALIDA_DHL_ROMA = { direccion: "DHL Roma", lat: 41.87714283318788, lng: 12.359177365097292 };

export const defaultSalidaFor = ({ spedizzione, extrasPiazzaZona } = {}) => {
  // Extras Piazza (los historicos sin tipo, spedizzione null, tambien lo son): cada zona sale de su lugar de espera.
  if (spedizzione === "EXTRA_PIAZZA" || spedizzione === null) return extrasPiazzaZona === "ROMA" ? SALIDA_ESPERA_ROMA_PIAZZA : SALIDA_ESPERA_MILANO;
  if (extrasPiazzaZona === "ROMA" && ["DHL", "AB_SERVICE"].includes(spedizzione)) return SALIDA_DHL_ROMA;
  if (spedizzione === "AB_SERVICE") return SALIDA_AB_SERVICE;
  return DEPOT_ORIGIN;
};

// Desde este dia (fecha del servicio, hora de Roma) el recorrido ya no tiene lugar de espera: empieza en el punto de recojo y vuelve a el.
// Lo anterior se sigue calculando como siempre, para que los meses ya pagados no se muevan.
export const SIN_ESPERA_DESDE = "2026-12-01";
export const sinEspera = (fecha) => romeDay(new Date(fecha ?? Date.now())) >= SIN_ESPERA_DESDE;

// Giros de World Courier (codigo "26WCIMXP..."): despues de la ultima parada el chofer vuelve al lugar de retiro (Lainate) y recien de ahi al punto
// de salida de la zona. Desde este dia (fecha del servicio): los anteriores conservan el circuito con el que ya se pagaron.
export const VUELTA_AL_RETIRO_DESDE = "2026-12-25";
const CODIGO_GIRO_WC = /^\d{2}WCI[A-Z]*\d{4,}/i;
export const vuelveAlRetiro = (record) =>
  (record.spedizzione === "EXTRA_PIAZZA" || record.spedizzione === null) &&
  CODIGO_GIRO_WC.test((record.codigo ?? "").trim()) &&
  romeDay(record.fechaServicio ?? new Date()) >= VUELTA_AL_RETIRO_DESDE;

// El punto de recojo declarado: la salida del servicio o, sin ella, el deposito de su tipo. null si no hay ninguno (Extras Piazza sin salida,
// o una salida que es un lugar de espera): entonces se recoge en la primera parada. Se reconoce por el nombre y no por las coordenadas,
// porque el lugar de espera de Roma esta pegado al deposito de DHL Roma.
export const recojoDeclarado = (record) => {
  const salida =
    record.salidaLat != null && record.salidaLng != null
      ? { direccion: record.salidaDireccion ?? "Salida", lat: record.salidaLat, lng: record.salidaLng }
      : defaultSalidaFor(record);
  return /^lugar de espera/i.test(salida.direccion) ? null : { direccion: salida.direccion, lat: salida.lat, lng: salida.lng };
};

export const primeraParada = (stops) => {
  const s = [...(stops ?? [])].filter((x) => x.lat != null && x.lng != null).sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0))[0];
  return s ? { direccion: s.direccion, lat: s.lat, lng: s.lng } : null;
};

// Punto fijo de la zona (el pactado con el cliente): todo servicio de Milano sale de Via Walter Tobagi y todo servicio de Roma del deposito de Via Gaspare D'Urso,
// y el circuito de km vuelve siempre ahi. El punto de retiro (el magazzino) es una parada intermedia del recorrido, no su base.
export const puntoFijoDeZona = (record) => (record?.extrasPiazzaZona === "ROMA" ? SALIDA_DHL_ROMA : DEPOT_ORIGIN);

// Servicios de una app conectada para los que se pide el nombre de quien firma la bolla (DHL lo exige). Para ampliarlo, anadir el tipo aqui.
export const SERVICIOS_CON_FIRMA = ["DHL"];

export const MOTIVOS_SIN_FIRMA = ["CONCIERGE", "ABSENT", "REFUSED", "OTHER"];

// servicioRemoto es lo que manda la otra app. Las solicitudes que llegaron antes de guardarlo se reconocen por el area (DHL Milano / DHL Roma).
const tipoRemoto = ({ servicioRemoto, servicio }) =>
  servicioRemoto ? servicioRemoto.trim().toUpperCase() : servicio === "DHL_MILANO" || servicio === "DHL_ROMA" ? "DHL" : null;

export const esDhlRemoto = (solicitud) => tipoRemoto(solicitud) === "DHL";
export const pideFirma = (solicitud) => SERVICIOS_CON_FIRMA.includes(tipoRemoto(solicitud));

// Nombre y apellido: al menos dos palabras.
export const limpiarNombre = (valor) => String(valor ?? "").trim().replace(/\s+/g, " ");
export const nombreCompleto = (valor) => limpiarNombre(valor).split(" ").filter(Boolean).length >= 2;

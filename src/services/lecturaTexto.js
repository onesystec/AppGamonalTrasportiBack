import { etiquetasDeGiro, sinDatosDeParada } from "../utils/paradaGiro.js";
import { romeDay, romeLocalToDate, romeHHMM } from "../utils/romeTime.js";

// Lectura de textos de Extra Piazza: como se juntan las reglas (servicioTexto.service.js), la IA y lo ya confirmado por la oficina.
// Aqui no hay base de datos ni red: solo decisiones, para poder probarlas.

export const TIPO_TEXTO_EXTRA = "SERVICIO_EXTRA";
// Lo que se guarda al confirmar una lectura (el recordId permite usar despues el servicio tal como quedo, con sus correcciones).
export const CAMPOS_TEXTO = ["recordId", "codigo", "ritiro", "consegna", "dia", "hora", "bultos", "pesoKg", "dimensiones"];
// Lo que se le pide a la IA.
export const CAMPOS_IA_TEXTO = CAMPOS_TEXTO.filter((c) => c !== "recordId");

const EJEMPLOS_POR_LECTURA = 5;
const LUGARES_POR_LECTURA = 40;

const normalizar = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Direcciones ya confirmadas (las mas recientes primero). "nombre": lo primero de la direccion ("CORDENPHARMA BERGAMO SPA").
export const lugaresConocidos = (ejemplos) => {
  const vistos = new Map();
  for (const { final } of ejemplos) {
    for (const escrita of [final?.ritiro, final?.consegna, ...(final?.paradas ?? [])]) {
      const direccion = escrita ? sinDatosDeParada(escrita) : null;
      const clave = normalizar(direccion);
      if (!clave || vistos.has(clave) || /^(lugar de espera|giro )/.test(clave)) continue;
      vistos.set(clave, { direccion: String(direccion).trim(), nombre: normalizar(String(direccion).split(",")[0]) });
    }
  }
  return [...vistos.values()];
};

// El texto solo nombra un lugar que la oficina ya confirmo: se pone su direccion completa. Solo con el nombre exacto, para no confundir lugares.
export const completarConMemoria = (valor, conocidos) => {
  const clave = normalizar(valor);
  if (clave.length < 6) return valor;
  const hit = conocidos.find((l) => l.nombre === clave && normalizar(l.direccion) !== clave);
  return hit ? hit.direccion : valor;
};

const palabras = (texto) => new Set(normalizar(texto).split(" ").filter((p) => p.length > 2));

// Los ejemplos mas parecidos al texto nuevo (palabras en comun): los que mas le sirven a la IA.
export const elegirEjemplos = (texto, ejemplos, max = EJEMPLOS_POR_LECTURA) => {
  const nuevas = palabras(texto);
  return ejemplos
    .map((e) => {
      const suyas = palabras(e.textoOcr);
      const comunes = [...suyas].filter((p) => nuevas.has(p)).length;
      return { e, parecido: comunes / (nuevas.size + suyas.size - comunes || 1) };
    })
    .filter((x) => x.parecido > 0)
    .sort((a, b) => b.parecido - a.parecido)
    .slice(0, max)
    .map((x) => x.e);
};

const limpio = (v, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const numero = (v, max) => {
  const n = Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) && n > 0 && n <= max ? n : null;
};

// Fecha y hora de la IA, si tienen sentido (ni de hace mas de dos meses ni de dentro de mas de un año).
const momentoIa = (ia, now) => {
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(ia?.dia ?? "") ? ia.dia : null;
  if (!dia) return { dia: null, eta: null };
  const dias = (Date.parse(dia) - Date.parse(romeDay(now))) / 86_400_000;
  if (!Number.isFinite(dias) || dias < -60 || dias > 370) return { dia: null, eta: null };
  const hora = /^(\d{1,2}):(\d{2})$/.exec(ia.hora ?? "");
  if (!hora || +hora[1] > 23 || +hora[2] > 59) return { dia, eta: null };
  return { dia, eta: romeLocalToDate(dia, `${hora[1].padStart(2, "0")}:${hora[2]}`) };
};

const NOMBRE_CAMPO = { codigo: "codice", ritiro: "ritiro", consegna: "consegna", dia: "data", hora: "ora", bultos: "colli", pesoKg: "peso", dimensiones: "misure" };

// reglas: lo de parseServicioTexto (con su eta como Date). mercancia: lo de parseMercancia. ia: { valores, dudosos } o null.
// Paradas de un giro: el numero, el tipo y la hora salen de las reglas (son exactos); la IA puede escribir mejor el lugar, siempre que sea el de esa linea.
const paradasGiro = (reglas, ia, conocidos) => {
  const leidas = Array.isArray(ia) ? ia : [];
  const mismas = leidas.length === reglas.length;
  return reglas.map((r, i) => {
    const otra = mismas ? leidas[i] : null;
    const lugarIa = limpio(otra?.lugar, 120);
    const esDeLaLinea = lugarIa && normalizar(lugarIa).includes(normalizar(r.lugar).split(" ")[0]);
    return {
      ...r,
      lugar: completarConMemoria(esDeLaLinea ? sinDatosDeParada(lugarIa) : r.lugar, conocidos),
      referencia: (esDeLaLinea ? limpio(otra.referencia, 40) : null) ?? r.referencia,
    };
  });
};

export const combinarLectura = ({ reglas, mercancia, ia, texto, conocidos = [], now = new Date() }) => {
  const v = ia?.valores ?? {};
  // En un giro la entrega son varias paradas (una por linea de la lista), no una sola direccion.
  const giro = Boolean(reglas.paradas?.length);

  // El codigo de las reglas es exacto; el de la IA solo vale si de verdad esta escrito en el texto.
  const codigoIa = limpio(v.codigo, 100);
  const codigo = reglas.codigo ?? (codigoIa && codigoIa.split("/").every((c) => normalizar(texto).includes(normalizar(c))) ? codigoIa : null);
  const ritiro = completarConMemoria(giro ? reglas.ritiro : (limpio(v.ritiro) ?? reglas.ritiro ?? null), conocidos) ?? null;
  const consegna = completarConMemoria(giro ? reglas.ciudad : (limpio(v.consegna) ?? reglas.ciudad ?? null), conocidos) ?? null;
  const { dia, eta: leida } = momentoIa(v, now);
  // En un giro la hora la ponen las reglas (la limite de la ultima parada): la IA suele devolver la de salida. De la IA solo se toma el dia si el
  // texto no lo decia de otra forma.
  const etaIa = giro ? null : leida;
  const sinDia = (reglas.avisos ?? []).some((a) => a.startsWith("L'ETA contiene solo l'ora"));
  const eta = giro && reglas.eta && dia && sinDia ? romeLocalToDate(dia, romeHHMM(reglas.eta)) : (etaIa ?? reglas.eta ?? null);

  const merce = {
    bultos: Math.round(numero(v.bultos, 999) ?? 0) || (mercancia?.bultos ?? null),
    pesoKg: numero(v.pesoKg, 100_000) ?? mercancia?.pesoKg ?? null,
    dimensiones: limpio(v.dimensiones, 60)?.replace(/\s+/g, "") ?? mercancia?.dimensiones ?? null,
  };

  // Los avisos de las reglas que la IA ya resolvio se quitan.
  let avisos = (reglas.avisos ?? []).filter(
    (a) =>
      !(ritiro && a.startsWith("Luogo di ritiro non trovato")) &&
      !(consegna && a.startsWith("Luogo di consegna non trovato")) &&
      !(eta && (a === "ETA non trovata." || a.startsWith("Il testo dice DOMANI"))) &&
      !(etaIa && a.startsWith("L'ETA contiene solo l'ora"))
  );
  if (!eta && dia) {
    avisos = avisos.filter((a) => a !== "ETA non trovata." && !a.startsWith("Il testo dice DOMANI"));
    avisos.push(`Il servizio è del ${dia.slice(8)}/${dia.slice(5, 7)} ma manca l'ora: metti l'ETA con quella data, altrimenti resta nel giorno di oggi.`);
  }
  if (ia) {
    const dudosos = (ia.dudosos ?? []).map((c) => NOMBRE_CAMPO[c]).filter(Boolean);
    avisos.push(dudosos.length ? `Letto con l'IA. Da controllare: ${dudosos.join(", ")}.` : "Letto con l'IA: controlla i dati prima di salvare.");
  }

  const paradas = giro ? etiquetasDeGiro(paradasGiro(reglas.paradas, v.paradas, conocidos)) : [];
  if (giro) avisos.push("Giro: controlla gli indirizzi delle tappe, il messaggio dà solo la località.");

  const lugares = [ritiro && { rol: "ritiro", texto: ritiro }, consegna && !giro && { rol: "consegna", texto: consegna }].filter(Boolean);
  return { codigo, ritiro, consegna, paradas, eta, mercancia: merce, avisos, lugares };
};

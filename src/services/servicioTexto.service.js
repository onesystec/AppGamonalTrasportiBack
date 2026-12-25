import { parsePais } from "../constants/paises.js";
import { romeDay, romeLocalToDate } from "../utils/romeTime.js";
import { etiquetasDeGiro, MAX_PARADAS } from "../utils/paradaGiro.js";

// Lector de textos de servicio (DHL Milano, DHL Roma, AB Service y Extra Piazza): un texto pegado -> los datos que se pueden sacar SOLO con reglas, sin IA y sin costo.
// Entiende dos formas de texto:
//  - El del portal de DHL ("Shipment # 171712939 / Customer EMC2 / Ship To City VIZZOLA TICINO / ETA 2026-Oct-31 00:44:30 (+01:00) ..."),
//    con las etiquetas a veces partidas en dos lineas y con caracteres invisibles dentro de las fechas y los codigos.
//  - El mensaje interno de la oficina ("MEDTRONIC ASAP CON APP / MILANO 12 / PER BRESCIA / ETA ORE 13.40 / ORDER ... / SHIPMENT ..."; en Roma, "ROMA 2" y
//    "ASSEGNATO ROMA 4" dicen el numero de Roma; los "@nombre" no se leen: el chofer lo decide la oficina).
// Devuelve solo lo que encontro (null en lo demas) y una lista de avisos para quien revisa. No decide nada: lo demas lo completa la persona.

// Marcas invisibles que traen los textos copiados (guion blando, ancho cero, aislantes de direccion, BOM) y espacios raros.
const INVISIBLES = new RegExp("[\\u00AD\\u200B-\\u200F\\u2028\\u2029\\u202A-\\u202E\\u2060-\\u2069\\uFEFF]", "g");

export const cleanText = (text) =>
  String(text ?? "")
    .replace(/\r\n?/g, "\n")
    // El portal pone un guion blando donde va un guion ("Cagnes-Sur-Mer"): entre dos letras es un guion de verdad; en fechas y codigos se borra.
    .replace(/(\p{L})\u00AD(\p{L})/gu, "$1-$2")
    .replace(INVISIBLES, "")
    .replace(new RegExp("[\u00A0\u2007\u202F]", "g"), " ")
    .trim();

// Etiquetas del portal: sirven para saber donde termina un valor de varias palabras (ej. el cliente).
const LABELS =
  "Shipment|From Warehouse|Warehouse|ETA|Mobile Phone|Ship To|Shipment lines|Part ID|Orders?|Service Type|Service Level|Reference|Customer|Bin Loc|Line Qty|Suggest LPN|Volume|Weight|Contatto";
const NEXT_LABEL = `(?=\\s(?:${LABELS})\\b|$)`;

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTHS_IT = { gen: 1, mag: 5, giu: 6, lug: 7, ago: 8, set: 9, ott: 10, dic: 12 };

// Nombres de ciudad en ingles que el portal pone distinto de como se escribe en Italia.
const CITY_IT = {
  rome: "Roma",
  milan: "Milano",
  turin: "Torino",
  florence: "Firenze",
  venice: "Venezia",
  naples: "Napoli",
  genoa: "Genova",
  padua: "Padova",
  mantua: "Mantova",
};

// Para comparar nombres: sin mayusculas, acentos ni signos.
const norm = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const titleCase = (s) =>
  s
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
    .replace(/\s+/g, " ")
    .trim();

// "ROMA VIA FOSSO DEL CAVALIERE" -> ciudad "Roma" (la calle no es parte de la ciudad: queda en la descripcion con el texto completo).
const CALLE = /\s+(?:via|viale|v\.le|piazza|p\.zza|piazzale|corso|largo|strada|vicolo|lungotevere|lungomare|localita|loc\.)\s+.+$/i;

const cityName = (raw) => {
  const clean = raw.replace(/[*_]/g, "").replace(CALLE, "").trim();
  return CITY_IT[clean.toLowerCase()] ?? titleCase(clean);
};

const pad = (n) => String(n).padStart(2, "0");

// Hora de pared de Roma (o, si el texto trae el desfase "(+01:00)", ese desfase) -> el instante.
const toInstant = ({ year, month, day, hour, minute, offset }, now) => {
  const dayStr = `${year}-${pad(month)}-${pad(day)}`;
  if (!offset) return romeLocalToDate(dayStr, `${pad(hour)}:${pad(minute)}`);
  const sign = offset.startsWith("-") ? -1 : 1;
  const [oh, om] = offset.slice(1).split(":").map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - sign * (oh * 60 + (om || 0)) * 60000);
};

const WEEKDAYS = { domenica: 0, lunedi: 1, martedi: 2, mercoledi: 3, giovedi: 4, venerdi: 5, sabato: 6 };
const WEEKDAY_NAMES = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];

// Dia de una ETA que solo trae la hora: "PER LUNEDI" (el proximo lunes; si hoy es lunes, hoy), "DOMANI" (mañana) o, sin nada, hoy.
const assumedDay = (flat, now) => {
  const today = romeDay(now);
  const [y, mo, d] = today.split("-").map(Number);
  const plain = flat.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const addDays = (n) => {
    const date = new Date(Date.UTC(y, mo - 1, d + n));
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  };
  const weekday = /\bper\s+(lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)\b/.exec(plain);
  if (weekday) {
    const todayWeekday = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
    const diff = (WEEKDAYS[weekday[1]] - todayWeekday + 7) % 7;
    const day = addDays(diff);
    return { day, label: `il prossimo ${WEEKDAY_NAMES[WEEKDAYS[weekday[1]]]} (${day.slice(8)}/${day.slice(5, 7)}), secondo il testo` };
  }
  if (/\bdomani\b/.test(plain)) return { day: addDays(1), label: "domani, perché il testo dice DOMANI" };
  return { day: today, label: "oggi" };
};

const findEta = (flat, now, avisos) => {
  // Portal: "ETA 2026-Oct-31 00:44:30 (+01:00)" (tambien "2026-10-31 09:00" y "31/10/2026 09:00").
  let m = /\bETA\s*[:=]?\s*(\d{4})[-/\s]*([A-Za-z]{3})[A-Za-z]*[-/\s]*(\d{1,2})\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(?:\(?\s*([+-]\d{2}:?\d{2})\s*\)?)?/i.exec(flat);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()] ?? MONTHS_IT[m[2].toLowerCase()];
    if (month) {
      const offset = m[6] ? `${m[6].slice(0, 3)}:${m[6].slice(-2)}` : null;
      return toInstant({ year: +m[1], month, day: +m[3], hour: +m[4], minute: +m[5], offset }, now);
    }
  }
  m = /\bETA\s*[:=]?\s*(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{1,2})[:.](\d{2})/i.exec(flat);
  if (m) return toInstant({ year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5] }, now);
  m = /\bETA\s*[:=]?\s*(\d{1,2})[/.](\d{1,2})[/.](\d{4})\s+(\d{1,2}):(\d{2})/i.exec(flat);
  if (m) return toInstant({ year: +m[3], month: +m[2], day: +m[1], hour: +m[4], minute: +m[5] }, now);

  // "ETA 18/12 ORE 01.04" (la fecha antes de la hora): sin esto el "18" del dia se leia como la hora.
  m = /\bETA\s*[:=]?\s*(?:IL\s+)?(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\s*(?:-|,)?\s*(?:(?:ALLE\s+)?ORE|H\.?|ALLE)\s*(\d{1,2})(?!\d)(?:\s*[.:h]\s*(\d{2}))?/i.exec(flat);
  if (m && +m[4] <= 23 && +m[2] >= 1 && +m[2] <= 12) {
    const [ty, tm] = romeDay(now).split("-").map(Number);
    // Sin año: el actual; un enero escrito en diciembre es del año que viene.
    const year = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +m[2] < tm - 6 ? ty + 1 : ty;
    return romeLocalToDate(`${year}-${pad(+m[2])}-${pad(+m[1])}`, `${pad(+m[4])}:${m[5] ?? "00"}`);
  }

  // Mensaje interno: "ETA ORE 13.40", "ETA ORE 11", "ETA H.8", "ETA 19.45", "ETA 08:00" (solo la hora; opcional "DEL 31/10").
  m = /\bETA\s*[:=]?\s*(?:ORE|H\.?)?\s*(\d{1,2})(?!\d)(?:\s*[.:h]\s*(\d{2}))?(?:\s+DEL\s+(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?)?/i.exec(flat);
  if (m && +m[1] <= 23) {
    const today = romeDay(now);
    const [ty] = today.split("-").map(Number);
    let day = today;
    if (m[3]) {
      const year = m[5] ? (m[5].length === 2 ? 2000 + +m[5] : +m[5]) : ty;
      day = `${year}-${pad(+m[4])}-${pad(+m[3])}`;
    } else {
      const assumed = assumedDay(flat, now);
      day = assumed.day;
      avisos.push(`L'ETA contiene solo l'ora: si è supposto ${assumed.label}.`);
    }
    return romeLocalToDate(day, `${pad(+m[1])}:${m[2] ?? "00"}`);
  }
  return null;
};

// Km del mensaje interno: "KM 124", "Km 35", "54 km", "141 KM". El texto del portal no los trae.
const findKm = (lines) => {
  const m = /(?:^|\n)\s*km\.?\s*[:=]?\s*(\d{1,4}(?:[.,]\d+)?)\b/i.exec(lines) ?? /(?:^|\n)\s*(\d{1,4}(?:[.,]\d+)?)\s*km\b/i.exec(lines);
  return m ? Number(m[1].replace(",", ".")) : null;
};

const findCity = (flat, lines) => {
  // Portal: "Ship To City VIZZOLA TICINO" (hasta la siguiente etiqueta). Variante corta: "CITY X".
  let m = new RegExp(`\\bShip To City\\s*[:=]?\\s*(.+?)${NEXT_LABEL}`, "i").exec(flat);
  if (m && m[1].trim()) return cityName(m[1]);
  m = /(?:^|\n)\s*CITY\s*[:=]?\s+([^\n]+)/i.exec(lines);
  if (m && m[1].trim()) return cityName(m[1]);
  // Mensaje interno: la linea "PER BRESCIA".
  m = /(?:^|\n)\s*PER\s+([^\n]+)/i.exec(lines);
  if (m && m[1].trim() && !new RegExp(`^${TIPO_WORD}\\b|^(lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)\\b`, "i").test(m[1].normalize("NFD").replace(/\p{M}/gu, "").trim())) {
    return cityName(m[1]);
  }
  const sinPer = findClienteMensaje(lines).ciudad;
  return sinPer ? cityName(sinPer) : null;
};

const findTipo = (flat, avisos) => {
  const level = new RegExp(`\\bService Level\\s*[:=]?\\s*(.+?)${NEXT_LABEL}`, "i").exec(flat);
  if (level) {
    const value = level[1].trim();
    if (/^asap\b/i.test(value)) return "ASAP";
    if (/^schedul/i.test(value)) return "SCHEDULED";
    // "PRE 4 HR", "PRE 3:45 HR SLA": servicio con un plazo de horas para retirar y entregar, o sea urgente (en los mensajes sale como "Nuovo servizio ASAP").
    if (/^pre\s*\d/i.test(value)) return "ASAP";
    avisos.push(`Service Level "${value}": non è né ASAP né SCHEDULED, il tipo resta da completare.`);
  }
  // Sin Service Level (o con uno que no es ASAP / SCHEDULED): la palabra suelta en el texto ("consegni asap", "servizio schedulato").
  const word = /\b(ASAP|SCHEDULAT[OA]|SCHEDULED?)\b/i.exec(flat);
  if (word) return /^asap$/i.test(word[1]) ? "ASAP" : "SCHEDULED";
  return null;
};

const TIPO_WORD = "(?:ASAP|SCHEDULAT[OA]|SCHEDULED?)";
// Lineas que son otro dato del mensaje (no el cliente ni la ciudad): "PER ...", ETA, KM, RITIRO, ORDER, SHIPMENT, "A CHI ASSEGNO?", "3 PARTI",
// la zona ("MILANO", "MILANO 12", "ROMA") o cualquier linea que empiece con un numero.
const ES_OTRO_DATO_MENSAJE = /^(?:eta\b|km\b|order\b|shipment\b|a chi\b|chi\b|@)/i;
const ES_OTRO_DATO = /^(?:per\b|eta\b|km\b|ritiro\b|order\b|shipment\b|a chi\b|chi\b|che\b|team\b|ciao\b|buon|(?:milano|roma)(?:\s+\d{1,2})?$|\d)/i;

// Lineas del mensaje interno sin las menciones ("@Romario GT") ni el formato (*negrita*).
const messageLines = (lines) =>
  lines
    .split("\n")
    .map((l) => l.replace(/[*_]/g, " ").replace(/\s+/g, " ").trim())
    .filter((l) => l && !l.startsWith("@"));

// Cliente y ciudad de un mensaje interno. Dos formas:
//  - "HP ASAP CON APP" / "MEDTRONIC SCHEDULED CON APP": el cliente va antes de ASAP/SCHEDULED y la ciudad en "PER <lugar>".
//  - "NUOVO SERVIZIO ASAP" / "NUOVO SERVIZIO SCHEDULATO PER LUNEDI": el cliente es la linea siguiente y la ciudad la que sigue al cliente
//    (si esa linea es la zona "MILANO" o un dato, no hay ciudad).
const findClienteMensaje = (lines) => {
  const all = messageLines(lines).slice(0, 8);
  for (let i = 0; i < all.length; i += 1) {
    const m = new RegExp(`^(.+?)\\s+${TIPO_WORD}\\b`, "i").exec(all[i]);
    if (!m) continue;
    const candidate = m[1].trim();
    if (!/^(nuovo|new)\b/i.test(candidate)) return { cliente: candidate, ciudad: null };
    const cliente = all[i + 1] && !ES_OTRO_DATO.test(all[i + 1]) ? all[i + 1] : null;
    const next = cliente ? all[i + 2] : null;
    return { cliente, ciudad: next && !ES_OTRO_DATO.test(next) ? next : null };
  }
  return { cliente: null, ciudad: null };
};

// Cliente: "Customer EMC2" (portal) o el del mensaje interno.
const findCliente = (flat, lines) => {
  const m = new RegExp(`\\bCustomer\\s*[:=]?\\s*(.+?)${NEXT_LABEL}`, "i").exec(flat);
  if (m && m[1].trim()) return m[1].trim();
  return findClienteMensaje(lines).cliente;
};

// Si el texto no dice el tipo (el portal casi nunca trae "Service Level") se deduce de lo lejos que queda la ETA: hasta ASAP_MAX_HORAS desde ahora
// es ASAP (urgente) y mas alla, SCHEDULED (programado para otro momento). Con la ETA ya pasada (mas de una hora) no se puede saber. Es solo una
// sugerencia: en la pantalla se puede cambiar.
const ASAP_MAX_HORAS = 8;
const deducirTipo = (eta, now) => {
  const horas = (eta.getTime() - now.getTime()) / 3600000;
  if (horas < -1) return { tipo: null, horas };
  return { tipo: horas <= ASAP_MAX_HORAS ? "ASAP" : "SCHEDULED", horas };
};

// Numero de la zona del mensaje interno: una linea "ROMA 2" / "MILANO 12" o "ASSEGNATO ROMA 4". Solo el de la zona del servicio (Roma 1..10, Milano 1..18).
const ZONA_NUMEROS = { DHL_ROMA: { zona: "ROMA", max: 10 }, DHL_MILANO: { zona: "MILANO", max: 18 } };
const findAplicativo = (lines, servicio) => {
  const cfg = ZONA_NUMEROS[servicio];
  if (!cfg) return null;
  const m = new RegExp(`(?:^|\\n)\\s*(?:(?:e\\s+)?assegnato\\s+(?:a\\s+)?)?${cfg.zona}\\s+(\\d{1,2})\\s*(?=\\n|$)`, "i").exec(lines);
  const n = m ? Number(m[1]) : 0;
  return n >= 1 && n <= cfg.max ? `${cfg.zona}_${n}` : null;
};

// --- AB Service: lugares del mensaje ---
// Un mensaje de AB Service nombra donde se retira y donde se entrega ("Ritiro: Via ... / Consegna: Via ... 20100 Milano"). Se leen las lineas con
// etiqueta (la direccion puede seguir en las lineas de abajo) y despues el servidor las localiza (Google, con cache) para confirmar que existen.
const ETIQUETA_RITIRO = /^(?:ritiro(?:\s+presso)?|ritirare|prelievo|pick\s*-?\s*up|partenza|origine|da)\s*[:\-–]\s*(.*)$/i;
const ETIQUETA_CONSEGNA = /^(?:consegna(?:\s+presso)?|consegnare|delivery|destinazione|arrivo|a)\s*[:\-–]\s*(.*)$/i;
const OTRA_ETIQUETA = /^(?:ritiro|ritirare|prelievo|pick|partenza|origine|da|consegna|consegnare|delivery|destinazione|arrivo|a|eta|km|totale|order|ordine|shipment|aut|note|a chi|chi)\s*[:\-–]/i;

// El deposito de AB Service (Romanengo): de ahi salen todos sus servicios. Va ya localizado (sus coordenadas estan en constants/salidaPorDefecto.js).
const LUGAR_AB = { rol: "ritiro", texto: "AB Service (magazzino di Romanengo)", fijo: true };

// "Ship To Address" (calle, puede venir en dos lineas) y "Ship To Postal Code" (CAP) del texto del portal. null si no estan.
const findCalle = (flat) => new RegExp(`\\bShip To Address\\s*[:=]?\\s*(.+?)${NEXT_LABEL}`, "i").exec(flat)?.[1]?.trim() || null;
// Pais de la entrega ("Ship To Country Code FRANCE" / "Ship To Country FR") en codigo ISO. null si no esta o no se reconoce.
const findPais = (flat) => parsePais(new RegExp(`\\bShip To Country(?:\\s+Code)?\\s*[:=]?\\s*(.+?)${NEXT_LABEL}`, "i").exec(flat)?.[1]);
const findCap = (flat) => new RegExp(`\\bShip To Postal Code\\s*[:=]?\\s*(.+?)${NEXT_LABEL}`, "i").exec(flat)?.[1]?.trim() || null;

// Texto del portal: la direccion de entrega son "Ship To Address", "Ship To Postal Code", "Ship To City" y la provincia (que el portal pone en "Ship To Country").
const lugarDeEntregaPortal = (flat, ciudad) => {
  const direccion = new RegExp(`\\bShip To Address\\s*[:=]?\\s*(.+?)${NEXT_LABEL}`, "i").exec(flat)?.[1]?.trim();
  if (!direccion) return null;
  const cap = /\bShip To Postal Code\s*[:=]?\s*(\d{4,5})/i.exec(flat)?.[1];
  const provincia = /\bShip To Country(?:\s+Code)?\s*[:=]?\s*([A-Z]{2})\b/.exec(flat)?.[1];
  const lugar = [direccion, [cap, ciudad].filter(Boolean).join(" "), provincia].filter(Boolean).join(", ");
  return { rol: "consegna", texto: lugar };
};

const findLugares = (lines) => {
  const all = messageLines(lines);
  const lugares = [];
  for (let i = 0; i < all.length; i += 1) {
    const ritiro = ETIQUETA_RITIRO.exec(all[i]);
    const consegna = ritiro ? null : ETIQUETA_CONSEGNA.exec(all[i]);
    const m = ritiro ?? consegna;
    if (!m) continue;
    let texto = m[1].trim();
    // La direccion sigue abajo: si la etiqueta esta sola, hasta 3 lineas; si ya trae calle, solo la linea del CAP ("20100 Milano").
    let extra = 0;
    for (let j = i + 1; j < all.length && extra < 3; j += 1) {
      const next = all[j];
      if (OTRA_ETIQUETA.test(next) || ES_OTRO_DATO_MENSAJE.test(next)) break;
      if (texto && !/^\d{5}\b/.test(next)) break;
      texto = `${texto} ${next}`.trim();
      extra += 1;
      i = j;
    }
    if (texto) lugares.push({ rol: ritiro ? "ritiro" : "consegna", texto });
  }
  return lugares;
};

// Ciudad de una direccion: la que sigue al CAP ("20100 Milano"), o el ultimo tramo despues de una coma.
const ciudadDeLugar = (texto) => {
  const conCap = /\b\d{5}\s+([^,\n(]+)/.exec(texto);
  if (conCap) return cityName(conCap[1].trim());
  const partes = texto.split(",").map((p) => p.trim());
  const ultima = partes.at(-1);
  if (partes.length > 1 && ultima && !/\d/.test(ultima)) return cityName(ultima);
  return !/\d/.test(texto) && texto.split(/\s+/).length <= 3 ? cityName(texto) : null;
};

// --- Extra Piazza ---
// No tienen un formato fijo, asi que se buscan las piezas por separado:
//  - Codigo: "S20602391" (puede haber dos: "S20602375 / S20602381") o el del giro "26WCIMXP0134810", en las primeras lineas. Es el codigo del servicio.
//  - Dia y hora: "DOMANI ORE 9", "Date: 30th Oct - ... ORE 00.30", "LAINATE ORE 7.30 / domani 28 oct", "PER DOMANI 24/10". La hora es la de "ORE"; el dia,
//    una fecha escrita ("28 oct", "24/10"), "domani" (solo si va con la hora o al inicio de una linea: "Da consegnare domani" no cuenta) u hoy.
//  - Lugares: "ritiro: ...", "Luogo di ritiro: ...", "Ritiro" + direccion en las lineas de abajo, "CONSEGNA / COMSEGNA ...", "e portarli ...", o la linea
//    "Battaglino a Peschiera" que va antes de la consegna. "+ INTRODUZIONE MXP" es la entrega (ingreso de la mercancia en el aeropuerto). En los giros de Lainate ("26WCIMXP...") el ritiro es el punto de salida y la entrega son las
//    varias paradas de la lista ("Giro (4 tappe)").
// No se lee ni el cliente, ni el tipo, ni el km (los pone una persona) ni el chofer.
const CODIGO_EXTRA = /\b(?:S\d{7,9}|\d{2}[A-Z]{3,}[A-Z0-9]*\d{4,})\b/g;
const ES_CODIGO = new RegExp(CODIGO_EXTRA.source);
const MES_EXTRA =
  "(?:gen(?:naio)?|feb(?:braio)?|mar(?:zo)?|apr(?:ile)?|mag(?:gio)?|may|giu(?:gno)?|jun(?:e)?|lug(?:lio)?|jul(?:y)?|ago(?:sto)?|aug(?:ust)?|set(?:tembre)?|sep(?:t(?:ember)?)?|ott(?:obre)?|oct(?:ober)?|nov(?:embre|ember)?|dic(?:embre)?|dec(?:ember)?)";
const MES_NUM = { gen: 1, feb: 2, mar: 3, apr: 4, mag: 5, may: 5, giu: 6, jun: 6, lug: 7, jul: 7, ago: 8, aug: 8, set: 9, sep: 9, ott: 10, oct: 10, nov: 11, dic: 12, dec: 12 };
const DIA_PALABRA = "(?:lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica|domani|oggi)";
const LINEA_DE_LISTA = /^\d{9}/;
const CARGA = /^\d+\s*(?:x\s*)?(?:colli|collo|pallet|bancal\w*|casse?|box(?:es)?|valigie|kg|kgs)\b|\b(?:pallet|colli|kgs?|cms?)\b/i;
const ES_ETIQUETA_EXTRA = /^(?:(?:luogo\s+di\s+)?ritiro|co[mn]segn[ae]|consegnare|da\s+consegnare|(?:e\s+)?portarli|(?:\+\s*)?introduzione|date\s*:|eta\b|km\b)/i;
// Notas que siguen a una direccion y ya no son parte de ella ("RIF: ...", "DOCS SACI", "ATTIVARE LOGGER", "+ ...").
const ES_NOTA_EXTRA = /^(?:rif\b|ref\b|docs?\b|attivare\b|note\b|\+)/i;
// Lo que sigue a "Ritiro" a veces no es el lugar sino que se retira ("RITIRO MERCE DA INSERIRE NELLE BOX"): el lugar viene en las lineas de abajo.
const ES_QUE_SE_RETIRA = /^(?:(?:la|il|i|le)\s+)?(?:merce|materiale|campioni)\b/i;
// Aeropuertos escritos solo por su sigla -> el nombre que el mapa encuentra (MXP y LIN son los atajos de destino del formulario).
const AEROPUERTOS = { mxp: "Malpensa Cargo City", lin: "Linate Aeroporto Dogana" };
const ES_RUIDO_EXTRA = /^(?:nuovo\s+servizio|(?:loading|delivery|unloading)\s+address\s*:?|door|con\s+\w+|com\s+\w+|cassonato|[A-Z]{2}\d{3}[A-Z]{2})$/i;

const sinAcento = (t) => t.normalize("NFD").replace(/\p{M}/gu, "");

// Primero las primeras lineas; si ahi no hay ninguno (un saludo o un correo antes), un "S20602862" o un "26WCIMXP0153112" en cualquier parte.
const CODIGO_EXTRA_SUELTO = /\b(?:S\d{8}|\d{2}WCI[A-Z]*\d{4,})\b/g;
const findCodigosExtra = (all) => {
  const buscar = (lineas, patron) => [...new Set(lineas.flatMap((l) => l.match(patron) ?? []))];
  const arriba = buscar(all.slice(0, 5), CODIGO_EXTRA);
  return arriba.length ? arriba : buscar(all, CODIGO_EXTRA_SUELTO);
};

// El codigo del servicio de un Extra Piazza, tal como esta en su texto (con dos, unidos con " / "). null si no trae ninguno.
export const codigoExtraDeTexto = (texto) => findCodigosExtra(messageLines(cleanText(texto))).join(" / ") || null;

// Fecha y hora de un Extra Piazza (ver arriba). Solo se mira el texto de antes de la lista de paradas, para no tomar las fechas de la tabla.
const antesDeLaLista = (lines) => {
  const todos = lines.split("\n");
  const corte = todos.findIndex((l) => LINEA_DE_LISTA.test(l.trim()));
  return (corte >= 0 ? todos.slice(0, corte) : todos).join("\n");
};

// La hora escrita antes de la lista, en minutos: "ORE 9.30", o en un giro la de la salida ("LAINATE 8.30"). null si no hay.
const horaDeCabecera = (texto, giro) => {
  const m = /\bORE\s*(\d{1,2})(?:\s*[.:]\s*(\d{2}))?(?!\d)/i.exec(texto) ?? (giro ? HORA_SALIDA_GIRO.exec(texto) : null);
  return m && +m[1] <= 23 ? +m[1] * 60 + Number(m[2] ?? 0) : null;
};

export const horaSalidaDelGiro = (texto) => horaDeCabecera(antesDeLaLista(cleanText(texto)), true);

// La ETA de un giro es la hora limite de su ultima entrega o retiro: el final de la franja mas tarde de las paradas ("14.30-15" son las 15:00).
// La hora de salida no es la ETA; la vuelta tampoco cuenta. En minutos (mas de 1440 = al dia siguiente, giros que salen de noche); null si ninguna
// parada trae hora.
export const limiteDelGiro = (paradas, salida = null) => {
  const finales = paradas
    .map((p) => /(\d{1,2})(?:[:.](\d{2}))?(?:\s*TAX)?\s*$/i.exec(p.hora ?? ""))
    .filter((m) => m && +m[1] <= 23)
    .map((m) => +m[1] * 60 + Number(m[2] ?? 0))
    .map((fin) => (salida >= 18 * 60 && fin < salida ? fin + 1440 : fin));
  return finales.length ? Math.max(...finales) : null;
};

const findEtaExtra = (lines, now, avisos, { giro = false, paradas = [] } = {}) => {
  const texto = antesDeLaLista(lines);
  const salida = horaDeCabecera(texto, giro);
  const minutos = giro ? limiteDelGiro(paradas, salida) : salida;
  if (minutos == null) return null;

  const [ty, tm, td] = romeDay(now).split("-").map(Number);
  const candidatos = [];
  for (const m of texto.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})(?!\d)/g)) {
    if (+m[1] >= 1 && +m[1] <= 31 && +m[2] >= 1 && +m[2] <= 12) candidatos.push({ i: m.index, d: +m[1], mo: +m[2] });
  }
  for (const m of sinAcento(texto).matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th|°)?\\s+(?:di\\s+)?(${MES_EXTRA})\\b`, "gi"))) {
    if (+m[1] >= 1 && +m[1] <= 31) candidatos.push({ i: m.index, d: +m[1], mo: MES_NUM[m[2].toLowerCase().slice(0, 3)] });
  }
  candidatos.sort((a, b) => a.i - b.i);

  let day;
  if (candidatos.length) {
    const { d, mo } = candidatos[0];
    let year = ty;
    // Una fecha que ya paso hace mas de medio año es del año que viene (un mensaje de diciembre que habla de enero).
    if (Date.UTC(year, mo - 1, d) < Date.UTC(ty, tm - 1, td) - 180 * 86400000) year += 1;
    day = `${year}-${pad(mo)}-${pad(d)}`;
  } else if (new RegExp(`(?:^|\\n)\\s*(?:per\\s+)?domani\\b|\\bdomani\\s+ore\\b`, "i").test(texto)) {
    day = new Date(Date.UTC(ty, tm - 1, td + 1)).toISOString().slice(0, 10);
  } else {
    day = romeDay(now);
    avisos.push("L'ETA contiene solo l'ora: si è supposto oggi.");
  }
  if (minutos >= 1440) day = new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  return romeLocalToDate(day, `${pad(Math.floor(minutos / 60) % 24)}:${pad(minutos % 60)}`);
};

// Valor de un lugar: sin la hora ("ORE 18"), las palabras de dia ("lunedi", "domani") ni el "per".
const limpiarLugar = (v) =>
  sinAcento(v ?? "") === ""
    ? ""
    : v
        .replace(/\bORE\s*\d{1,2}(?:\s*[.:]\s*\d{2})?/gi, " ")
        .replace(new RegExp(`\\b${DIA_PALABRA}\\b`, "gi"), " ")
        .replace(/(?<!\d)\d{1,2}\/\d{1,2}(?!\d)/g, " ")
        .replace(new RegExp(`(?<!\\d)\\d{1,2}(?:st|nd|rd|th)?\\s+${MES_EXTRA}\\b`, "gi"), " ")
        .replace(/^\s*(?:per|presso)\b/i, " ")
        .replace(/\s+/g, " ")
        .replace(/^[\s:.\-–]+|[\s:\-–]+$/g, "");

// El valor que sigue a una etiqueta; si esta vacio o es corto, las lineas de abajo que siguen siendo del lugar (direccion partida en varias lineas).
const lugarDesdeEtiqueta = (all, i, valor, { max }) => {
  const partes = [];
  const limpio = limpiarLugar(valor);
  const primero = ES_QUE_SE_RETIRA.test(limpio) ? "" : limpio;
  if (primero && !CARGA.test(primero)) partes.push(primero);
  else if (primero) return null;
  for (let j = i + 1; j < all.length && partes.length < max; j += 1) {
    const l = all[j];
    if (ES_ETIQUETA_EXTRA.test(l) || ES_NOTA_EXTRA.test(l) || (ES_RUIDO_EXTRA.test(l) && !/^(?:loading|delivery|unloading)/i.test(l))) break;
    if (/^(?:loading|delivery|unloading)\s+address\s*:?$/i.test(l)) continue;
    if (LINEA_DE_LISTA.test(l) || (/^\d/.test(l) && !/^\d{5}\b/.test(l)) || /^ore\b/i.test(l) || CARGA.test(l) || l.split(" ").length > 8) break;
    const limpia = limpiarLugar(l);
    if (!limpia) break;
    partes.push(limpia);
    // Con un valor ya en la propia linea, solo se acepta una linea mas (el nombre de la ciudad).
    if (primero) break;
  }
  return partes.length ? partes.join(", ") : null;
};

const findLugaresExtra = (all, giro) => {
  let ritiro = null;
  let consegna = null;
  let iConsegna = -1;
  for (let i = 0; i < all.length; i += 1) {
    const l = all[i];
    if (giro) break;
    if (!ritiro) {
      const m = /^(?:luogo\s+di\s+)?ritiro\b[\s:.\-–]*(.*)$/i.exec(l);
      if (m) {
        ritiro = lugarDesdeEtiqueta(all, i, m[1], { max: 4 });
        continue;
      }
    }
    if (!consegna) {
      const m = /^(?:co[mn]segn[ae]|consegnare|da\s+consegnare|(?:e\s+)?portarli(?:\s+(?:a|al|in))?(?:\s+magazzino)?|(?:\+\s*)?introduzione(?:\s+(?:a|al|in|presso))?)\b[\s:.\-–]*(.*)$/i.exec(l);
      if (m) {
        consegna = lugarDesdeEtiqueta(all, i, m[1], { max: 2 });
        iConsegna = i;
      }
    }
  }
  // "Battaglino a Peschiera": sin etiqueta de ritiro, la linea de lugar que va justo antes de la consegna.
  if (!giro && !ritiro && iConsegna > 0) {
    for (let j = iConsegna - 1; j >= 0; j -= 1) {
      const l = all[j];
      const limpia = limpiarLugar(l);
      if (!limpia || ES_RUIDO_EXTRA.test(l) || ES_ETIQUETA_EXTRA.test(l) || ES_CODIGO.test(l) || CARGA.test(l) || /^\d/.test(l) || limpia.split(" ").length > 6) continue;
      ritiro = limpia;
      break;
    }
  }
  return { ritiro, consegna: AEROPUERTOS[consegna?.toLowerCase()] ?? consegna };
};

// Giro (26WCIMXP...): el punto de salida es la primera linea con un lugar (sin la hora ni el dia), y las paradas son las lineas de la lista.
// La hora escrita al final de la linea de salida, sin "ORE": "LAINATE 8.30".
const HORA_AL_FINAL = /\s+(?:alle\s+|h\.?\s*)?\d{1,2}[.:]\d{2}\s*$/i;
const HORA_SALIDA_GIRO = /^[^\n\d]*\p{L}{3}[^\n\d]*?\s(\d{1,2})[.:](\d{2})[ \t]*$/mu;

const findSalidaGiro = (all) => {
  for (const l of all) {
    if (LINEA_DE_LISTA.test(l)) break;
    if (ES_CODIGO.test(l) || ES_RUIDO_EXTRA.test(l)) continue;
    const limpia = limpiarLugar(l).replace(HORA_AL_FINAL, "");
    // "LAINATE" en un giro es la base de World Courier / Cencora (el atajo del formulario).
    if (limpia && /\p{L}{3}/u.test(limpia) && limpia.split(" ").length <= 8) return /^lainate$/i.test(limpia) ? "Lainate World Courier/Cencora" : limpia;
  }
  return null;
};

// De donde sale el giro segun su texto, sin las lineas que agrega la app ("Magazzino: ...", "Ritiro: ...").
export const salidaDelGiro = (texto) => findSalidaGiro(messageLines(cleanText(texto)).filter((l) => !/^(?:magazzino|ritiro)\s*:/i.test(l)));

// Lineas de la lista de un giro: "718310838   CONSEGNA   CASANOVA LONATI   12   G12S4+TT+CMS" (numero, ritiro o consegna, lugar, hora y notas en columnas).
// El lugar es la primera columna sin las siglas de la estacion o del corriere, que quedan como referencia ("PAVIA   WC MXP" -> Pavia + WC MXP).
const SIGLAS_PARADA = /\b(?:UPS|BRU|WC|MXP|LIN|FCO|DHL|TNT|FEDEX)\b/gi;
const HORA_PARADA = /(?:^|\s)(\d{1,2}(?:[:.]\d{2})?\s*-\s*\d{1,2}(?:[:.]\d{2})?(?:\s*TAX\b)?|\d{1,2}(?:[:.]\d{2})?(?:\s*TAX\b)?)(?=\s|$)/i;

export const paradasDelGiro = (text) =>
  cleanText(text)
    .split("\n")
    .map((l) => l.replace(/[*_]/g, " ").trim())
    .filter((l) => LINEA_DE_LISTA.test(l))
    .map((linea) => {
      const m = /^(\d{9,})\s*(ritiro|co[mn]segna)?[\s:\-–]*(.*)$/i.exec(linea);
      const resto = m?.[3] ?? "";
      const hora = HORA_PARADA.exec(resto);
      const columnas = (hora ? resto.slice(0, hora.index) : resto.split(/\s{2,}|\t/).slice(0, 2).join("  "))
        .split(/\s{2,}|\t/)
        .map((c) => c.trim())
        .filter(Boolean);
      const donde = columnas.join(" ");
      const pueblo = (columnas[0] ?? "").replace(SIGLAS_PARADA, " ").replace(/\s+/g, " ").trim();
      const referencia = pueblo ? donde.replace(new RegExp(pueblo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ").replace(/\s+/g, " ").trim() : "";
      return {
        numero: m?.[1] ?? null,
        tipo: /^ritiro$/i.test(m?.[2] ?? "") ? "ritiro" : "consegna",
        lugar: pueblo ? titleCase(pueblo) : donde || "?",
        referencia: referencia || null,
        hora: hora?.[1].replace(/\s+/g, " ") ?? null,
      };
    });

const parseExtraPiazza = (lines, now) => {
  const avisos = [];
  const all = messageLines(lines);
  const codigos = findCodigosExtra(all);
  const giro = /^\d{2}[A-Z]{3,}/.test(codigos[0] ?? "");
  let ritiro;
  let consegna;
  let paradas = [];
  if (giro) {
    ritiro = findSalidaGiro(all);
    paradas = paradasDelGiro(lines);
    consegna = paradas.length ? `Giro (${paradas.length} tappe)` : null;
    if (paradas.length > MAX_PARADAS) avisos.push(`Il giro ha ${paradas.length} tappe e nel servizio ne stanno ${MAX_PARADAS}: controlla le paradas con la descrizione.`);
  } else {
    ({ ritiro, consegna } = findLugaresExtra(all, false));
  }
  const eta = findEtaExtra(lines, now, avisos, { giro, paradas });
  // "Fate un servizio domani" sin hora: sin fecha de retiro el servicio quedaria en el dia de hoy.
  if (!eta && /\bdomani\b/i.test(lines)) avisos.push("Il testo dice DOMANI ma senza ora: metti l'ETA con la data di domani, altrimenti il servizio resta nel giorno di oggi.");

  if (!ritiro) avisos.push('Luogo di ritiro non trovato (scrivilo come "Ritiro: via ... città").');
  if (!consegna) avisos.push('Luogo di consegna non trovato (scrivilo come "Consegna: via ... città").');
  if (!eta) avisos.push("ETA non trovata.");

  const lugares = [ritiro && { rol: "ritiro", texto: ritiro }, consegna && !giro && { rol: "consegna", texto: consegna }].filter(Boolean);
  return {
    descripcion: lines,
    codigo: codigos.join(" / ") || null,
    // Extra Piazza (Milano y Roma) no tiene Shipment ni Order: no se devuelven ni se piden.
    shipment: null,
    orderNumero: null,
    cliente: null,
    clienteId: null,
    tipoPedido: null,
    tipoOrigen: null,
    ciudad: consegna,
    ritiro,
    paradas,
    eta,
    km: null,
    aplicativo: null,
    lugares,
    avisos,
  };
};

// Mercancia: "1 PARTE" / "3 COLLI" / "2 PALLET" -> bultos; "Weight 12.5" / "120 KG" -> peso; "120x80x100" -> dimensiones.
export const parseMercancia = (lines) => {
  const bultos = /(?:^|\n)\s*(\d{1,4})\s*(?:x\s*)?(?:part[ei]|coll[oi]|pallets?|bancal[ei]|scatol[ae]|box(?:es)?|cass[ae])\b/i.exec(lines);
  const peso = /\bWeight\s*[:=]?\s*(\d+(?:[.,]\d+)?)/i.exec(lines) ?? /(?:^|[\s:])(\d+(?:[.,]\d+)?)\s*(?:kg|kgs)\b/i.exec(lines);
  const dimensiones = /(\d{1,4}\s*[x×]\s*\d{1,4}(?:\s*[x×]\s*\d{1,4})+(?:\s*cm)?)/i.exec(lines);
  // "3X 45X45X45 10 KG L'UNA": tres cajas de 45x45x45, y el peso es de cada una.
  const cajas = /(?:^|\n)\s*(\d{1,3})\s*x\s+(\d{1,4}(?:\s*[x×]\s*\d{1,4}){2}(?:\s*cm)?)/i.exec(lines);
  const cantidad = cajas ? Number(cajas[1]) : bultos ? Number(bultos[1]) : null;
  const cadaUno = /\bkgs?\b\.?\s*(?:l['’]\s*un[oa]|cad\b|cadaun[oa]|each)/i.test(lines);
  const kilos = peso ? Number(peso[1].replace(",", ".")) : null;
  const medidas = cajas?.[2] ?? dimensiones?.[1];
  return {
    bultos: cantidad,
    pesoKg: kilos != null && cadaUno && cantidad ? kilos * cantidad : kilos,
    dimensiones: medidas ? medidas.replace(/\s+/g, "") : null,
  };
};

// Distancia de edicion (letras cambiadas, faltantes o sobrantes): para reconocer un nombre mal tipeado.
const distancia = (a, b) => {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
};
// Cuantas letras de diferencia se perdonan: nada en nombres cortos (EMC2 no es EMC3), una en los medianos, dos en los largos.
const tolerancia = (n) => (n < 5 ? 0 : n < 9 ? 1 : 2);

// El unico candidato claramente mas parecido a "wanted" (null si ninguno o si hay empate).
const masParecido = (wanted, candidatos, nombreDe) => {
  const tol = tolerancia(wanted.length);
  if (!tol) return null;
  let mejor = null;
  let empate = false;
  for (const c of candidatos) {
    const d = distancia(wanted, norm(nombreDe(c)));
    if (d > tol) continue;
    if (!mejor || d < mejor.d) {
      mejor = { c, d };
      empate = false;
    } else if (d === mejor.d && nombreDe(c) !== nombreDe(mejor.c)) empate = true;
  }
  return mejor && !empate ? mejor.c : null;
};

// Lo que la app fue aprendiendo de los servicios ya cargados (ver lectorAprendido.service.js): { clientes: Map(nombre del texto -> id de cliente), ciudades: [nombres] }.
// Cliente del texto -> el de tu lista (por nombre; sin diferencias de mayusculas, acentos ni espacios). null si no hay uno claro.
export const matchClient = (name, clients, aprendido = null) => {
  if (!name) return null;
  const wanted = norm(name);
  if (!wanted) return null;
  const exact = clients.find((c) => norm(c.nombre) === wanted);
  if (exact) return exact;
  // "EMC2 ITALIA" vs "EMC2": uno contiene al otro como palabras completas, y solo si es unico.
  const contained = clients.filter((c) => {
    const n = norm(c.nombre);
    return n && (` ${n} `.includes(` ${wanted} `) || ` ${wanted} `.includes(` ${n} `));
  });
  if (contained.length === 1) return contained[0];
  // Como la oficina ya lo escribio antes con ese mismo nombre del texto, y como se escribe casi igual (un error de tipeo).
  const alias = aprendido?.clientes?.get(wanted);
  const porAlias = alias ? clients.find((c) => c.id === alias) : null;
  if (porAlias) return porAlias;
  return masParecido(wanted, clients, (c) => c.nombre);
};

// La ciudad del texto con la ortografia que ya se uso en servicios anteriores ("MILANOO" -> "Milano"). Sin parecido claro, queda como vino.
const ciudadConocida = (ciudad, conocidas = []) => {
  if (!ciudad || !conocidas.length) return ciudad;
  const wanted = norm(ciudad);
  return conocidas.find((c) => norm(c) === wanted) ?? masParecido(wanted, conocidas, (c) => c) ?? ciudad;
};

// El cliente que escribe un texto ya guardado (para aprender cuales nombres del texto corresponden a que cliente).
export const clienteDelTexto = (text) => {
  const lines = cleanText(text);
  return findCliente(` ${lines.replace(/\s+/g, " ")} `, lines);
};

// text: el texto pegado. clients: [{ id, nombre }] (para reconocer al cliente). now: para completar la fecha cuando solo viene la hora.
export const parseServicioTexto = (text, { clients = [], now = new Date(), servicio = "DHL_MILANO", aprendido = null } = {}) => {
  const avisos = [];
  const lines = cleanText(text);
  if (servicio === "EXTRA_PIAZZA") return parseExtraPiazza(lines, now);
  const flat = ` ${lines.replace(/\s+/g, " ")} `;

  const esAb = servicio === "AB_SERVICE";
  // "SHIPMENT" tambien con el error de tipeo habitual ("SHIPMEMT"). El mensaje de la oficina a veces trae Shipment y Order cruzados ("ORDER 171434512 /
  // SHIPMEMT 1167746741"): cada numero va donde corresponde por su forma. DHL: Shipment de 9 cifras que empieza por 16 o 17, Order de 10 que empieza por 116.
  // AB Service: Shipment 182xxxxxx, Order 0xxxxxxxx.
  let shipment = /\bShipm\w{1,5}\s*#?\s*[:.]?\s*(\d{6,})/i.exec(flat)?.[1] ?? null;
  let orderNumero = /\bOrder\s*#?\s*[:.]?\s*(\d{6,})/i.exec(flat)?.[1] ?? null;
  const formaShipment = esAb ? /^182\d{6}$/ : /^1[67]\d{7}$/;
  const formaOrder = esAb ? /^0\d{8}$/ : /^116\d{7}$/;
  const cruzados =
    (shipment && formaOrder.test(shipment) && !formaShipment.test(shipment)) || (orderNumero && formaShipment.test(orderNumero) && !formaOrder.test(orderNumero));
  if (cruzados) [shipment, orderNumero] = [orderNumero, shipment];
  // AB Service es siempre del cliente AB: si el texto no dice otro, se da por AB.
  const clienteTexto = findCliente(flat, lines) ?? (esAb ? "AB" : null);
  const client = matchClient(clienteTexto, clients, aprendido);
  const tipoPedido = findTipo(flat, avisos);
  const ciudadTexto = ciudadConocida(findCity(flat, lines), aprendido?.ciudades);
  const calle = findCalle(flat);
  const cap = findCap(flat);
  const pais = findPais(flat);
  // AB Service: la recogida es el deposito de AB; la entrega, la direccion del texto (portal) o la linea "Consegna: ...".
  const portal = esAb ? lugarDeEntregaPortal(flat, ciudadTexto) : null;
  const etiquetados = esAb && !portal ? findLugares(lines) : [];
  const lugares = esAb ? [LUGAR_AB, ...(portal ? [portal] : etiquetados.filter((l) => l.rol === "consegna"))] : [];
  const entrega = lugares.find((l) => l.rol === "consegna");
  const ciudad = ciudadTexto ?? (entrega ? ciudadDeLugar(entrega.texto) : null);
  const eta = findEta(flat, now, avisos);
  const km = findKm(lines);
  const aplicativo = findAplicativo(lines, servicio);

  // Tipo: el que dice el texto o, si no lo dice, el deducido de la ETA ("tipoOrigen": de donde sale).
  let tipo = tipoPedido;
  let tipoOrigen = tipoPedido ? "texto" : null;
  if (!tipo && eta) {
    const deducido = deducirTipo(eta, now);
    if (deducido.tipo) {
      tipo = deducido.tipo;
      tipoOrigen = "eta";
      avisos.push(`Il tipo non è nel testo: dedotto ${tipo} perché l'ETA è ${deducido.horas < 1 ? "tra meno di 1 h" : `tra ${Math.round(deducido.horas)} h`}. Cambialo se non è così.`);
    } else {
      avisos.push("Il tipo non è nel testo e l'ETA è già passata: non si può dedurre (ASAP o SCHEDULED).");
    }
  }

  // Las navette (HP, COLT: "NAVETTA SETTALA", "Navetta Ferrera") nunca traen Shipment ni Order: sin esos datos no se avisa; si estan, se usan.
  const navetta = /navett/i.test(flat);
  if (!shipment && !navetta) avisos.push("Shipment non trovato.");
  if (!orderNumero && !navetta) avisos.push("Order non trovato.");
  if (!clienteTexto) avisos.push("Cliente non trovato.");
  else if (!client && clients.length) avisos.push(`Il cliente "${clienteTexto}" non esiste nella tua lista: scegline uno o crealo prima di accettare.`);
  if (!tipo && !eta) avisos.push("Tipo (ASAP o SCHEDULED) non trovato.");
  if (!ciudad) avisos.push("Città non trovata.");
  if (!eta) avisos.push("ETA non trovata.");
  if (esAb && !entrega) avisos.push("Luogo di consegna non trovato (scrivilo come \"Consegna: via ... CAP città\").");

  return {
    descripcion: lines,
    shipment,
    orderNumero,
    cliente: client?.nombre ?? clienteTexto,
    clienteId: client?.id ?? null,
    tipoPedido: tipo,
    tipoOrigen,
    ciudad,
    calle,
    cap,
    pais,
    eta,
    km,
    aplicativo,
    lugares,
    avisos,
  };
};

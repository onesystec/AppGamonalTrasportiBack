// El bot que aprende a llenar los formularios. No usa IA ni internet: trabaja sobre el texto que leyo el telefono.
//
// Como aprende: en cada foto confirmada busca donde aparecia en el texto el valor que el chofer dio por bueno y anota que
// palabras lo rodeaban (lo de la izquierda, la linea de arriba, la altura en el papel...). Con muchas fotos, para cada dato
// sabe que candidato tiene "pinta" de ser el correcto (Bayes ingenuo sobre los candidatos). Sin ejemplos no propone nada.

export const CAMPOS = {
  MANCATO: ["numero", "fecha", "hora", "costo", "sitioWeb", "entrada", "salida", "targa"],
  CARBURANTE: ["numero", "fecha", "hora", "monto", "litros", "precioLitro", "metodo", "direccion", "targa"],
  OTRO: ["tipo", "fecha", "hora", "monto", "direccion"],
};
// Sin estos no alcanza: se pide la IA.
export const OBLIGATORIOS = {
  MANCATO: ["numero", "fecha", "hora", "targa", "costo"],
  CARBURANTE: ["fecha", "hora", "monto", "metodo"],
  OTRO: ["fecha", "monto"],
};
export const MUESTRAS_PARA_GRADUAR = 50;
export const ACIERTO_PARA_GRADUAR = 0.98;

const EMISORES = [
  ["AUTOSTRADE", /AUTOSTRADE PER L|ASPI\b|AUTOSTRADE\.IT/],
  ["SERRAVALLE", /SERRAVALLE/],
  ["BREBEMI", /BREBEMI|A35/],
  ["PEDEMONTANA", /PEDEMONTANA/],
  ["SATAP", /SATAP|ASTM/],
  ["AUTOVIE", /AUTOVIE|AUTOSTRADE ALTO ADRIATICO/],
  ["CAV", /CONCESSIONI AUTOSTRADALI VENETE/],
  ["BRENNERO", /BRENNERO/],
];

const limpio = (s) => String(s ?? "").toUpperCase().replace(/\s+/g, " ").trim();
const dos = (n) => String(n).padStart(2, "0");

export const normalizarValor = (campo, valor) => {
  if (valor === null || valor === undefined || valor === "") return null;
  const s = String(valor).trim();
  if (campo === "monto" || campo === "costo") {
    const n = Number(s.replace(/\s|€/g, "").replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n.toFixed(2) : null;
  }
  if (campo === "targa" || campo === "numero") return s.toUpperCase().replace(/\s+/g, "") || null;
  if (campo === "litros" || campo === "precioLitro") {
    const n = Number(s.replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n.toFixed(3) : null;
  }
  // Textos libres: sin mayusculas, puntos ni comas de por medio.
  if (["direccion", "entrada", "salida", "tipo"].includes(campo)) return s.toUpperCase().replace(/[^A-Z0-9\u00C0-\u00DC]+/g, " ").trim() || null;
  if (campo === "metodo" || campo === "sitioWeb") return s.toLowerCase().replace(/\s+/g, " ").replace(/\/+$/, "");
  if (campo === "hora") {
    const m = s.match(/^(\d{1,2}):(\d{2})/);
    return m ? `${dos(m[1])}:${m[2]}` : null;
  }
  return s;
};

const fechaIso = (d, m, a) => {
  const anio = a.length === 2 ? 2000 + Number(a) : Number(a);
  if (anio < 2020 || anio > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${anio}-${dos(m)}-${dos(d)}`;
};

// Cada buscador devuelve [{ valor, inicio, fin }] dentro de una linea.
const porPatron = (patron, leer) => (linea) =>
  [...linea.matchAll(patron)]
    .map((m) => ({ valor: leer(m), inicio: m.index, fin: m.index + m[0].length }))
    .filter((c) => c.valor !== null);

const importes = porPatron(/(?<![\d.,/:-])(\d{1,4})\s?[.,]\s?(\d{2})(?![\d]|[./:-]\d)/g, (m) => {
  const n = Number(`${m[1]}.${m[2]}`);
  return n > 0 ? n.toFixed(2) : null;
});

// Textos libres: lo que va despues de "ETIQUETA:" o la linea entera; el bot aprende cual es cual.
const textoLibre = (linea) => {
  const inicio = linea.indexOf(":") + 1;
  const valor = linea.slice(inicio).trim();
  return (valor.match(/[A-Z\u00C0-\u00DC]/g)?.length ?? 0) >= 3 ? [{ valor, inicio, fin: linea.length }] : [];
};

const BUSCADORES = {
  litros: porPatron(/(?<![\d.,])(\d{1,3})[.,](\d{2,3})(?!\d)/g, (m) => `${m[1]}.${m[2]}`),
  precioLitro: porPatron(/(?<![\d.,])([1-3])[.,](\d{3})(?!\d)/g, (m) => `${m[1]}.${m[2]}`),
  direccion: porPatron(/(?<![A-Z])(?:VIA|VIALE|V\.LE|PIAZZA|P\.ZZA|CORSO|C\.SO|STRADA|LARGO|LOC\.|AUTOSTRADA|S\.S\.|S\.P\.)[\s.].{3,}$/g, (m) => m[0]),
  entrada: textoLibre,
  salida: textoLibre,
  tipo: textoLibre,
  monto: importes,
  costo: importes,
  fecha: porPatron(/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/g, (m) => fechaIso(Number(m[1]), Number(m[2]), m[3])),
  hora: porPatron(/(?<![\d:])([01]?\d|2[0-3])(?::|(?<=ORE\s\d{1,2})\.)([0-5]\d)(?!\d)/g, (m) => `${dos(m[1])}:${m[2]}`),
  targa: porPatron(/(?<![A-Z0-9])([A-Z]{2})\s?(\d{3})\s?([A-Z]{2})(?![A-Z0-9])/g, (m) => `${m[1]}${m[2]}${m[3]}`),
  numero: porPatron(/(?<![A-Z0-9])[A-Z0-9][A-Z0-9/.-]{5,}[A-Z0-9](?![A-Z0-9])/g, (m) => {
    const t = m[0];
    if ((t.match(/\d/g)?.length ?? 0) < 4) return null;
    if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(t) || /^[A-Z]{2}\d{3}[A-Z]{2}$/.test(t)) return null;
    return t;
  }),
  sitioWeb: porPatron(/(?:HTTPS?:\/\/)?(?:WWW\.)?[A-Z0-9-]{3,}(?:\.[A-Z0-9-]+)*\.(?:IT|COM|EU)(?:\/[A-Z0-9/_-]*)?/g, (m) => m[0].toLowerCase().replace(/\/+$/, "")),
};

const palabras = (s) => s.match(/[A-ZÀ-Ü€]{2,}/g) ?? [];

export const analizar = (texto) => {
  const lineas = String(texto ?? "").toUpperCase().split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const todo = lineas.join(" ");
  const emisor = EMISORES.find(([, re]) => re.test(todo))?.[0] ?? null;
  return { lineas, todo, emisor };
};

// La gasolinera se reconoce por su nombre entre las que ya se cargaron alguna vez.
export const buscarMetodo = (texto, metodos = []) => {
  const plano = ` ${limpio(texto).replace(/[^A-Z0-9]+/g, " ")} `;
  return (
    [...metodos]
      .sort((a, b) => b.length - a.length)
      .find((m) => {
        const n = limpio(m).replace(/[^A-Z0-9]+/g, " ").trim();
        return n.length >= 2 && plano.includes(` ${n} `);
      }) ?? null
  );
};

// Muchos tickets no dicen la marca, solo la empresa que gestiona la estacion (los de Tamoil dicen "GIOCA SNC"). La
// relacion se aprende de las fotos confirmadas: la partita IVA y las palabras de la cabecera identifican a la estacion.
const CORRIENTES = new Set(["STAZIONE", "SERVIZIO", "SERVIZI", "CARBURANTI", "CARBURANTE", "GASOLIO", "DIESEL"]);
const huellas = (texto) => {
  const cabecera = analizar(texto).lineas.slice(0, 6).join(" ");
  const palabrasCabecera = (cabecera.match(/[A-ZÀ-Ü]{5,}/g) ?? []).filter((p) => !CORRIENTES.has(p));
  return new Set([...palabrasCabecera, ...(cabecera.match(/(?<!\d)\d{11}(?!\d)/g) ?? [])]);
};

export const aprenderEmisores = (ejemplos) => {
  const mapa = new Map();
  for (const { textoOcr, final } of ejemplos) {
    if (!textoOcr || !final?.metodo) continue;
    for (const h of huellas(textoOcr)) mapa.set(h, (mapa.get(h) ?? new Set()).add(String(final.metodo).trim()));
  }
  return mapa;
};

// Solo cuentan las huellas vistas con una unica marca; hacen falta dos palabras, o la partita IVA.
export const metodoPorEmisor = (texto, mapa) => {
  if (!mapa?.size) return null;
  const puntos = new Map();
  for (const h of huellas(texto)) {
    const marcas = mapa.get(h);
    if (marcas?.size !== 1) continue;
    const [marca] = marcas;
    puntos.set(marca, (puntos.get(marca) ?? 0) + (/^\d{11}$/.test(h) ? 2 : 1));
  }
  const [primero, segundo] = [...puntos.entries()].sort((a, b) => b[1] - a[1]);
  return primero && primero[1] >= 2 && primero[1] > (segundo?.[1] ?? 0) ? primero[0] : null;
};

export const formatoDe = (tipo, texto, metodos, modelo) =>
  (tipo === "CARBURANTE" ? (buscarMetodo(texto, metodos) ?? metodoPorEmisor(texto, modelo?.emisores))?.toUpperCase() : analizar(texto).emisor) ??
  "GENERICO";

const candidatos = (campo, doc) => {
  const buscar = BUSCADORES[campo];
  if (!buscar) return [];
  const lista = [];
  doc.lineas.forEach((linea, i) => {
    for (const c of buscar(linea)) {
      const valor = normalizarValor(campo, c.valor);
      if (!valor) continue;
      const rasgos = new Set();
      palabras(linea.slice(0, c.inicio)).slice(-3).forEach((p) => rasgos.add(`izq:${p}`));
      palabras(linea.slice(c.fin)).slice(0, 1).forEach((p) => rasgos.add(`der:${p}`));
      palabras(doc.lineas[i - 1] ?? "").slice(-4).forEach((p) => rasgos.add(`arr:${p}`));
      rasgos.add(`altura:${Math.min(3, Math.floor((i / Math.max(1, doc.lineas.length)) * 4))}`);
      lista.push({ valor, rasgos });
    }
  });
  if (!lista.length) return lista;
  lista[0].rasgos.add("primero");
  lista[lista.length - 1].rasgos.add("ultimo");
  if (campo === "monto" || campo === "costo") {
    const mayor = Math.max(...lista.map((c) => Number(c.valor)));
    lista.forEach((c) => Number(c.valor) === mayor && c.rasgos.add("mayor"));
  }
  if (lista.every((c) => c.valor === lista[0].valor)) lista.forEach((c) => c.rasgos.add("unico"));
  return lista;
};

const conEmisor = (rasgos, emisor) => (emisor ? [...rasgos, ...[...rasgos].map((r) => `${emisor}|${r}`)] : [...rasgos]);

// ejemplos: [{ textoOcr, final }] confirmados por el chofer.
export const entrenar = (tipo, ejemplos) => {
  const modelo = {};
  for (const campo of CAMPOS[tipo]) modelo[campo] = { si: 0, no: 0, rasgosSi: new Map(), rasgosNo: new Map() };
  for (const { textoOcr, final } of ejemplos) {
    if (!textoOcr || !final) continue;
    const doc = analizar(textoOcr);
    for (const campo of CAMPOS[tipo]) {
      const correcto = normalizarValor(campo, final[campo]);
      if (!correcto || !BUSCADORES[campo]) continue;
      const lista = candidatos(campo, doc);
      if (!lista.some((c) => c.valor === correcto)) continue; // el telefono no lo leyo: de esta foto no se aprende este dato
      const m = modelo[campo];
      for (const c of lista) {
        const bien = c.valor === correcto;
        m[bien ? "si" : "no"] += 1;
        const tabla = bien ? m.rasgosSi : m.rasgosNo;
        for (const r of conEmisor(c.rasgos, doc.emisor)) tabla.set(r, (tabla.get(r) ?? 0) + 1);
      }
    }
  }
  if (tipo === "CARBURANTE") modelo.emisores = aprenderEmisores(ejemplos);
  return modelo;
};

// Devuelve { valores: {campo: valor}, seguridad: {campo: 0..1} }.
export const predecir = (tipo, texto, modelo, { metodos = [] } = {}) => {
  const doc = analizar(texto);
  const valores = {};
  const seguridad = {};
  for (const campo of CAMPOS[tipo]) {
    if (campo === "metodo") {
      const metodo = buscarMetodo(texto, metodos) ?? metodoPorEmisor(texto, modelo.emisores);
      if (metodo) Object.assign(valores, { metodo }), (seguridad.metodo = 0.95);
      continue;
    }
    const m = modelo[campo];
    const lista = candidatos(campo, doc);
    if (!m?.si || !lista.length) continue;
    const puntos = lista.map((c) => {
      let p = Math.log((m.si + 1) / (m.no + 1));
      for (const r of conEmisor(c.rasgos, doc.emisor)) {
        p += Math.log(((m.rasgosSi.get(r) ?? 0) + 0.5) / (m.si + 1)) - Math.log(((m.rasgosNo.get(r) ?? 0) + 0.5) / (m.no + 1));
      }
      return p;
    });
    const porValor = new Map();
    lista.forEach((c, i) => porValor.set(c.valor, Math.max(porValor.get(c.valor) ?? -Infinity, puntos[i])));
    const orden = [...porValor.entries()].sort((a, b) => b[1] - a[1]);
    const tope = orden[0][1];
    const suma = orden.reduce((t, [, p]) => t + Math.exp(p - tope), 0);
    valores[campo] = orden[0][0];
    seguridad[campo] = 1 / suma;
  }
  return { valores, seguridad };
};

// El bot acerto si tiene bien todo lo obligatorio y, ademas, todo lo que la IA habia leido bien en esa misma foto
// (lo que ni la IA pudo leer, como una targa que no esta impresa, no se le puede exigir).
export const acerto = (tipo, propuesta, final, propuestaIa) =>
  CAMPOS[tipo].every((c) => {
    const real = normalizarValor(c, final?.[c]);
    const exigible = OBLIGATORIOS[tipo].includes(c) || (real !== null && normalizarValor(c, propuestaIa?.[c]) === real);
    return !exigible || (real !== null && normalizarValor(c, propuesta?.[c]) === real);
  });

// Las ultimas 50 confirmadas de un tipo y formato. El bot habia propuesto ANTES de conocer la respuesta, asi que mide de verdad.
export const rendimiento = (tipo, recientes) => {
  const ultimas = recientes.slice(0, MUESTRAS_PARA_GRADUAR);
  const bien = ultimas.filter((l) => acerto(tipo, l.propuestaBot, l.final, l.propuestaIa)).length;
  const acierto = ultimas.length ? bien / ultimas.length : 0;
  return { muestras: ultimas.length, acierto, graduado: ultimas.length >= MUESTRAS_PARA_GRADUAR && acierto >= ACIERTO_PARA_GRADUAR };
};

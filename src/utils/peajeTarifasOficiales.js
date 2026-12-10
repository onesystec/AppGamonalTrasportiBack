// Tarifas por km de las concesionarias de autopistas de Italia (como las que muestra Waze): el peaje es km recorridos x tarifa por km de la
// concesionaria y de la clase del vehiculo (A = 2 ejes de menos de 1,30 m en el eje delantero: autos y furgoncitos; B = 2 ejes de mas de 1,30 m:
// furgones altos), mas IVA 22%, redondeado a 0,10 EUR.
//
// Todos los valores son EUR por km YA CON IVA (y con el sobrecanon de ANAS). Salen de documentos oficiales; "verificado" dice si se leyo del
// documento de la concesionaria o si es un dato de terceros que hay que confirmar. Los km de un pago se estiman con la distancia en linea recta
// entre las dos casetas (no hay km de autopista en el catalogo), asi que el resultado es una aproximacion.

export const CLASES = ["A", "B"];

// Por que clase paga cada categoria de vehiculo de la flota (ver enum CategoriaVehiculo). Sin categoria se supone A (no sobreestimar).
export const claseDeCategoria = (categoria) => (categoria === "H1_L1" || categoria === "H2_L2" || categoria === "CASONATO" ? "B" : "A");

const iva = (neto, anas) => Math.round((neto + anas) * 1.22 * 100000) / 100000;

const aprox = (nombre, eurKm, fuente, extra = {}) => ({
  nombre,
  A: eurKm,
  // La clase B se supone un 3,5 % mas cara (la fuente habla de 2 % a 5 %).
  B: eurKm == null ? null : Math.round(eurKm * 1.035 * 100000) / 100000,
  verificado: false,
  fuente: `valor aproximado: ${fuente}`,
  ...extra,
});

export const TARIFAS_OFICIALES = {
  // Autostrade per l'Italia: la red mas grande (A1, A4, A7, A8, A9, A10, A12, A13, A14, A16, A23, A26...). Pianura / montagna segun la tratta.
  ASPI: {
    nombre: "Autostrade per l'Italia",
    A: 0.07869,
    B: 0.08054,
    montana: { A: 0.09315, B: 0.09536 },
    verificado: true,
    fuente: "autostrade.it, tarifas con IVA al 1/1/2026",
  },
  // Autostrada del Brennero A22: llano al sur de Trento, montana al norte.
  A22: {
    nombre: "Autostrada del Brennero (A22)",
    A: 0.06412,
    B: 0.06564,
    montana: { A: 0.07592, B: 0.0777 },
    verificado: true,
    fuente: "autobrennero.it, tarifas con IVA al 1/1/2026",
  },
  // Brebemi A35 (Milano-Brescia): mas cara que el resto. Tarifa de llano, neta + sobrecanon + IVA (tabla de su Toll Domain Statement 2025).
  BREBEMI: {
    nombre: "Brebemi (A35)",
    A: 0.22837,
    B: 0.27256,
    verificado: true,
    fuente: "Brebemi, tarifas aplicables desde 8/8/2024 con IVA (sin la actualizacion 2026)",
  },
  // Milano Serravalle - Milano Tangenziali: la A7 y cada tangenziale tienen su tarifa. Neta + sobrecanon ANAS (0,006) + IVA, vigentes desde 1/1/2024.
  SERRAVALLE_A7: { nombre: "Milano Serravalle (A7)", A: iva(0.05066, 0.006), B: iva(0.05192, 0.006), verificado: true, fuente: "Milano Serravalle, tarifas desde 1/1/2024" },
  TANGENZIALE_EST: { nombre: "Tangenziale Est de Milano", A: iva(0.12306, 0.006), B: iva(0.12622, 0.006), verificado: true, fuente: "Milano Serravalle, tarifas desde 1/1/2024" },
  TANGENZIALE_NORD: { nombre: "Tangenziale Nord de Milano", A: iva(0.12035, 0.006), B: iva(0.12345, 0.006), verificado: true, fuente: "Milano Serravalle, tarifas desde 1/1/2024" },
  TANGENZIALE_OVEST: { nombre: "Tangenziale Ovest de Milano", A: iva(0.05323, 0.006), B: iva(0.0546, 0.006), verificado: true, fuente: "Milano Serravalle, tarifas desde 1/1/2024" },
  // ---- Tablas oficiales leidas de la pagina o del documento de la concesionaria (IVA y sobrecanon ANAS incluidos) ----
  SATAP_A4: {
    nombre: "SATAP (A4 Torino-Milano)",
    A: 0.13975, // promedio de Torino-Novara Est (0,13794) y Novara Est-Milano (0,14155)
    B: 0.14315,
    verificado: true,
    fuente: "satapweb.it, tarifas unitarias 2026 con IVA (promedio de sus dos tramos)",
  },
  A21: { nombre: "A21 Torino-Piacenza (ITP)", A: 0.08703, B: 0.08912, montana: { A: 0.103, B: 0.10549 }, verificado: true, fuente: "itpspa.it, tarifas desde 1/1/2025 (0 % de aumento en 2026)" },
  AUTOVIA_PADANA: { nombre: "Autovia Padana (A21 Piacenza-Brescia)", A: 0.07968, B: 0.08156, verificado: true, fuente: "autoviapadana.it, tarifas unitarias 2026 (coincide con el peaje real de calculadoras)" },
  A4_HOLDING: {
    nombre: "A4 Holding (Brescia-Padova)",
    A: iva(0.05067, 0.006),
    B: iva(0.05193, 0.006),
    verificado: true,
    fuente: "autobspd.it, tarifas unitarias desde 1/1/2025 (netas) + ANAS + IVA",
  },
  SAV: { nombre: "SAV Valle d'Aosta (A5 Quincinetto-Aosta)", A: iva(0.16848, 0.006), B: iva(0.16848 * 1.025, 0.006), verificado: true, fuente: "tabla del MIT, tarifa de montana 2024-25 + ANAS + IVA (B estimada)" },
  CAV: { nombre: "CAV (A4 Padova-Venezia / Passante)", A: 0.0649, B: 0.0666, verificado: true, fuente: "tabla del MIT, A 0,0649 con IVA al 1/1/2025 (B estimada)" },
  // ---- Derivadas por calculo inverso: peaje de un tramo completo (Telepass / calculadoras) dividido por sus km. Aproximadas. ----
  PARCHI: aprox("Strada dei Parchi (A24, A25)", 0.11, "calculo inverso: Roma Est-L'Aquila Ovest 11,60 EUR y Roma Est-Pescara 20,20 EUR (Telepass)"),
  CDT_A10: aprox("Concessioni del Tirreno (A10 Savona-Ventimiglia)", 0.13, "calculo inverso: 14,40 a 15,20 EUR por ~113 km (Telepass)"),
  FIORI: aprox("Autostrada dei Fiori (A6 Torino-Savona)", 0.105, "calculo inverso: 11,40 a 11,80 EUR por ~111 km (Telepass, UnipolMove)"),
  CISA: aprox("Autocamionale della Cisa (A15)", 0.14, "calculo inverso: 13,60 a 15,90 EUR por ~108 km (Telepass y calculadoras)"),
  PEDEMONTANA_LOMBARDA: aprox("Pedemontana Lombarda (A36, A59)", 0.15, "calculo inverso: A36 completa ~5 EUR por ~33 km (Telepass)"),
  CAS: aprox("Autostrade Siciliane (A18, A20)", 0.06, "calculo inverso: A18 3,70 EUR, A20 10,10 a 13,64 EUR (Telepass)"),
  RAV: aprox("RAV (A5 Aosta-Monte Bianco)", 0.35, "ultimo dato conocido: 28,3 c/km neto (Quattroruote) con IVA; sin confirmar"),
  // ---- Aproximados aportados por la oficina, sin documento ni calculo propio (solo para completar). ----
  TEEM: aprox("Tangenziale Esterna di Milano (A58)", 0.205, "dato aportado por la oficina (20 a 21 c/km); sin documento"),
  ALTO_ADRIATICO: aprox("Autostrade Alto Adriatico (A4, A23, A28)", 0.08, "dato aportado por la oficina; sin documento"),
  PEDEMONTANA_VENETA: aprox("Pedemontana Veneta (SPV)", 0.155, "dato aportado por la oficina; sin documento"),
  ASTI_CUNEO: aprox("Autostrada Asti-Cuneo (A33)", 0.115, "dato aportado por la oficina; sin documento"),
  // Sistemas abiertos: tarifa fija por barrera, sin importar los km.
  MERIDIONALI: aprox("Salerno-Pompei-Napoli (A3)", null, "dato aportado por la oficina; sin documento", { fijo: 2.25 }),
  TANGENZIALE_NAPOLI: aprox("Tangenziale di Napoli (A56)", null, "dato aportado por la oficina; sin documento", { fijo: 1 }),
};

// Referencia nacional cuando no se sabe la concesionaria o no se tiene su tarifa: la de Autostrade per l'Italia (la mayoria de la red).
export const TARIFA_REFERENCIA = "ASPI";

const sinTildes = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Casetas de Serravalle cuyo nombre indica que estan en una tangenziale (el resto de Serravalle es la A7).
const SERRAVALLE_TANGENZIALI = [
  [/agrate|sesto|cavenago|gessate|pessano|liscate/, "TANGENZIALE_EST"],
  [/terrazzano|rho|mesero|ghisolfa|melegnano|milano ovest/, "TANGENZIALE_OVEST"],
];

// Que tarifa corresponde a un pago de caseta: { clave, tarifa, montana } o null si no se la reconoce (se usa la de referencia).
export const tarifaDePago = (pago) => {
  const op = sinTildes(pago.op);
  if (!op) return null;
  const nombres = sinTildes(`${pago.d ?? ""} ${pago.h ?? ""}`);
  const lat = pago.a?.[0] ?? null;
  let clave = null;
  if (/brebemi/.test(op)) clave = "BREBEMI";
  else if (/teem|tangenziale esterna/.test(op)) clave = "TEEM";
  else if (/tangenziale di napoli/.test(op)) clave = "TANGENZIALE_NAPOLI";
  else if (/salerno pompei|autostrade meridionali/.test(op)) clave = "MERIDIONALI";
  else if (/strada dei parchi/.test(op)) clave = "PARCHI";
  else if (/satap|astm/.test(op)) clave = "SATAP_A4";
  else if (/ivrea torino piacenza|^itp$/.test(op)) clave = "A21";
  else if (/brescia verona vicenza|a4 holding/.test(op)) clave = "A4_HOLDING";
  else if (/^cav$|concessioni autostradali venete/.test(op)) clave = "CAV";
  else if (/alto adriatico|autovie/.test(op)) clave = "ALTO_ADRIATICO";
  else if (/autovia padana/.test(op)) clave = "AUTOVIA_PADANA";
  else if (/dei fiori/.test(op)) clave = "FIORI";
  else if (/ligure toscana/.test(op)) clave = null; // A12 Genova-Livorno: sin tarifa propia, usa la referencia
  // Concessioni del Tirreno opera la A10 (Savona-Ventimiglia, al oeste de Savona) y tambien la A11/A12 (Toscana): solo la A10 tiene tarifa propia.
  else if (/tirreno/.test(op)) clave = pago.a?.[1] != null && pago.a[1] < 8.7 ? "CDT_A10" : null;
  else if (/cisa/.test(op)) clave = "CISA";
  else if (/pedemontana lombarda/.test(op)) clave = "PEDEMONTANA_LOMBARDA";
  else if (/pedemontana veneta/.test(op)) clave = "PEDEMONTANA_VENETA";
  else if (/asti.?cuneo|asticuneo/.test(op)) clave = "ASTI_CUNEO";
  else if (/^sav$|autostrade valdostane/.test(op)) clave = "SAV";
  else if (/^rav$/.test(op)) clave = "RAV";
  else if (/siciliane/.test(op)) clave = "CAS";
  else if (/serravalle|tangenziali/.test(op)) {
    clave = SERRAVALLE_TANGENZIALI.find(([re]) => re.test(nombres))?.[1] ?? "SERRAVALLE_A7";
  } else if (/brenner|\ba22\b/.test(op)) clave = "A22";
  else if (/autostrade per l.? ?italia|^autostrade$|^autostade$|^autostrade italiane$|^aspi$/.test(op)) clave = "ASPI";
  if (!clave) return null;
  // A22 al norte de Trento es de montana (hay casetas desde Rovereto hacia Bolzano y Brennero).
  const montana = clave === "A22" && lat != null && lat >= 45.9;
  return { clave, tarifa: TARIFAS_OFICIALES[clave], montana };
};

// EUR por km de una tarifa para una clase.
export const eurPorKm = ({ tarifa, montana }, clase) => {
  const base = montana && tarifa.montana ? tarifa.montana : tarifa;
  return base[clase] ?? base.A;
};

export const tarifasParaMostrar = () =>
  Object.entries(TARIFAS_OFICIALES).map(([clave, t]) => ({
    clave,
    nombre: t.nombre,
    A: t.A,
    B: t.B,
    fijo: t.fijo ?? null,
    montanaA: t.montana?.A ?? null,
    montanaB: t.montana?.B ?? null,
    verificado: t.verificado,
    fuente: t.fuente,
  }));

// Concesionaria de peaje fijo por barrera (sistema abierto): no se empareja con otras casetas.
export const esSistemaAbierto = (operador) => {
  const r = tarifaDePago({ op: operador });
  return r?.tarifa.fijo != null;
};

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
  // Dato de terceros (facile.it, clase A): hay que confirmarlo con la tabla oficial de TEEM.
  TEEM: { nombre: "Tangenziale Esterna di Milano (A58)", A: 0.203, B: 0.203, verificado: false, fuente: "dato de terceros, sin confirmar" },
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
    montanaA: t.montana?.A ?? null,
    montanaB: t.montana?.B ?? null,
    verificado: t.verificado,
    fuente: t.fuente,
  }));

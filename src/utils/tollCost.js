// Peajes de un servicio: hay tres fuentes y los declarados siempre mandan.
//  - Mancatos: los avisos de mancato pagamento que se asignaron a este servicio (por fecha y hora del transito).
//    Son el dato real.
//  - Valor a mano: el campo "Peajes" del formulario del servicio, para cuando no hay ningun mancato asignado.
//    Los mancatos y el valor a mano nunca se suman (igual que el combustible, ver utils/fuelCost.js).
//  - Estimado: lo que costarian los peajes por los que paso el servicio (GPS o ruta planificada) en los tramos (ida / vuelta) donde el chofer
//    no subio nada ni declaro "sin peaje". Es un respaldo: en cuanto el chofer sube el mancato de ese tramo, el estimado de ese tramo desaparece
//    (ver peajesEstimados.service.js).
// Si hay mancatos asignados, mandan ellos; si no, vale lo cargado a mano; el estimado solo completa lo que falta.

const round2 = (value) => Math.round(value * 100) / 100;
const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export const effectiveTolls = ({ manual, mancatosTotal, mancatosCount, estimado = 0 }) => {
  const respaldo = round2(num(estimado));
  if (mancatosCount > 0) return { fuente: "MANCATOS", total: round2(num(mancatosTotal) + respaldo), estimado: respaldo };
  if (num(manual) > 0) return { fuente: "MANUAL", total: round2(num(manual) + respaldo), estimado: respaldo };
  if (respaldo > 0) return { fuente: "ESTIMADO", total: respaldo, estimado: respaldo };
  return { fuente: null, total: 0, estimado: 0 };
};

// Que tramos (ida / vuelta) ya estan cubiertos por algo que subio o declaro el chofer, y por lo tanto no se estiman. Un tramo esta cubierto si tiene
// un mancato asignado o si el chofer declaro "sin peaje" en ese sentido. Un mancato sin tramo cubre el primer tramo que todavia falte (igual que
// computeFaltantes). Si hay un valor a mano (sin mancatos), cubre todo: no se puede saber de que tramo es.
// counts: { mancatoIda, mancatoVuelta, mancatoSinTramo } (listados) o mancatos: [{ tramo }] (detalle); declared: { sinPeajeIda, sinPeajeVuelta }.
export const tollCoverage = ({ mancatos, counts, declared, manual }) => {
  let ida = mancatos ? mancatos.filter((m) => m.tramo === "IDA").length : (counts?.mancatoIda ?? 0);
  let vuelta = mancatos ? mancatos.filter((m) => m.tramo === "VUELTA").length : (counts?.mancatoVuelta ?? 0);
  let sinTramo = mancatos ? mancatos.filter((m) => !m.tramo).length : (counts?.mancatoSinTramo ?? 0);
  while (sinTramo > 0 && (ida === 0 || vuelta === 0)) {
    if (ida === 0) ida += 1;
    else vuelta += 1;
    sinTramo -= 1;
  }
  const todo = num(manual) > 0 && ida + vuelta + sinTramo === 0;
  return {
    ida: todo || ida > 0 || Boolean(declared?.sinPeajeIda),
    vuelta: todo || vuelta > 0 || Boolean(declared?.sinPeajeVuelta),
    motivoIda: ida > 0 ? "MANCATO" : declared?.sinPeajeIda ? "SIN_PEAJE" : todo ? "MANUAL" : null,
    motivoVuelta: vuelta > 0 ? "MANCATO" : declared?.sinPeajeVuelta ? "SIN_PEAJE" : todo ? "MANUAL" : null,
  };
};

// Para registros que traen la lista `mancatos: [{ costo }]` (finanzas): el mismo registro con `peajes` efectivo. Si el registro trae
// `peajesEstimadoEur` (ver attachPeajesEstimados), se suma como respaldo.
export const withEffectiveTolls = ({ mancatos, peajesEstimadoEur, peajesEstimado, ...record }) => ({
  ...record,
  peajes: effectiveTolls({
    manual: record.peajes,
    mancatosTotal: (mancatos ?? []).reduce((sum, m) => sum + Number(m.costo), 0),
    mancatosCount: mancatos?.length ?? 0,
    estimado: peajesEstimadoEur ?? 0,
  }).total,
});

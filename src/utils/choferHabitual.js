// Chofer habitual de un vehiculo, estimado con lo que alimenta la cronologia vehicular (servicios y declaraciones de vehiculo): el chofer que mas dias
// distintos lo uso en los ultimos HABITUAL_DIAS. Es una estimacion para mostrar, no asigna nada. eventos: [{ driver: { id, nombre, apellido }, fecha }]
export const HABITUAL_DIAS = 90;
const diaDe = (fecha) => fecha.toISOString().slice(0, 10);
export const estimarHabitual = (eventos) => {
  const porChofer = new Map();
  for (const e of eventos) {
    if (!e.driver || !e.fecha) continue;
    const item = porChofer.get(e.driver.id) ?? { driver: e.driver, dias: new Set(), ultimo: null };
    item.dias.add(diaDe(e.fecha));
    if (!item.ultimo || e.fecha > item.ultimo) item.ultimo = e.fecha;
    porChofer.set(e.driver.id, item);
  }
  const ranking = [...porChofer.values()].sort((a, b) => b.dias.size - a.dias.size || b.ultimo - a.ultimo);
  if (!ranking.length) return null;
  const top = ranking[0];
  const total = new Set(eventos.filter((e) => e.driver && e.fecha).map((e) => diaDe(e.fecha))).size;
  return {
    choferId: top.driver.id,
    nombre: `${top.driver.nombre} ${top.driver.apellido}`.trim(),
    dias: top.dias.size,
    diasConUso: total,
    ultimoUso: top.ultimo,
    ventanaDias: HABITUAL_DIAS,
  };
};


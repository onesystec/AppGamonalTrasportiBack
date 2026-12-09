import { COSTOS_ESTIMADOS_DEFAULT, COSTOS_ESTIMADOS_KEYS } from "../config/costosEstimados.js";
import { CATEGORIAS_VEHICULO } from "../config/faltantes.js";
import { getConfig, setConfig } from "../models/permiso.model.js";

const CLAVE = "costos.estimados";
const CACHE_MS = 60 * 1000;
let cache = null;

const merge = (saved) =>
  Object.fromEntries(
    COSTOS_ESTIMADOS_KEYS.map((key) => [key, typeof saved?.[key] === "number" && saved[key] >= 0 ? saved[key] : COSTOS_ESTIMADOS_DEFAULT[key]])
  );

export const getCostosEstimados = async () => {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const row = await getConfig(CLAVE);
  const value = merge(row?.valor);
  cache = { at: Date.now(), value };
  return value;
};

export const setCostosEstimados = async (values) => {
  const current = await getCostosEstimados();
  const next = merge({ ...current, ...Object.fromEntries(Object.entries(values).filter(([, v]) => typeof v === "number")) });
  await setConfig(CLAVE, next);
  cache = { at: Date.now(), value: next };
  return next;
};

// Consumo medio (litros cada 100 km) de una categoria de vehiculo: el punto medio de su rango. null si no tiene categoria.
export const consumoMedioL100 = (categoria) => {
  const c = categoria ? CATEGORIAS_VEHICULO[categoria] : null;
  return c ? (c.min + c.max) / 2 : null;
};

// Combustible aproximado de un servicio: km x consumo medio de la categoria de su vehiculo x precio del litro del combustible que usa.
// null si no se puede estimar (sin categoria, sin combustible cargado o sin km).
export const estimarCombustible = ({ km, categoria, combustible, costos }) => {
  const consumo = consumoMedioL100(categoria);
  const precio = combustible === "DIESEL" ? costos?.precioDieselEur : combustible === "BENZINA" ? costos?.precioBenzinaEur : null;
  if (consumo == null || precio == null || !(km > 0)) return null;
  const litros = (km * consumo) / 100;
  return { litros, costo: litros * precio };
};

import {
  getFinanzasResumenForActor,
  getGastosServiciosForActor,
  getPagoServiciosForActor,
  getPagosChoferesForActor,
  getPresenciasDataForActor,
  getKmRankingForActor,
} from "../services/finanzas.service.js";
import { buildPresenciasWorkbook, presenciasFileName } from "../services/presenciasExcel.service.js";
import { setKmhPagoForActor, setPagoAparteForActor } from "../services/velocidadPago.service.js";
import { getTarifasKm, setTarifasKm } from "../services/tarifas.service.js";
import { getCostosEstimados, setCostosEstimados } from "../services/costosEstimados.service.js";
import { invalidarTarifario, getTarifario } from "../services/peajesEstimados.service.js";
import { estadoRecalculoPeajes, iniciarRecalculoPeajes } from "../services/peajesBackfill.service.js";
import { tarifasParaMostrar } from "../utils/peajeTarifasOficiales.js";
import { getCategoriasPagoForActor, setCategoriaPagoForActor } from "../services/categoriaPago.service.js";
import { sharedForOffice } from "../utils/responseCache.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const resumen = asyncHandler(async (req, res) => {
  const result = await sharedForOffice("finanzas-resumen", req.user, req.query, () => getFinanzasResumenForActor(req.user, req.query));
  res.status(200).json({ success: true, data: { resumen: result } });
});

// Ranking de km de choferes y vehiculos: los mismos km que se pagan (ver getKmRankingForActor).
export const rankingKm = asyncHandler(async (req, res) => {
  const result = await sharedForOffice("finanzas-ranking-km", req.user, req.query, () => getKmRankingForActor(req.user, req.query));
  res.status(200).json({ success: true, data: { ranking: result } });
});

export const pagoServicios = asyncHandler(async (req, res) => {
  const result = await sharedForOffice("finanzas-pago-servicios", req.user, req.query, () => getPagoServiciosForActor(req.user, req.query));
  res.status(200).json({ success: true, data: { pagoServicios: result } });
});

export const pagos = asyncHandler(async (req, res) => {
  const result = await getPagosChoferesForActor(req.user, req.query);
  res.status(200).json({ success: true, data: { pagos: result } });
});

// Planilla de presencias del mes en Excel (una plaza por chofer con sus horas por dia).
export const presencias = asyncHandler(async (req, res) => {
  const data = await getPresenciasDataForActor(req.user, req.query);
  const buffer = await buildPresenciasWorkbook({ month: data.month, choferes: data.choferes, formato: req.query.formato });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${presenciasFileName(data.month)}"`);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).send(Buffer.from(buffer));
});

// Velocidad de pago (85, 90 o 95 km/h) de un chofer desde un mes.
export const velocidadPago = asyncHandler(async (req, res) => {
  const result = await setKmhPagoForActor(req.user, req.body);
  res.status(200).json({ success: true, data: { velocidadPago: result } });
});

// Calculo por categoria (Junior, Senior, Master): valores cambiados a mano por chofer en el mes.
export const getCategoriasPago = asyncHandler(async (req, res) => {
  const result = await getCategoriasPagoForActor(req.user, req.query);
  res.status(200).json({ success: true, data: { categorias: result } });
});

export const putCategoriaPago = asyncHandler(async (req, res) => {
  const result = await setCategoriaPagoForActor(req.user, req.body);
  res.status(200).json({ success: true, data: { categoria: result } });
});

export const pagoAparte = asyncHandler(async (req, res) => {
  const result = await setPagoAparteForActor(req.user, req.body);
  res.status(200).json({ success: true, data: { pagoAparte: result } });
});

export const gastosServicios = asyncHandler(async (req, res) => {
  const result = await getGastosServiciosForActor(req.user, req.query);
  res.status(200).json({ success: true, data: { gastos: result } });
});

export const getTarifas = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { tarifas: await getTarifasKm() } });
});

export const putTarifas = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { tarifas: await setTarifasKm(req.body) } });
});

export const getCostos = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { costos: await getCostosEstimados() } });
});

export const putCostos = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { costos: await setCostosEstimados(req.body) } });
});

// Tarifario aproximado de peajes (aprendido de los mancatos) y el estado del recalculo de los peajes de los servicios.
export const getPeajesTarifario = asyncHandler(async (req, res) => {
  if (req.query.refrescar === "1") invalidarTarifario();
  const t = await getTarifario();
  const tramos = Object.values(t.pares)
    .map((p) => ({ k: p.k, tramo: p.h ? `${p.d} → ${p.h}` : p.d, operador: p.op, tipo: p.tp, n: p.n, prom: p.prom, mediana: p.mediana, min: p.min, max: p.max }))
    .sort((a, b) => b.n - a.n || b.prom - a.prom);
  res.status(200).json({
    success: true,
    data: { generadoAt: t.generadoAt, observaciones: t.observaciones, usadas: t.usadas, eurKm: t.eurKm, unico: t.unico, porPago: t.porPago, tramos, oficiales: tarifasParaMostrar(), recalculo: estadoRecalculoPeajes() },
  });
});

export const postRecalcularPeajes = asyncHandler(async (req, res) => {
  res.status(202).json({ success: true, data: { recalculo: await iniciarRecalculoPeajes({ gps: req.body?.gps !== false }) } });
});

export const getRecalculoPeajes = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { recalculo: estadoRecalculoPeajes() } });
});

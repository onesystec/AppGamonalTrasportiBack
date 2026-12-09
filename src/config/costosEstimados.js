// Valores iniciales de los costos que el Resumen del dashboard ESTIMA (no vienen de un comprobante). Se pueden cambiar
// desde la app (Finanzas > Resumen > Costos estimados): estos son los que se usan si nunca se guardo nada.
//  - areaCEur: lo que cuesta cada Area C marcada como pagada en Finanzas (el sistema no guarda el importe de la entrada).
//  - precioBenzinaEur / precioDieselEur: precio del litro de cada combustible, para estimar el gasto de un servicio con sus km, el consumo de la
//    categoria de su vehiculo y el combustible que usa ese vehiculo.
export const COSTOS_ESTIMADOS_DEFAULT = {
  areaCEur: 7.5,
  precioBenzinaEur: 1.89,
  precioDieselEur: 2.17,
};
export const COSTOS_ESTIMADOS_KEYS = Object.keys(COSTOS_ESTIMADOS_DEFAULT);

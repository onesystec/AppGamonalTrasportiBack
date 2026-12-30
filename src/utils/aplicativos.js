// Ultimo Milano / Roma que uso cada chofer, para ofrecerlo primero al asignar. `filas` llega de la mas nueva a la mas vieja.
export const ultimosPorChofer = (filas) => {
  const ultimos = {};
  for (const { driverId, aplicativo } of filas) {
    if (!driverId || !aplicativo) continue;
    const zona = aplicativo.split("_")[0];
    (ultimos[driverId] ??= {})[zona] ??= aplicativo;
  }
  return ultimos;
};

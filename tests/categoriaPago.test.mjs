import assert from "node:assert/strict";
import test from "node:test";
import { calcularCategoriaPago, categoriaPorKm, esNavettaWizz, repartirCentavos, repartirPorServicio } from "../src/utils/categoriaPago.js";
import { tariffForMonth } from "../src/config/payRates.js";

const suma = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

test("pago por categoria: rige desde Octubre 2026 y no antes", () => {
  assert.equal(Boolean(tariffForMonth("2026-09").pagoPorCategoria), false);
  assert.equal(Boolean(tariffForMonth("2026-10").pagoPorCategoria), true);
  assert.equal(Boolean(tariffForMonth("2027-03").pagoPorCategoria), true);
});

test("categoria por km: Junior hasta 10.499, Senior desde 10.500, Master desde 12.500", () => {
  assert.equal(categoriaPorKm(0), "JUNIOR");
  assert.equal(categoriaPorKm(6799), "JUNIOR");
  assert.equal(categoriaPorKm(10500), "SENIOR");
  assert.equal(categoriaPorKm(12499), "SENIOR");
  assert.equal(categoriaPorKm(12500), "MASTER");
});

test("navette WIZZ: se reconoce por el cliente", () => {
  assert.equal(esNavettaWizz("WIZZ Fiumicino"), true);
  assert.equal(esNavettaWizz("wizz"), true);
  assert.equal(esNavettaWizz("Wizzard SRL"), false);
  assert.equal(esNavettaWizz(null), false);
});

// Casos reales de Pago a recibir (los mismos numeros que mostraba Resumen choferes antes de este cambio).
test("Kevin, Diciembre 2026: 4.812 km, 6 salidas, sin faltas -> 566,53 (factor 95, sin bonos)", () => {
  const c = calcularCategoriaPago({ km: 4812, salidas: 6, esperaHoras: 0, asistencia: { noTrabajados: 0 } });
  assert.equal(c.categoria, "JUNIOR");
  assert.equal(c.factor, 95);
  assert.equal(c.valores.conduccion, 506.53);
  assert.equal(c.valores.reperibilidad, 60);
  assert.equal(c.resultado, 566.53);
});

test("Kevin, Noviembre 2026: Master, 2 faltas -> sin bono de disponibilidad, con el de productividad -> 1.593,89", () => {
  const c = calcularCategoriaPago({ km: 13242, salidas: 10, esperaHoras: 0, asistencia: { noTrabajados: 2 } });
  assert.equal(c.categoria, "MASTER");
  assert.equal(c.valores.disponibilidad, 0);
  assert.equal(c.valores.productividad, 100);
  assert.equal(c.resultado, 1593.89);
});

test("Eduard, Noviembre 2026: Master con factor 95 guardado a mano, 2 h de espera -> 1.743,79", () => {
  const c = calcularCategoriaPago({ km: 15008, salidas: 5, esperaHoras: 2, asistencia: { noTrabajados: 2 } }, { factor: 95 });
  assert.equal(c.resultado, 1743.79);
});

test("cumple los objetivos (km de la categoria, 10 salidas, sin faltas): factor 85 y los dos bonos", () => {
  const c = calcularCategoriaPago({ km: 7000, salidas: 10, esperaHoras: 0, asistencia: { noTrabajados: 0 } });
  assert.equal(c.cumple, true);
  assert.equal(c.factor, 85);
  assert.equal(c.valores.disponibilidad, 100);
  assert.equal(c.valores.productividad, 100);
  assert.equal(c.resultado, round(7000 / 85 * 10) + 100 + 100 + 100);
});
const round = (v) => Math.round(v * 100) / 100;

test("lo guardado a mano pisa el valor automatico, campo por campo", () => {
  const c = calcularCategoriaPago(
    { km: 4812, salidas: 6, asistencia: { noTrabajados: 0 } },
    { categoria: "SENIOR", factor: 90, conduccion: 600, reperibilidad: null, ajuste: -25 }
  );
  assert.equal(c.categoria, "SENIOR");
  assert.equal(c.categoriaManual, true);
  assert.equal(c.factor, 90);
  assert.equal(c.valores.conduccion, 600);
  assert.equal(c.valores.reperibilidad, 60);
  assert.equal(c.resultado, 600 + 60 - 25);
});

test("navette WIZZ: 200 EUR cada una y sus km no entran en la conduccion (pero si en la categoria)", () => {
  const c = calcularCategoriaPago({ km: 3000, salidas: 0, navettas: 2, kmNavettas: 1000, asistencia: null });
  assert.equal(c.valores.conduccion, round(2000 / 95 * 10));
  assert.equal(c.pagoNavettas, 400);
  assert.equal(c.resultado, round(round(2000 / 95 * 10) + 400));
});

test("repartirCentavos: la suma da exactamente el importe, sin perder ni inventar centavos", () => {
  const r = repartirCentavos(100, [1, 1, 1]);
  assert.equal(suma(r), 100);
  assert.deepEqual([...r].sort(), [33.33, 33.33, 33.34]);
  assert.equal(suma(repartirCentavos(1234.57, [10.3, 55, 0, 7.7, 200])), 1234.57);
  assert.equal(suma(repartirCentavos(-25, [3, 5])), -25);
  assert.deepEqual(repartirCentavos(50, [0, 0, 0], [1]), [0, 50, 0]);
  assert.deepEqual(repartirCentavos(0, [1, 2]), [0, 0]);
});

test("repartirPorServicio: cada servicio recibe su parte y la suma es el resultado del chofer", () => {
  const calc = calcularCategoriaPago({ km: 7500, salidas: 10, esperaHoras: 3, navettas: 1, kmNavettas: 100, asistencia: { noTrabajados: 0 } }, { ajuste: -13.37 });
  const servicios = [
    { id: "a", km: 5000, navette: false, reperibilidad: true, esperaHoras: 2 },
    { id: "b", km: 2400, navette: false, reperibilidad: true, esperaHoras: 1 },
    { id: "c", km: 100, navette: true, reperibilidad: false, esperaHoras: 0 },
    { id: "d", km: 0, navette: false, reperibilidad: false, esperaHoras: 0, enViaje: true },
  ];
  const r = repartirPorServicio(calc, servicios);
  assert.equal(suma([...r.values()].map((x) => x.total)), calc.resultado);
  for (const x of r.values()) assert.equal(round(x.base + x.espera + x.reperibilidad), x.total);
  assert.equal(r.get("d").total, 0, "el servicio dentro de un viaje no recibe nada");
  assert.equal(r.get("c").espera + r.get("c").reperibilidad, 0);
  assert.ok(r.get("c").base >= 200, "la navette lleva su tarifa fija");
  assert.equal(suma([...r.values()].map((x) => x.espera)), calc.valores.esperas);
  assert.equal(suma([...r.values()].map((x) => x.reperibilidad)), calc.valores.reperibilidad);
});

test("repartirPorServicio: un importe manual sin km ni salidas se reparte por partes iguales entre los servicios propios", () => {
  const calc = calcularCategoriaPago({ km: 0, salidas: 0, asistencia: null }, { reperibilidad: 30, esperas: 10 });
  const r = repartirPorServicio(calc, [
    { id: "a", km: 0, navette: false, reperibilidad: false, esperaHoras: 0 },
    { id: "b", km: 0, navette: false, reperibilidad: false, esperaHoras: 0 },
    { id: "v", km: 0, navette: false, reperibilidad: false, esperaHoras: 0, enViaje: true },
  ]);
  assert.equal(r.get("a").reperibilidad + r.get("b").reperibilidad, 30);
  assert.equal(r.get("v").total, 0);
  assert.equal(suma([...r.values()].map((x) => x.total)), 40);
});

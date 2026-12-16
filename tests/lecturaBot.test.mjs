import assert from "node:assert/strict";
import { test } from "node:test";
import { acerto, entrenar, formatoDe, predecir, rendimiento } from "../src/services/lecturaBot.js";

// Un ticket con el importe correcto mezclado con otros importes y horas, como en la realidad.
const ticket = (total, litros, precio, dia, hora) => `ENI STATION MILANO
VIA ROMA 12
DATA ${dia}/11/2026 ORE ${hora}
LITRI ${litros}
PREZZO AL LITRO ${precio}
IVA 22% 9,02
TOTALE EURO ${total}
GRAZIE E ARRIVEDERCI`;

const ejemplos = Array.from({ length: 12 }, (_, i) => {
  const total = (40 + i * 3.17).toFixed(2);
  const dia = String(i + 1).padStart(2, "0");
  const hora = `${String(7 + i).padStart(2, "0")}:15`;
  return {
    textoOcr: ticket(total.replace(".", ","), "31,20", "1,749", dia, hora),
    final: { monto: total, fecha: `2026-11-${dia}`, hora, metodo: "Eni" },
  };
});

test("sin ejemplos el bot no inventa valores", () => {
  const { valores } = predecir("CARBURANTE", ticket("50,00", "30,00", "1,700", "03", "10:00"), entrenar("CARBURANTE", []), { metodos: ["Eni"] });
  assert.deepEqual(valores, { metodo: "Eni" });
});

test("aprende cual de los importes es el total", () => {
  const modelo = entrenar("CARBURANTE", ejemplos);
  // El total es MENOR que otro importe del ticket: no vale con tomar el mas grande.
  const texto = ticket("12,40", "99,50", "1,749", "21", "18:05");
  const { valores, seguridad } = predecir("CARBURANTE", texto, modelo, { metodos: ["Eni", "Q8"] });
  assert.equal(valores.monto, "12.40");
  assert.equal(valores.fecha, "2026-11-21");
  assert.equal(valores.hora, "18:05");
  assert.equal(valores.metodo, "Eni");
  assert.ok(seguridad.monto > 0.9);
  assert.ok(acerto("CARBURANTE", valores, { monto: "12,40", fecha: "2026-11-21", hora: "18:05", metodo: "eni" }));
});

test("el formato separa gasolineras y autopistas", () => {
  assert.equal(formatoDe("CARBURANTE", "Q8 EASY", ["Eni", "Q8"]), "Q8");
  assert.equal(formatoDe("MANCATO", "AUTOSTRADE PER L'ITALIA", []), "AUTOSTRADE");
  assert.equal(formatoDe("OTRO", "ferramenta", []), "GENERICO");
});

test("solo se gradua con 50 fotos y 98% de acierto", () => {
  const buena = { propuestaBot: { monto: "10.00", fecha: "2026-11-01" }, final: { monto: "10", fecha: "2026-11-01" } };
  const mala = { propuestaBot: { monto: "11.00", fecha: "2026-11-01" }, final: buena.final };
  assert.equal(rendimiento("OTRO", Array(49).fill(buena)).graduado, false);
  assert.equal(rendimiento("OTRO", Array(50).fill(buena)).graduado, true);
  assert.equal(rendimiento("OTRO", [mala, mala, ...Array(48).fill(buena)]).graduado, false);
});

test("aprende la entrada, la salida y la direccion", () => {
  const casellos = ["MILANO EST", "BERGAMO", "BRESCIA OVEST", "LODI", "PAVIA", "COMO SUD", "MONZA", "PIACENZA", "CREMA", "NOVARA"];
  const aviso = (i, a, b) => `RAPPORTO DI MANCATO PAGAMENTO\nENTRATA: ${a}\nUSCITA: ${b}\nPUNTO ASSISTENZA\nVIA DEI MILLE ${i + 1}`;
  const modelo = entrenar(
    "MANCATO",
    casellos.map((a, i) => {
      const b = casellos[(i + 3) % casellos.length];
      return { textoOcr: aviso(i, a, b), final: { entrada: a, salida: b } };
    })
  );
  const { valores } = predecir("MANCATO", aviso(20, "TORTONA", "VERCELLI EST"), modelo);
  assert.equal(valores.entrada, "TORTONA");
  assert.equal(valores.salida, "VERCELLI EST");
});

test("no se le exige al bot lo que ni la IA pudo leer", () => {
  const final = { monto: "10", fecha: "2026-11-01", direccion: "Via Roma 1" };
  const bot = { monto: "10.00", fecha: "2026-11-01" };
  assert.equal(acerto("OTRO", bot, final, { direccion: null }), true);
  assert.equal(acerto("OTRO", bot, final, { direccion: "VIA ROMA, 1" }), false);
});

test("aprende la marca de un ticket que no la dice", () => {
  const tamoil = "GIOCA SNC\nS.S 415 PAULLESE\nPESCHIERA BORROMEO\nPI E CF 03057720967\nCL.: GAMONAL TRASPORTI\nIMPORTO 46.82";
  const q8 = "STAZIONE DI SERVIZIO Q8EASY\nSERVIZI E GESTIONI ITALIA SRL\nS.S. SERENISSIMA KM 50\nCREMA\nTOTALE EUR 50,23";
  const modelo = entrenar("CARBURANTE", [{ textoOcr: tamoil, final: { metodo: "Tamoil" } }]);
  assert.equal(predecir("CARBURANTE", tamoil.replace("46.82", "78.33"), modelo, { metodos: ["Q8", "Tamoil"] }).valores.metodo, "Tamoil");
  assert.equal(predecir("CARBURANTE", q8, modelo, { metodos: ["Q8", "Tamoil"] }).valores.metodo, undefined);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { ultimosPorChofer } from "../src/utils/aplicativos.js";

test("de cada chofer queda el Milano y el Roma mas recientes", () => {
  const filas = [
    { driverId: "a", aplicativo: "MILANO_5" },
    { driverId: "b", aplicativo: "ROMA_2" },
    { driverId: "a", aplicativo: "MILANO_9" },
    { driverId: "a", aplicativo: "ROMA_1" },
    { driverId: "b", aplicativo: null },
  ];
  assert.deepEqual(ultimosPorChofer(filas), { a: { MILANO: "MILANO_5", ROMA: "ROMA_1" }, b: { ROMA: "ROMA_2" } });
});

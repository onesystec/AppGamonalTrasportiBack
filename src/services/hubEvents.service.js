import { randomUUID } from "node:crypto";
import { env } from "../config/env.js";
import { buildEvent, hubEventsConfigured, hubEventsUrl, signBody } from "../utils/hubEvents.js";

// Avisa al hub GMNL Logistic de cada cambio (quien hizo que). Es opcional: solo si HUB_URL y HUB_EVENTS_KEY estan definidos; si no,
// no hace nada. Un fallo del hub (caido, lento, clave mala) NUNCA rompe esta app: se ignora y se sigue.
export const hubEventsEnabled = () => hubConfiguredSafe();

const hubConfiguredSafe = () => hubEventsConfigured(env.HUB_URL, env.HUB_EVENTS_KEY);

export const emitHubEvent = (params) => {
  if (!hubConfiguredSafe()) return;
  // Sin await a proposito: la respuesta al usuario no espera al hub.
  void (async () => {
    try {
      const body = JSON.stringify(buildEvent({ ...params, id: `trasporti-${randomUUID()}` }));
      const timestamp = String(Math.floor(Date.now() / 1000));
      await fetch(hubEventsUrl(env.HUB_URL), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GMNL-App": "trasporti",
          "X-GMNL-Timestamp": timestamp,
          "X-GMNL-Signature": signBody(env.HUB_EVENTS_KEY, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      console.warn(`[hub] no se pudo avisar al hub (${error.message}); la app sigue igual`);
    }
  })();
};

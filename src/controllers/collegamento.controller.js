import {
  accettaCollegamento,
  impostaCondivisione,
  reinviaSolicitud,
  riceviAnnullo,
  riceviRichiesta,
  riceviScollega,
  riceviServizio,
  rifiutaCollegamento,
  rigeneraCodice,
  scollega,
  statoCollegamenti,
} from "../services/collegamento.service.js";
import { fotoDelRegistro, impostaAree, registriCondivisi } from "../services/collegamentoRegistri.service.js";
import { serviziInCorso } from "../services/collegamentoVivo.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

// Oficina
export const stato = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  ok(res, await statoCollegamenti(req));
});
export const rigenera = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  ok(res, await rigeneraCodice(req));
});
export const accetta = asyncHandler(async (req, res) => ok(res, { collegamento: await accettaCollegamento(req.user, req.params.id, req.body) }));
export const rifiuta = asyncHandler(async (req, res) => {
  await rifiutaCollegamento(req.user, req.params.id);
  res.status(204).send();
});
export const elimina = asyncHandler(async (req, res) => {
  await scollega(req.user, req.params.id);
  res.status(204).send();
});
export const condividi = asyncHandler(async (req, res) => ok(res, { collegamento: await impostaCondivisione(req.user, req.params.id, req.body.condividiServiziInCorso) }));
export const aree = asyncHandler(async (req, res) => ok(res, { areasCondivise: await impostaAree(req.params.id, req.body.areas) }));
export const reinvia = asyncHandler(async (req, res) => ok(res, await reinviaSolicitud(req.params.id)));

// API publica (la llama la otra app: sin sesion, por token)
export const pubRichiesta = asyncHandler(async (req, res) => ok(res, await riceviRichiesta(req.body), 201));
export const pubScollega = asyncHandler(async (req, res) => ok(res, await riceviScollega(req.collegamento)));
export const pubServizio = asyncHandler(async (req, res) => ok(res, await riceviServizio(req.collegamento, req.body)));
export const pubVivo = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  ok(res, await serviziInCorso(req.collegamento));
});
export const pubAnnullo = asyncHandler(async (req, res) => ok(res, await riceviAnnullo(req.collegamento, req.params.recordId, req.body)));
export const pubRegistri = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  ok(res, await registriCondivisi(req.collegamento, req.body));
});
export const pubFoto = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  ok(res, await fotoDelRegistro(req.collegamento, req.params.registroId));
});

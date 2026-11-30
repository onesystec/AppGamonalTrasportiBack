// Convierte la respuesta del hub GMNL Logistic (GET /api/v1/positions) al mismo formato que ya usa
// getVehicleLivePositions de Velocity Fleet: { targa, lat, lng, speed, speedUnit, ignition, direction, updatedAt: Date|null }.
const normalizeTarga = (value) => String(value ?? "").replace(/\s+/g, "").toUpperCase();

export const hubConfigured = (hubUrl, hubKey) => Boolean(String(hubUrl ?? "").trim() && String(hubKey ?? "").trim());

export const hubPositionsUrl = (hubUrl) => `${String(hubUrl).trim().replace(/\/+$/, "")}/api/v1/positions`;

export const mapHubPositions = (json) => {
  const list = Array.isArray(json?.positions) ? json.positions : null;
  if (!list) throw new Error("respuesta inesperada del hub");
  return list
    .filter((p) => p && p.targa && Number.isFinite(p.lat) && Number.isFinite(p.lng))
    .map((p) => ({
      targa: normalizeTarga(p.targa),
      lat: p.lat,
      lng: p.lng,
      speed: p.speed ?? null,
      speedUnit: p.speedUnit ?? null,
      ignition: p.ignition === true,
      direction: p.direction ?? null,
      updatedAt: p.updatedAt ? new Date(p.updatedAt) : null,
    }));
};

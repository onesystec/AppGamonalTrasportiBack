// Cliente de DHL Milano y AB Service cuando la oficina no lo escribe (misma regla que el bot de Telegram). En DHL Roma el cliente varia.
const palabras = (texto) => String(texto ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter(Boolean);

export const clientePorDefecto = ({ spedizzione, extrasPiazzaZona }, clientes) => {
  const buscadas = spedizzione === "AB_SERVICE" ? ["ab", "service"] : spedizzione === "DHL" && extrasPiazzaZona !== "ROMA" ? ["dhl"] : null;
  if (!buscadas) return null;
  const candidatos = clientes.filter((c) => {
    const nombre = palabras(c.nombre);
    return buscadas.every((palabra) => nombre.includes(palabra)) && !nombre.includes("roma");
  });
  return candidatos.length === 1 ? candidatos[0].id : null;
};

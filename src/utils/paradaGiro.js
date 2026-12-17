// Parada de un giro: "Pavia (UPS · consegna 718310190 · ore 11 TAX)". Lo que va entre parentesis son los datos de la linea del mensaje; en el mapa se busca
// solo lo de antes, asi la etiqueta puede ser detallada sin estropear la ubicacion (tambien al volver a guardar el servicio).
const DATOS = /\s*\([^()]*\b(?:ritiro|consegna)\b[^()]*\)\s*$/i;

export const sinDatosDeParada = (direccion) => String(direccion ?? "").replace(DATOS, "").trim() || String(direccion ?? "").trim();

// Lo que admite un servicio (ver record.validator.js).
export const MAX_PARADAS = 10;

export const etiquetaParada = ({ lugar, referencia, tipo, numero, hora }) => {
  const datos = [referencia, [tipo ?? "consegna", numero].filter(Boolean).join(" "), hora && `ore ${hora}`].filter(Boolean).join(" · ").replace(/[()]/g, " ");
  return `${String(lugar).slice(0, 120)} (${datos.slice(0, 75)})`;
};

// Las etiquetas de un giro, como maximo MAX_PARADAS: si hay mas, se juntan las del mismo lugar.
export const etiquetasDeGiro = (paradas) => {
  let lista = paradas;
  if (lista.length > MAX_PARADAS) {
    const porLugar = new Map();
    for (const p of paradas) {
      const clave = p.lugar.toLowerCase();
      const previa = porLugar.get(clave);
      if (!previa) porLugar.set(clave, { ...p });
      else previa.numero = [previa.numero, p.numero].filter(Boolean).join(" + ");
    }
    lista = [...porLugar.values()];
  }
  return lista.slice(0, MAX_PARADAS).map(etiquetaParada);
};

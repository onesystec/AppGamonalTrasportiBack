import { env } from "../config/env.js";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Datos de acceso de una persona nueva (o con contrasena nueva) creada en GMNL Logistic. Va a un responsable o admin, que se los da.
export const buildAccesoGmnlEmail = ({ nombrePersona, correoAcceso, clave, creadoPor }) => {
  const subject = `Acceso a ONE DRIVER Express para ${nombrePersona}`;
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #1f2933;">
      <h2>Acceso a ONE DRIVER Express</h2>
      <p>Se creo en GMNL Logistic${creadoPor ? ` (por ${esc(creadoPor)})` : ""} el acceso de <strong>${esc(nombrePersona)}</strong>. Entregale estos datos en persona o por un canal seguro:</p>
      <p>Usuario: <strong>${esc(correoAcceso)}</strong></p>
      <p>Contrasena: <code style="font-size: 20px; background: #eef2f1; padding: 6px 10px; border-radius: 6px;">${esc(clave)}</code></p>
      <p style="margin: 24px 0;">
        <a href="${env.APP_URL}" style="background: #1f6feb; color: #ffffff; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: bold;">Abrir ONE DRIVER Express</a>
      </p>
      <p>Al entrar, conviene que cambie la contrasena desde Perfil &gt; Contrasena. No reenvies este correo.</p>
    </div>
  `;
  const text = `Acceso a ONE DRIVER Express para ${nombrePersona}\nUsuario: ${correoAcceso}\nContrasena: ${clave}\n${env.APP_URL}\nAl entrar, conviene cambiar la contrasena desde Perfil > Contrasena.`;
  return { subject, html, text };
};

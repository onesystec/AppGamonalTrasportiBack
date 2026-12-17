# App Gamonal Trasporti — SERVIDOR (backend) · instrucciones para agentes de código

Este archivo es para cualquier asistente de código (ChatGPT/Codex, Claude u otros).
`CLAUDE.md` solo importa este archivo: las reglas se cambian aquí.

Servidor de la app de GAMONAL TRASPORTI (en los chats de Emerson: "gamonal driver express"):
personal y choferes, documentos, flota y vehículos, servicios/registros de transporte (DHL,
farmacia, extras Piazza), clientes y su portal, horas, busta paga, combustible, multas,
peajes, GPS y seguimiento, avisos y conexiones con otras apps de ONE SYSTEC.
El dueño (Emerson) no es programador: responderle en español, claro y sin jerga.

**La web (frontend) está en otro repositorio:** `onesystec/AppGamonalTrasportiFront`.
Si un cambio necesita las dos partes, haz un PR en cada uno y dilo en los dos.

## Forma de trabajar

- Trabaja siempre en una **rama nueva** y abre un **pull request**. No fusiones a la rama principal (`Maudev`)
  sin que Emerson lo apruebe.
- **Una sola IA por proyecto a la vez.** Si ves cambios sin guardar en la carpeta que
  no son tuyos, para y avisa: puede haber otro asistente trabajando.
- Sube los cambios a tu rama en pasos pequeños: Emerson tiene en su Mac una pantalla en
  vivo que trae de GitHub cada 20 segundos lo último de cualquier rama y le muestra la app
  y el código.
- Si trabajas en la copia local de su Mac (`/Volumes/Proyectos/gamonal-driver-express/back`),
  el servidor suele estar ya corriendo en `localhost:4000` con una base de datos local de
  prueba (puerto 5434) y un `.env` local: no lo arranques otra vez ni subas ese `.env`.
- Antes de terminar: ejecuta las pruebas (ver Comandos) y deja un resumen breve de lo hecho
  y lo pendiente.

## Estructura

```
prisma/schema.prisma   modelos y enums (User, Vehiculo, Record, Client, ...)  ~1800 líneas
prisma/migrations/     una migración por cambio de base de datos (nunca editar una publicada)
src/
  config/env.js        todas las variables de entorno, validadas con Zod (y sus valores por defecto)
  routes/              endpoints + middlewares por ruta (authenticate, authorize por cargo)
  controllers/         capa HTTP;  services/  lógica de negocio;  models/  únicas consultas Prisma
  validators/          esquemas Zod;  middlewares/  utils/  emails/  constants/
tests/                 node --test, un archivo *.test.mjs por funcionalidad
scripts/               importaciones y arreglos puntuales (no se ejecutan solos)
docs/openapi.json      descripción de la API
```

Archivos grandes: no leerlos enteros, buscar con `grep -n` y leer el trozo:
`prisma/schema.prisma`, `docs/openapi.json` (~12900), `services/record.service.js`,
`services/finanzas.service.js`, `services/telegramEngine.js`, `services/mancato.service.js`.

Cargos (roles): `OWNER`, `ADMIN` (responsables, con `areasPermitidas`), `RRHH`, `CHOFER`,
`CLIENTE` (solo ve el seguimiento de sus servicios). Comprueba siempre los permisos por cargo.

## Comandos

```bash
pnpm install --frozen-lockfile     # pnpm 10.27.0
npx prisma generate
npx prisma migrate deploy          # aplicar migraciones;  npx prisma migrate dev --name X  para crear una
pnpm test                          # pruebas (node --test tests/*.test.mjs)
pnpm dev                           # servidor local con recarga (puerto 4000)
```

## Producción

- Servidor en **Render** (`render.yaml`, plan gratuito): https://appgamonaltrasportiback-vv19.onrender.com
  Al fusionar a `Maudev` (la rama principal), Render instala, genera Prisma y ejecuta `prisma migrate deploy`.
  Una migración que falle deja el servidor sin actualizar: pruébala antes.
- Base de datos PostgreSQL en **Neon**; archivos en **Cloudflare R2**; correos con **Resend**.
- Render duerme el servidor tras 15 min sin visitas; el workflow `despertar-render.yml` lo
  despierta para los informes programados.
- La web publicada: https://app-gamonal-trasporti-front.vercel.app (repositorio del frontend).

## Convenciones

- Código, nombres y comentarios en español (dominio: servicio/record, chofer, vehículo, targa,
  mancato, busta paga, area, cargo).
- Cambios de lógica → añadir o ajustar un test en `tests/`.
- Cambios de base de datos → migración Prisma nueva.
- Variables de entorno nuevas → declararlas en `src/config/env.js` con valor por defecto
  seguro y añadirlas a `.env.example` y al README.
- Nunca subas claves ni archivos `.env` al repositorio.

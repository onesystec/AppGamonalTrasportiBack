# RegistrosGTBack

Backend de gestion de personal (choferes), flota y servicios para transporte. **FASE 1**: usuarios, autenticacion JWT y roles. **FASE 2**: documentos de choferes en Cloudflare R2 (bucket privado, URLs firmadas) con compresion de imagenes via Sharp. **FASE 3**: registro de vehiculos (targa, modelo, imagen, libreto, assicurazione, poliza, revision tecnica). **FASE 4**: registro de servicios de transporte (area EXTRAS_PIAZZA) con clientes, calculo automatico de totales y archivos adjuntos.

## Stack

Node.js (ES Modules) + Express + Prisma + PostgreSQL (Neon) + JWT + bcrypt + Zod + Resend + Cloudflare R2 (S3 SDK) + Sharp + Multer.

## 1. Instalar dependencias

```bash
npm install
```

## 2. Configurar variables de entorno

Copia `.env.example` a `.env` y completa los valores:

```bash
cp .env.example .env
```

| Variable | Descripcion |
|---|---|
| `PORT` | Puerto del servidor (default 4000) |
| `NODE_ENV` | `development` \| `production` \| `test` |
| `CORS_ORIGIN` | `*` o lista de origenes separados por coma |
| `GENERALE_URL` | Portal ONESYSTEC GENERALE (`https://onesystec-generale.vercel.app`). Opcional: sin ella no se usa el interruptor |
| `GENERALE_KEY` | Clave de conexion generada en GENERALE (Aplicaciones → Gamonal Trasporti → Generar clave) |
| `ONESYSTEC_INTEGRATION_KEY` | Clave de servicio (header `X-Integration-Key`) para `/api/integraciones/onesystec/*`, solo lectura. La usan OneSystec y la app de finanzas (`GET /finanzas/trabajadores?mes=YYYY-MM`: trabajadores, primer/ultimo servicio y produccion del mes) |
| `ONETRACK_EVENTS_API_KEY` | Segunda API key de OneTrack (permisos `incidents` y `camera_fines`) para los eventos de conduccion y las telecamaras rojas del chofer (modal de Estilo de manejo). Aparte de `ONESYSTEC_API_KEY`. Opcional: sin ella esas secciones no se muestran. `ONETRACK_EVENTS_BASE_URL` (opcional) cambia la URL base |
| `DATABASE_URL` | Connection string de Neon PostgreSQL (con `?sslmode=require`) |
| `JWT_SECRET` | Cadena aleatoria larga (`openssl rand -hex 32`) |
| `JWT_EXPIRES_IN` | Ej: `7d` |
| `RESET_TOKEN_EXPIRES_MINUTES` | Minutos de validez del token de recuperacion de contrasena |
| `RESET_PASSWORD_URL` | URL del frontend donde el usuario completa el reset (recibe `?token=`) |
| `RESEND_API_KEY` | API key de Resend |
| `RESEND_FROM_EMAIL` | Remitente verificado en Resend, ej: `RegistrosGT <no-reply@tudominio.com>` |
| `R2_ACCOUNT_ID` | Account ID de Cloudflare (dashboard > R2) |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | Credenciales del API Token de R2 (permiso "Object Read & Write") |
| `R2_BUCKET_NAME` | Nombre del bucket privado donde se guardan los documentos |
| `R2_SIGNED_URL_EXPIRES_SECONDS` | Minutos (en segundos) de validez de cada URL firmada, default 900 (15 min) |
| `GOOGLE_MAPS_API_KEY` | API key de Google Cloud con "Geocoding API" habilitada |
| `INFORME_SEMANAL_DESTINATARIOS` | Opcional. Correos (separados por coma) que reciben cada sabado el informe semanal de flota (peajes, combustible, entregas DHL y km por chofer, de sabado a viernes). Por defecto, los de la oficina |
| `INFORME_SEMANAL_HORA` | Opcional. Hora de Roma del envio del sabado (default 6) |
| `INFORME_SEMANAL_PRUEBA_A` | Opcional. Correo que recibe una unica prueba del informe la primera vez que arranca con esta funcion |
| `INFORME_SEMANAL_ENABLED` | Opcional. `false` apaga el informe semanal |
| `VELOCITY_FLEET_REFRESH_TOKEN` | Opcional. Refresh Token de la cuenta de Velocity Fleet (GPS de vehiculo, seccion Mapa) - sin esto el Mapa sigue andando igual, solo con la ubicacion del celular del chofer |
| `HUB_URL` | Opcional. Direccion base del hub GMNL Logistic (ej. `https://gmnl-logistic.vercel.app`). Junto con `HUB_API_KEY`, las posiciones de los vehiculos se piden al hub (`GET /api/v1/positions`, solo lectura) y Velocity Fleet queda de respaldo. Sin las dos, todo sigue como antes |
| `HUB_API_KEY` | Opcional. Clave de servicio del hub (una de sus `GMNL_API_KEYS`), se envia en el header `X-Integration-Key` |
| `PHONE_LOCATION_ENABLED` | `false` por defecto: el backend ignora (sin error) la ubicacion que mande el celular del chofer y no lista ubicaciones de celulares; los ETA en vivo usan el GPS del vehiculo (Velocity Fleet). `true` para volver a usar el GPS del celular |
| `LOCATION_PING_RETENTION_DAYS` | Dias de historial de `LocationPing` que se conservan, default 90 - ver seccion "Monitoreo y costos" |
| `RECORD_FILE_RETENTION_DAYS` | Dias que se conservan las fotos de comprobante de los servicios (`RecordFile`) en R2 antes de borrarse solas, default 90 (0 = nunca) - ver seccion "Monitoreo y costos" |
| `RECORD_FILE_RETENTION_TYPES` | Tipos de archivo a los que aplica ese borrado, default `FOTO_ENTREGA,COMPROBANTE` (CMR y FACTURA no se tocan) |
| `AREA_C_ENTRY_RETENTION_DAYS` | Dias que se conserva un `AreaCEntry` (alerta de Area C), default 3 - ver seccion "Monitoreo y costos" |
| `SPEEDING_THRESHOLD_KMH` | Velocidad (km/h) a partir de la cual se genera una alerta de exceso de velocidad, default 120 |
| `SPEEDING_DEDUP_MINUTES` | Minutos para agrupar un exceso sostenido como el mismo episodio (no una alerta nueva cada poll), default 20 |
| `SPEEDING_EVENT_RETENTION_DAYS` | Dias que se conserva un `SpeedingEvent`, default 30 - ver seccion "Monitoreo y costos" |

### Crear el bucket de Cloudflare R2

1. En el dashboard de Cloudflare, andá a **R2 Object Storage** > **Create bucket**. Nombralo (ej. `registrosgt-documentos`) y dejalo **privado** (sin acceso publico).
2. Anda a **R2 > Manage API Tokens** > **Create API Token**. Elegi permiso **Object Read & Write**, y si podes, restringilo a ese bucket especifico.
3. Copiá el **Access Key ID** y **Secret Access Key** (el secret solo se muestra una vez).
4. El **Account ID** esta en la misma pantalla de R2 (o en la URL del dashboard).
5. Completá esos 4 valores + `R2_BUCKET_NAME` en tu `.env`.

Como el bucket es privado, la API nunca expone una URL publica fija: cada vez que pedis un documento, el backend genera una URL firmada temporal (expira segun `R2_SIGNED_URL_EXPIRES_SECONDS`).

## 3. Crear la base de datos y correr las migraciones

Con `DATABASE_URL` apuntando a tu proyecto de Neon:

```bash
npx prisma migrate dev --name init
npx prisma generate
```

Esto crea la tabla `users` (enums `Area`, `Cargo`, `Estado`), la tabla `documentos` (enum `TipoDocumento`, relacionada a `users` por `usuarioId`), la tabla `vehiculos` (enum `EstadoVehiculo`), y las tablas `clients`, `records` (enum `RecordStatus`, relacionada a `users`/`vehiculos`/`clients`) y `record_files` (enum `TipoArchivoRecord`, relacionada a `records`).

## 4. Levantar el servidor

```bash
npm run dev
```

Verifica que responde en `GET http://localhost:4000/api/health`.

## 5. Probar el flujo de autenticacion (curl)

**Registro:** desactivado. Las cuentas las crea la oficina (OWNER/ADMIN/RRHH) con `POST /api/users`.

**Login**:

```bash
curl -X POST http://localhost:4000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{ "correoElectronico": "juan@example.com", "password": "SuperSegura123" }'
```

Guarda el `token` de la respuesta y usalo en las siguientes llamadas:

```bash
curl http://localhost:4000/api/auth/me -H "Authorization: Bearer <TOKEN>"
```

**Recuperacion de contrasena**:

```bash
curl -X POST http://localhost:4000/api/auth/forgot-password \
  -H "Content-Type: application/json" \
  -d '{ "correoElectronico": "juan@example.com" }'
```

Revisa el email recibido (via Resend), copia el `token` del enlace y:

```bash
curl -X POST http://localhost:4000/api/auth/reset-password \
  -H "Content-Type: application/json" \
  -d '{ "token": "<TOKEN_DEL_EMAIL>", "newPassword": "OtraSegura456" }'
```

### Convertir el primer usuario en OWNER

El registro publico siempre crea `CHOFER`. Para tener el primer `OWNER`, registra un usuario normal y luego actualiza su cargo directamente en la base de datos (unica vez, manualmente):

```bash
npx prisma studio
```

Abre la tabla `users` y cambia `cargo` a `OWNER` para tu usuario inicial. A partir de ahi, ese OWNER puede crear ADMIN/CHOFER desde `POST /api/users`.

## 6. Probar documentos (curl)

**Subir un documento** (multipart/form-data; como CHOFER, `usuarioId` se ignora y se fuerza al propio usuario; como OWNER/ADMIN es obligatorio indicarlo):

```bash
curl -X POST http://localhost:4000/api/documents \
  -H "Authorization: Bearer <TOKEN>" \
  -F "tipoDocumento=CARTA_IDENTITA" \
  -F "fechaScadenza=2030-01-01" \
  -F "archivo=@/ruta/a/tu/documento.pdf"
```

**Listar documentos** (OWNER/ADMIN pueden filtrar con `?usuarioId=`, CHOFER siempre ve solo los propios):

```bash
curl http://localhost:4000/api/documents -H "Authorization: Bearer <TOKEN>"
```

**Ver uno, actualizar metadata o reemplazar el archivo, y borrar**:

```bash
curl http://localhost:4000/api/documents/<ID> -H "Authorization: Bearer <TOKEN>"

curl -X PATCH http://localhost:4000/api/documents/<ID> \
  -H "Authorization: Bearer <TOKEN>" \
  -F "fechaScadenza=2031-06-15"

curl -X DELETE http://localhost:4000/api/documents/<ID> -H "Authorization: Bearer <TOKEN>"
```

`archivoUrl` en la respuesta es una URL firmada temporal — se recalcula en cada request, no se persiste.

## 7. Probar vehiculos (curl)

**Crear un vehiculo** (solo OWNER/ADMIN; `imagen`, `libreto` y `assicurazione` son opcionales, se pueden cargar despues con un `PATCH`):

```bash
curl -X POST http://localhost:4000/api/vehiculos \
  -H "Authorization: Bearer <TOKEN_OWNER_O_ADMIN>" \
  -F "targa=AB123CD" \
  -F "modelo=Fiat Ducato" \
  -F "area=DHL" \
  -F "poliza=2027-03-01" \
  -F "rTecnica=2026-11-15"
```

**Completar los archivos despues** (los 3 campos son independientes, podes mandar uno, dos o los tres juntos):

```bash
curl -X PATCH http://localhost:4000/api/vehiculos/<ID> \
  -H "Authorization: Bearer <TOKEN_OWNER_O_ADMIN>" \
  -F "imagen=@/ruta/a/foto.jpg" \
  -F "libreto=@/ruta/a/libreto.pdf" \
  -F "assicurazione=@/ruta/a/assicurazione.pdf"
```

**Listar y ver el detalle** (cualquier usuario autenticado, incluido CHOFER):

```bash
curl http://localhost:4000/api/vehiculos -H "Authorization: Bearer <TOKEN>"
curl http://localhost:4000/api/vehiculos/<ID> -H "Authorization: Bearer <TOKEN>"
```

**Borrar** (solo OWNER/ADMIN; borra tambien los archivos que tenga cargados en R2):

```bash
curl -X DELETE http://localhost:4000/api/vehiculos/<ID> -H "Authorization: Bearer <TOKEN_OWNER_O_ADMIN>"
```

`imagenUrl`, `libretoUrl` y `assicurazioneUrl` son URLs firmadas temporales (o `null` si ese archivo todavia no se cargo).

## 8. Probar registros de servicios / clientes (curl)

**Crear un cliente** (solo OWNER/ADMIN; `GET` esta abierto a cualquier autenticado para el selector del frontend):

```bash
curl -X POST http://localhost:4000/api/clients \
  -H "Authorization: Bearer <TOKEN_OWNER_O_ADMIN>" -H "Content-Type: application/json" \
  -d '{ "nombre": "DHL Express" }'
```

**Crear un registro de servicio** (solo OWNER/ADMIN; `driverId` puede ser cualquier usuario ACTIVO, no solo CHOFER):

```bash
curl -X POST http://localhost:4000/api/records \
  -H "Authorization: Bearer <TOKEN_OWNER_O_ADMIN>" -H "Content-Type: application/json" \
  -d '{
    "driverId": "<ID_USUARIO>",
    "vehicleId": "<ID_VEHICULO>",
    "clientId": "<ID_CLIENTE>",
    "fechaServicio": "2026-03-15T08:00:00.000Z",
    "eta": "2026-03-15T14:00:00.000Z",
    "descripcion": "Traslado urgente",
    "codigo": "EP-2026-0001",
    "destinazione": "Torino",
    "kilometros": 500,
    "precioKm": 0.46,
    "areaC": 20,
    "costoEspera": 15,
    "costoTraforoFrejusBrennero": 40,
    "peajes": 25,
    "vignetta": 10,
    "costoHotel": 0,
    "costoCombustible": 80
  }'
```

La respuesta incluye `totalKm` (`kilometros * precioKm`) y `total` (suma de todos los costos, sin incluir `costoCombustible` ni `pagoRecibido`) — ninguno de los dos se guarda en la base, se calculan en cada respuesta.

**Filtrar por fecha** (cualquier combinacion año / año+mes / año+mes+dia):

```bash
curl http://localhost:4000/api/records/2026 -H "Authorization: Bearer <TOKEN>"
curl http://localhost:4000/api/records/2026/3 -H "Authorization: Bearer <TOKEN>"
curl http://localhost:4000/api/records/2026/3/15 -H "Authorization: Bearer <TOKEN>"
```

**Vista de un CHOFER**: si el usuario autenticado es CHOFER, `GET /api/records`, `/api/records/:year...` y `/api/records/:id` solo devuelven los registros donde el es `driverId`, y la respuesta **no incluye ningun campo economico** (`kilometros`, `precioKm`, `totalKm`, costos, `pagoRecibido`, `clienteConfirmado`, `total`). Un CHOFER puede hacer `PATCH` sobre su propio registro, pero solo se aplican estos campos si vienen en el body — cualquier otro campo se ignora silenciosamente:

```bash
curl -X PATCH http://localhost:4000/api/records/<ID> \
  -H "Authorization: Bearer <TOKEN_CHOFER>" -H "Content-Type: application/json" \
  -d '{ "horasDia": 6.5, "horasNoche": 1, "tiempoEspera": 2, "estado": "IN_CONSEGNA", "comentarios": "Todo en orden" }'
```

**Archivos del registro** (multipart/form-data; un CHOFER solo puede subir `FOTO_ENTREGA` a sus propios registros, OWNER/ADMIN pueden subir cualquier tipo a cualquier registro):

```bash
curl -X POST http://localhost:4000/api/records/<ID>/files \
  -H "Authorization: Bearer <TOKEN>" \
  -F "tipoArchivo=FOTO_ENTREGA" \
  -F "archivo=@/ruta/a/foto.jpg"

curl http://localhost:4000/api/records/<ID>/files -H "Authorization: Bearer <TOKEN>"

curl -X DELETE http://localhost:4000/api/files/<FILE_ID> -H "Authorization: Bearer <TOKEN_OWNER_O_ADMIN>"
```

## Endpoints

```
POST   /api/auth/login            publico
GET    /api/auth/me               autenticado
POST   /api/auth/change-password  autenticado (clave actual + nueva; cierra las otras sesiones)
POST   /api/auth/forgot-password  publico
POST   /api/auth/reset-password   publico (requiere token valido)

GET    /api/users                 OWNER, ADMIN
GET    /api/users/:id             OWNER, ADMIN, o el propio usuario
POST   /api/users                 OWNER, ADMIN
PATCH  /api/users/:id             OWNER, ADMIN, o el propio usuario (campos limitados)
DELETE /api/users/:id             OWNER, ADMIN

POST   /api/documents             CHOFER (propio), OWNER, ADMIN (multipart/form-data)
GET    /api/documents             OWNER, ADMIN (todos, filtro ?usuarioId=); CHOFER (solo propios)
GET    /api/documents/:id         dueño del documento, OWNER, ADMIN
PATCH  /api/documents/:id         dueño del documento, OWNER, ADMIN (multipart opcional)
DELETE /api/documents/:id         dueño del documento, OWNER, ADMIN

POST   /api/vehiculos             OWNER, ADMIN (multipart/form-data, archivos opcionales)
GET    /api/vehiculos             cualquier autenticado (incluido CHOFER, solo lectura)
GET    /api/vehiculos/:id         cualquier autenticado (incluido CHOFER, solo lectura)
PATCH  /api/vehiculos/:id         OWNER, ADMIN (multipart opcional)
DELETE /api/vehiculos/:id         OWNER, ADMIN

GET    /api/clients               cualquier autenticado
POST   /api/clients               OWNER, ADMIN
PATCH  /api/clients/:id           OWNER, ADMIN
DELETE /api/clients/:id           OWNER, ADMIN

POST   /api/records                    OWNER, ADMIN
GET    /api/records                    OWNER, ADMIN (todos); CHOFER (solo propios, vista redactada)
GET    /api/records/:year              idem, filtrado por año
GET    /api/records/:year/:month       idem, filtrado por año+mes
GET    /api/records/:year/:month/:day  idem, filtrado por año+mes+dia
GET    /api/records/:id                dueño del registro (CHOFER, redactado), OWNER, ADMIN
PATCH  /api/records/:id                dueño del registro (CHOFER, campos limitados), OWNER, ADMIN (todos los campos)
DELETE /api/records/:id                OWNER, ADMIN

POST   /api/records/:id/files          dueño del registro (CHOFER, solo FOTO_ENTREGA), OWNER, ADMIN (cualquier tipo)
GET    /api/records/:id/files          dueño del registro (CHOFER), OWNER, ADMIN
DELETE /api/files/:id                  OWNER, ADMIN
```

Tipos de documento validos (`tipoDocumento`): `CARTA_IDENTITA`, `PASSAPORTO`, `SOGGIORNO`, `PATENTE`, `TRADUZIONE_PATENTE`, `CODICE_FISCALE`, `CONTRATO`, `UNILAV`, `PERMESSO_TRASPORTO`, `TREDICESIMA_QUATTORDICESIMA`, `RESPONSIVAS`.

Estados validos de vehiculo (`estado`): `DISPONIBLE`, `EN_MANTENIMIENTO`, `FUERA_DE_SERVICIO`.

Estados validos de un registro (`estado` en `Record`): `CONSEGNATO`, `IN_CONSEGNA`, `IN_SOSPESO`, `RITIRATO`, `ANNULLATO`, `RISCHEDULATO`.

Tipos de archivo validos de un registro (`tipoArchivo` en `RecordFile`): `CMR`, `FOTO_ENTREGA`, `FACTURA`, `COMPROBANTE`, `OTRO`.

Los documentos no estan atados al cargo `CHOFER`: cualquier usuario (OWNER, ADMIN o CHOFER) puede tener documentos asociados a su `usuarioId`. Lo mismo aplica a `driverId` en `Record`: no se restringe por `cargo`, solo se exige que el usuario este `ACTIVO`.

## Deploy en Render

1. Crea un nuevo **Web Service** en Render apuntando a este repositorio.
2. **Build Command**: `npm install && npx prisma generate && npx prisma migrate deploy`
3. **Start Command**: `npm start`
4. Configura en el dashboard de Render todas las variables listadas arriba (usa el `DATABASE_URL` de Neon y las credenciales reales de R2).
5. Render asigna su propio `PORT`; la app ya lee `process.env.PORT` a traves de `env.js`, no hace falta tocarlo.
6. Sharp descarga el binario correcto para Linux durante `npm install` en el build de Render automaticamente, no requiere configuracion extra.

## Actualizacion del APK desde la app

Los testers actualizan el APK desde la propia app (Ajustes > Acerca de > Actualizar aplicacion). La version publicada vive en la tabla
`Configuracion` (clave `app.android`) y el APK en el bucket privado de R2; `GET /api/app/android` (con sesion) devuelve la version y una
URL firmada de 30 minutos.

- **Automatico:** al cambiar algo nativo en el frontend (carpeta `android/`, `capacitor.config.json` o las dependencias), GitHub Actions
  (`.github/workflows/android-apk.yml` del frontend) compila el APK y lo publica con `POST /api/app/android/publicar`. Ese endpoint usa la
  clave `APP_PUBLISH_TOKEN` (variable de Render, igual que el secreto del mismo nombre en GitHub); sin ella queda apagado (503). Solo acepta
  un `versionCode` mayor al ya publicado.
- **A mano:** `node scripts/publicar-apk.mjs <app-debug.apk> --notas "texto"`.

## Notificaciones y a quien le llega cada aviso

- **Admin (OWNER):** todo.
- **Responsable (ADMIN):** solo lo de su asignacion. Un vehiculo o un chofer es suyo si trabajo en los servicios de sus areas (`areasPermitidas`) en los ultimos 60 dias, o si es de su mismo grupo/centro (Milano Sud, Farmacia...). Ver `src/services/notificationScope.service.js`. `GET /api/notificaciones/alcance` devuelve esos ids para que el front filtre documentos, tagliando, cumpleanios, etc.
- **Chofer:** solo avisos de lo suyo (servicios, horas, multas, sus documentos, sus excesos de velocidad). No recibe avisos de gestion.
- **Exceso de velocidad:** se guarda con el chofer que manejaba (el del servicio que tenia el vehiculo a esa hora) y el push le llega solo a el. La oficina no recibe notificacion: lo consulta en Vehiculos > Avisos de velocidad (se carga al abrirlo). Sin servicio en ese momento, queda registrado pero no se avisa a nadie.
- **Area C y solicitudes de permiso:** el push va al Admin y a los Responsables del vehiculo / chofer. **GPS de la flota:** al Admin y a todos los Responsables.

## Conexiones entre apps (App collegate)

Gamonal puede recibir los servicios que **App Piazza** le asigna como proveedor y responderle (aceptado, rechazado, chofer, targa, estado). Es una conexion servidor a servidor: sin usuario ni contrasena de Piazza en esta app.

**Como se conecta (solo el Owner, menu "App collegate")**
1. Gamonal muestra su codigo `XXXX-XXXX@host` (vale `COLLEGAMENTI_CODICE_ORE` horas y se usa una sola vez). Se pega en la ficha del proveedor dentro de App Piazza.
2. La solicitud llega a Gamonal como "por aprobar". El Owner elige (o crea) la ficha de cliente y acepta: Gamonal genera su token y se lo manda a Piazza. Solo si Piazza responde OK queda activa.
3. Desde ahi, los servicios asignados a Gamonal **entran directo al Registro del dia** (con la insignia "Da App Piazza"), con chofer y vehiculo "Sin asignar"; el Responsable o el Admin elige los reales en "Por asignar". El tipo (DHL Milano/Roma, AB Service o Extra Piazza) se deduce solo del texto que manda la otra app, con las mismas reglas del lector de textos de la oficina (cliente, palabras como "AB Service" o el deposito de Romanengo, y la forma del Shipment y del Order); si la otra app manda un campo `tipo`, manda ese. Estos servicios ya estan en la lista del dia, asi que **no** se repiten en el panel "Por asignar". Si la otra app **elimina o anula** un servicio que todavia no salio (Pendiente), aqui pasa solo a **Anulado** (y el chofer, si ya lo tenia, recibe un aviso); si ya salio no se toca y solo queda la alerta y la linea de tiempo. Si despues lo vuelve a asignar a Gamonal, se reabre. No hay bandeja que aceptar: a Piazza se le avisa enseguida que quedo aceptado y despues, al asignar, el nombre del chofer y la targa. Si por algun motivo el servicio no se puede crear, la solicitud queda pendiente en **Solicitudes** (nada se pierde). Con `COLLEGAMENTI_AUTO_ACEPTAR=false` todo vuelve a llegar como solicitud.
4. Al aceptar o rechazar, y cada vez que cambia el estado, el chofer o el vehiculo del servicio, Gamonal avisa a Piazza. Solo se manda: estado, nombre del chofer y targa (nunca precios, pagos, documentos, ubicaciones ni datos personales).

**API publica** (`/api/collegamenti/pubblico`, sin JWT; se monta antes de las puertas de sesion y no pasa por el limite general):

| Ruta | Quien la llama | Que hace |
|---|---|---|
| `POST /richiesta` | Piazza (sin token, con el segreto del codigo) | Pide la conexion; idempotente por (url, id) |
| `POST /:id/servizi` | Piazza (Bearer) | Deja un servicio en Solicitudes (actualiza si ya existe) |
| `POST /:id/servizi/:recordId/annulla` | Piazza (Bearer) | Anula la solicitud si esta pendiente; si ya se acepto solo avisa a la oficina |
| `POST /:id/scollega` | Piazza (Bearer) | Desconecta; el historial se conserva |
| `POST /:id/vivo` | Piazza (Bearer, cuerpo `{}`) | **Solo lectura**: devuelve los servicios que Gamonal tiene en curso (solo `RITIRATO` / `IN_CONSEGNA`, maximo 300, por ETA) con posicion, chofer, targa y cliente. Solo responde si el Owner activo el interruptor "Condividi i miei servizi in corso" de esa conexion (si no, 403). Maximo 30 por minuto por conexion (429). Reutiliza la lectura con cache del seguimiento. El `destino` es siempre una direccion real (si el servicio dice "Giro (N tappe)" se usa su ultima parada; sin direccion o sin ETA no se manda), `gps` solo con posicion real y fecha, y los textos se recortan a los limites del contrato (id/codigo 100, destino/ritiro 300, cliente 150, autista 120, targa 30, area 60). Un servicio con datos raros se omite sin tirar a los demas. |

No hay ningun GET: Piazza solo puede dejar solicitudes (y pedir `/vivo`, de solo lectura y solo si el Owner lo permite), no leer, editar ni borrar nada. Gamonal llama a Piazza en `/esito`, `/aggiornamenti` y `/scollega` (con reintentos de 2 s, 8 s y 30 s porque Render duerme las apps; si todo falla, el error queda visible en la solicitud y en App collegate, con un boton para reenviar).

**Cambios que hace Piazza despues de mandar el servicio:** Piazza vuelve a mandar el servicio completo y Gamonal lo compara con lo ultimo que recibio (`SolicitudServicio.datosRemotos`). Cada diferencia queda en la **linea de tiempo del servicio** (tabla `CambioServicio`: visible en la solicitud y, ya aceptado, en el detalle del servicio, junto con "Recibido de App Piazza" y "Anulado por App Piazza"). Con el servicio por aceptar hay un push a la oficina; ya aceptado hay ademas una **alerta en el boton "Cambios"**. El servicio de Gamonal no se modifica solo: la oficina ve que cambio y decide.

**Seguridad:** tokens de 256 bits; el que recibe Gamonal solo se guarda como SHA-256 y el que usa para llamar a Piazza va cifrado en la base (AES-256-GCM, clave `COLLEGAMENTI_ENCRYPTION_KEY`); comparaciones en tiempo constante; mismo 401 si el id no existe o el token es malo; 10 intentos por IP cada 15 min en `/richiesta` y 30 fallos por IP cada 15 min en el resto; en produccion solo direcciones https publicas (DNS no privado) y, si se define, solo los hosts de `COLLEGAMENTI_HOST_PERMESSI`; los tokens y codigos no se escriben en los logs.

**Variables en Render:** `COLLEGAMENTI_ENCRYPTION_KEY` (obligatoria para aceptar conexiones: `openssl rand -base64 48`), `PUBLIC_API_URL` (`https://appgamonaltrasportiback-vv19.onrender.com`, sin `/api`), `COLLEGAMENTI_HOST_PERMESSI` (el host de Piazza, solo el nombre), `COLLEGAMENTI_CODICE_ORE` (24) y, opcionales, `EMPRESA_NOMBRE`, `EMPRESA_RAZON_SOCIAL`, `EMPRESA_PARTITA_IVA`.

**Pruebas:** `npm test` (las del protocolo con base necesitan `GAMONAL_TEST_DATABASE_URL` apuntando a una base **local**; sin ella se saltan).

## Estructura del proyecto

```
prisma/schema.prisma       User, Documento, Vehiculo, Client, Record, RecordFile + enums
src/
  config/                  env, prisma client, resend client, cliente R2 (S3)
  models/                  unica capa que consulta la base de datos (Prisma)
  services/                logica de negocio (auth, usuarios, documentos, vehiculos, clientes, records, storage R2)
  controllers/              capa HTTP (request/response)
  routes/                   definicion de endpoints + middlewares por ruta
  middlewares/               authenticate, authorize, validate, errorHandler, upload/vehicleUpload (multer)
  validators/                 schemas Zod
  utils/                      AppError, asyncHandler, jwt, password, resetToken, imageProcessor (Sharp), dateRange
  emails/                     plantilla del email de recuperacion de contrasena
```

## Monitoreo y costos (Neon / Velocity Fleet)

El GPS de vehiculo (Velocity Fleet, seccion Mapa) **no escribe nada en Neon**: es un
proxy en memoria del proceso (cache de 25s de las posiciones, cache de 5min del cruce
targa->vehiculo), asi que por si solo no suma storage ni filas nuevas. Los puntos de
costo reales de la app son otros, y estas son las medidas ya implementadas mas como
revisarlas:

**0. Fotos de comprobante: se borran solas a los 90 dias.** Las fotos de los servicios
(`RecordFile`, tipos `FOTO_ENTREGA` y `COMPROBANTE`) se borran de R2 y de la base cuando
pasan `RECORD_FILE_RETENTION_DAYS` (default 90) desde que se subieron, para no acumular
storage. Corre solo una vez al dia a las 12:00 de Roma, dentro del proceso del backend
(`src/services/retentionScheduler.js`, solo con `NODE_ENV=production`), y se puede
disparar a mano con `POST /api/files/cleanup` (solo OWNER; `?dryRun=true` solo cuenta
cuantas se borrarian). No toca los documentos de choferes/vehiculos (tabla `Documento`),
ni los tipos CMR/FACTURA/OTRO, ni las fotos de comprobante de Area C. Si el borrado en R2
falla, la fila se conserva y se reintenta al dia siguiente.

**1. Confirmar que Neon tiene Autosuspend activo.** Es la palanca mas importante,
mucho mas que cualquier cache del codigo: mientras el compute de Neon este "despierto"
se cobra, este activo o no. En el dashboard de Neon (Settings > Compute), confirmar que
"Auto-suspend" este en un valor chico (ej. 5 min de inactividad) y no desactivado.

**2. Polling del front, pausado cuando no hace falta.** El Mapa, la campanita y demas
paginas con auto-refresco usan `startVisibleInterval` (`src/lib/polling.js` en el
front): el polling se PAUSA solo cuando la pestania pasa a segundo plano (el usuario
cambia de pestania o minimiza), y retoma al volver. Asi una pestania del Mapa olvidada
en segundo plano no mantiene a Neon despierto para siempre. El intervalo de refresco es
de 30s (`REFRESH_INTERVAL_MS` en `MapPage.jsx`), el mismo que Velocity Fleet recomienda
para su propio GPS.

**3. Cache del cruce vehiculo <-> targa.** `listVehicleLivePositionsForActor`
(`src/services/vehicle.service.js`) solo consulta la tabla de vehiculos en Neon una vez
cada 5 minutos (la flota casi no cambia en el dia a dia), no en cada poll de 30s del
Mapa. La consulta ademas trae solo `id`/`targa` (`findVehicleIdsAndTargas`), no todas
las columnas. El cache se invalida solo al crear/editar/borrar un vehiculo.

**4. Agregacion de LocationPing (historial GPS del celular del chofer).** Ya
implementado en `updateMyLocation` (`src/services/user.service.js`): solo se guarda un
punto nuevo en el historial si el chofer se movio mas de `STATIONARY_RADIUS_METERS`
desde el ultimo punto guardado - no un insert por cada ping de ubicacion del celular.

**5. Limpieza de historial viejo (retencion).** `LocationPing` no se poda solo: usar
`POST /api/users/location-pings/cleanup` (OWNER) para borrar los puntos mas viejos que
`LOCATION_PING_RETENTION_DAYS` (variable de entorno, default 90 dias). No corre solo en
el proceso (Render free se apaga por inactividad, un `setInterval` ahi no es confiable)
- hay que dispararlo desde afuera:
  - A mano de vez en cuando: `curl -X POST https://<tu-backend>/api/users/location-pings/cleanup -H "Authorization: Bearer <token de OWNER>"`.
  - O automatizado con un scheduler externo gratuito (ej. [cron-job.org](https://cron-job.org)) que le pegue a esa URL una vez por semana o por mes.

**6. Consultas reales a Velocity Fleet, monitoreadas.** `GET /api/vehiculos/velocity-fleet-usage`
(OWNER, ADMIN) devuelve cuantas consultas REALES le hicimos a la API de Velocity Fleet
(no las que salieron del cache de 25s, esas no cuestan nada) desde que arranco el
proceso - util para notar un pico anormal (ej. un bug que rompa el cache) antes de que
impacte en su factura. Tambien se loguea un resumen cada 20 consultas reales
(`[velocityFleet] N consultas reales...`) en los logs de Render.

**7. Revisar uso real.** Dashboard de Neon (Usage: compute hours, storage) y de Render
(Metrics: uptime, requests) muestran el consumo real; conviene revisarlos alguna vez
por mes mientras el GPS de vehiculo este activo, sobre todo los primeros dias.

**8. Seccion "Area C" del Mapa, sin guardar GPS continuo.** Cuando un vehiculo sin
`autorizadoAreaC` (ver el checkbox en su ficha) entra al poligono de Area C (ZTL de
Milano), se guarda UN registro liviano por dia (`AreaCEntry`: vehiculo + hora, nada de
un rastro de puntos GPS - el Area C se paga por dia completo, no por entrada) - se
detecta solo, como efecto de cada consulta a `/vehiculos/live-positions` (Mapa o
campanita de notificaciones), nunca con un proceso aparte corriendo solo. Se marca
pagada (con opcionalmente una foto del comprobante, sube a R2 igual que cualquier otro
documento) desde la seccion "Area C" del Mapa - mientras no se pague, tambien aparece
como alerta urgente en la campanita, que no se puede "descartar" a mano ahi: solo
desaparece marcandola pagada. Retencion: solo se poda lo que sigue SIN pagar, con
`POST /api/vehiculos/area-c-entries/cleanup` (OWNER) mas alla de
`AREA_C_ENTRY_RETENTION_DAYS` (default 3 dias, mismo mecanismo de scheduler externo que
el punto 5) - una vez pagada, la entrada (y su comprobante) queda de por vida, como
cualquier otro documento de la app.

**9. Alertas de exceso de velocidad, mismo criterio que Area C.** Si el GPS de un
vehiculo reporta mas de `SPEEDING_THRESHOLD_KMH` (default 120 km/h), se guarda UN
`SpeedingEvent` (vehiculo + velocidad + hora) - se agrupa como el mismo episodio si
paso hace menos de `SPEEDING_DEDUP_MINUTES` (default 20), no una fila nueva en cada
poll. Se detecta solo, como efecto de la misma consulta que Area C - ningun proceso
aparte. Es una alerta comun de la campanita (se descarta con la X normal, a diferencia
de Area C: esto es un aviso de manejo, no algo con un plazo de pago). Retencion sin
excepciones (nunca queda de por vida): `POST /api/vehiculos/speeding-events/cleanup`
(OWNER) poda todo lo mas viejo que `SPEEDING_EVENT_RETENTION_DAYS` (default 30 dias).

**10. Notificaciones push (Area C, exceso de velocidad) al celular, gratis.** Cuando se
crea un `AreaCEntry` o `SpeedingEvent` nuevo (puntos 8 y 9), se manda ademas una
notificacion push a OWNER/ADMIN via Firebase Cloud Messaging (gratis, sin limite
practico para esta escala) - la app queda avisada aunque este cerrada, no hace falta
tenerla abierta mirando la campanita. Sin costo en Neon: no agrega ninguna consulta
nueva, se dispara como efecto de la misma deteccion que ya corria (ver puntos 8 y 9), y
la tabla `PushToken` (un token por celular) es minima. Requiere `FIREBASE_SERVICE_ACCOUNT_JSON`
configurado (ver `.env.example`) - sin eso, el resto de la app sigue funcionando igual,
solo que sin avisar al celular. Pasos en Firebase (una sola vez):
  1. Crear un proyecto en [Firebase Console](https://console.firebase.google.com) (gratis, plan Spark).
  2. Agregar una app Android con el package `com.gamonaltrasporti.app` y descargar el
     `google-services.json` resultante en `AppGamonalTrasportiFront/android/app/`.
  3. En Configuracion del proyecto > Cuentas de servicio > "Generar nueva clave
     privada" - descarga un JSON. Pegar su contenido completo (en una sola linea) como
     `FIREBASE_SERVICE_ACCOUNT_JSON` en las variables de entorno de Render.

**12. Pendiente -> En camino automatico.** Un servicio "Pendiente" (`IN_SOSPESO`) pasa solo a
"En camino" (`IN_CONSEGNA`) cuando su hora de retiro (`fechaRetiro`) ya paso hace
`AUTO_EN_CAMINO_MIN` minutos (por defecto 15; `0` lo apaga). Un timer en el servidor lo revisa
cada minuto y una vez al arrancar (`estadoAutomatico.service.js`, solo en produccion). Solo
mira las ultimas 24 h y solo toca servicios Pendientes con hora de retiro: no pisa los
Retirados, En camino, Entregados, Anulados ni Reprogramados, ni los que no tienen hora de
retiro. Si Render free duerme el servidor, se pone al dia al despertar.

Pausa nocturna (`AUTO_EN_CAMINO_PAUSA`, por defecto `00:00-04:00`, hora de Roma, formato `HH:MM-HH:MM`; vacio
= sin pausa): en esas horas el timer no consulta la base, asi Neon (que se apaga a los 5 minutos sin
consultas y cobra por hora despierta) puede dormir. Elegida con los servicios reales de octubre de 2026: los
retiros caen casi todos entre las 07:00 y las 19:00 y de lunes a viernes; el ultimo de la noche salio a las
23:00 y el primero de la madrugada a las 04:00. Al terminar la pausa se pone al dia con lo que haya salido.

Avisos de Area C sin autorizacion (`areaCAvisos.service.js`): cuando un vehiculo sin permiso entra al Area C, el Admin y los
Responsables de ese vehiculo reciben un push y **un correo unico** (vehiculo, hora de entrada, plazo para pagar). Despues llegan
recordatorios por push cada `AREA_C_RECORDATORIO_MIN` minutos (120), cada `AREA_C_RECORDATORIO_URGENTE_MIN` (60) cuando faltan
`AREA_C_URGENTE_HORAS` (6) o menos para el plazo, y tambien una vez vencido, hasta que la entrada se marque pagada (o se elimine).
No hay recordatorios en `AREA_C_SILENCIO` (21:00-07:30, Roma) ni pasados `AREA_C_RECORDATORIO_MAX_DIAS` (7) dias. El plazo
(`AREA_C_PLAZO_DIAS`, 1) es hasta las 23:59 de Roma del dia siguiente a la entrada: verificar contra la normativa vigente del Comune di
Milano. La deteccion corre sola cada 3 minutos de lunes a viernes de 07:30 a 19:30 (`AREA_C_MONITOR_ENABLED=false` la apaga) y los
recordatorios se evaluan en memoria cada 5 minutos, sin consultar la base salvo que haya un push que enviar. El correo usa
`APP_URL` para el logo y el boton.

Memorandums (`memorandum.service.js`, ruta `/api/memorandums`): comunicados formales que se escriben en la app y el servidor convierte en un PDF
con el logo y un numero correlativo (`MEMO-2026-014`, `memorandumPdf.service.js`, con `pdfkit`; el logo esta en `assets/logo.png`). Los emiten el
Admin y Recursos Humanos (a cualquiera, 8 tipos) y los Responsables (solo a los choferes de sus areas y solo circular operativa, uso del
vehiculo, cambio de asignacion y reconocimiento). Cada destinatario ve el asunto, pero para abrir el documento tiene que dar su acuse (un toque,
`ENTENDIDO`) o su firma manuscrita (`FIRMA`), como la busta paga; quedan la hora, la IP, el dispositivo y la firma. Los tipos y sus textos de
partida estan en `constants/memorandums.js` (POLITICA siempre se firma). Un memorandum que ya firmo alguien no se puede eliminar, y un usuario con
memorandums no se puede borrar (se desactiva). Recordatorios por push a quien no confirmo (`memorandumAvisos.service.js`): cada
`MEMO_RECORDATORIO_HORAS` horas (6), cada `MEMO_RECORDATORIO_URGENTE_HORAS` (3) cuando falta un dia o menos para el plazo o ya paso, de dia
(`MEMO_SILENCIO`, 20:00-08:00 Roma) y hasta `MEMO_RECORDATORIO_MAX_DIAS` (14). Los pendientes se guardan en memoria: el recordatorio se evalua cada
10 minutos sin consultar la base salvo que haya un push que enviar. Fase 2 prevista: amonestaciones (contestacion, descargos con plazo y resolucion).

**11. Carga de servicios por chat de Telegram, con comandos.**
Los servicios se cargan por **chat privado** con el bot (cada persona tiene su propia
conversacion, sin cruces). Pueden escribirle por privado solo los miembros del grupo en
`TELEGRAM_ALLOWED_CHAT_ID` (el bot se lo pregunta a Telegram con `getChatMember`; cada persona
abre el bot y toca "Iniciar" una vez). En el **grupo** el bot solo publica un resumen de lo
que se carga ("Mauro cargo: ...", y "anulo: ..." con /deshacer) y, si alguien intenta cargar
ahi, le contesta una vez cada 10 min con el enlace al chat privado; la charla del grupo se
ignora. Cualquier otro chat se ignora en silencio. Carga servicios con el mismo `createRecord`
que usa el formulario del front. El mensaje empieza con el tipo de servicio, que elige el
formulario: `DM` DHL Milano, `DR` DHL Roma, `PM` Extras Piazza Milano, `PR` Extras Piazza
Roma, `AB` AB Service, `O` Otros. Ejemplo: `DM Rossi, AB123CD, ETA 14:30, Lodi - Piacenza,
85 km, aplicativo 5`. El bot entiende el mensaje con reglas fijas (`telegramEngine.js`, sin
IA), pregunta lo que falte de a una cosa, muestra un resumen y carga al responder "si".
- Los mensajes abren con los nombres de la oficina ("@Romario GT @Jared Bolaños GT ...",
  "Emerson Gamonal Mauro Sinelli ..."): se ignoran. El chofer NUNCA se elige solo: el bot
  siempre pregunta (con botones, entre las personas activas que pueden manejar: choferes,
  Responsables y Admin) o se escribe `chofer: Nombre` en el mensaje. Apodos de la oficina que
  no coinciden con el app (ej. "Sinelli"): variable opcional `TELEGRAM_NOMBRES_OFICINA`.
- El vehiculo tambien se elige siempre (botones, con el habitual del chofer primero y una
  estrella); no se propone solo. Los vehiculos de Farmacia (area o grupo Farmacia) no
  aparecen en el bot.
- Descripcion: el texto escrito despues del comando se guarda tal cual como descripcion.
- Extras Piazza (PM/PR): el codigo del servicio (`26WCIMXP0129810`, `S20602155`, `AP1011-480`,
  con sufijo `-B`/`-C` si se repite) se detecta solo, sin IA, y se guarda como codigo. La hora
  del mensaje es la hora de RETIRO y el bot siempre la pide confirmar; con el retiro y la ruta
  (misma ruta/motor que el servicio, salida segun el tipo) calcula la hora de llegada al ultimo
  punto (solo manejo, sin esperas). Si no se puede calcular, pregunta la ETA; una ETA escrita a
  mano manda. En DHL, AB y Otros la hora del mensaje sigue siendo la ETA.
- Extras Piazza, sin IA: el cliente sale del formato del codigo (`26WCIMXP0129810` = World
  Courier, `S20602155` = Extras Piazza; otros formatos como `AP1011-480` no se deciden) y la
  ruta se lee de las palabras clave del mensaje: `REC` = retirar en ese lugar, `DLV` /
  `DELIVERY` / `CONSEGNA` = entregar en el lugar que sigue (`DLV "BIOREP"` -> BIOREP),
  `Ritiro` (lugar en la linea anterior), el bloque despues de `Consegna:` y la direccion
  junto a `ORE 7.00`. Las siglas de aeropuerto (MXP, LIN, BGY, FCO...) se escriben completas
  (ver `AIRPORTS` en `telegramEngine.js`; ahi se agregan mas). Solo si esto no encuentra una
  entrega se usa la IA.
- Hora de retiro: en DHL y AB Service el bot tambien la pide siempre (la confirma si el mensaje
  trae "salida 11:30"); la ETA sigue siendo la del mensaje y avisa si el retiro queda despues
  de la ETA. Con el retiro cargado el servicio pasa solo a "En camino" (ver punto 12). En un
  lote, la linea sin "salida ..." no se carga.
- Obligatorios: chofer, vehiculo, cliente, ETA y al menos una ciudad. Ademas: DHL y AB
  Service piden los **km (solo ida, los que da el cliente; el app los cuenta x2)**, DHL pide
  el numero de aplicativo, y Extras Piazza / Otros piden descripcion. En Extras Piazza y
  Otros los km se calculan solos (circuito completo salida -> paradas -> vuelta, aproximado
  por ciudades). Sin dato: el cliente por defecto de DHL/AB es el cliente "DHL" / "AB
  Service", y el vehiculo es el asignado al chofer (o el ultimo que uso).
- Salida: AB Service Milano parte de AB Service; todo lo de zona Roma (DHL, AB Service y
  Extras Piazza) parte de DHL Roma; el resto de Via Walter Tobagi.
- La IA (`telegramAiExtractor.service.js`, modelo `TELEGRAM_AI_MODEL`, por defecto Haiku)
  es solo un respaldo: se llama unicamente cuando quedo texto largo sin entender y todavia
  falta un dato obligatorio. Si no hay `ANTHROPIC_API_KEY` o falla, el bot sigue preguntando.
- Botones: tipos de servicio, elegir chofer/cliente cuando hay dudas, Confirmar / Editar /
  Cancelar y Deshacer. Varios servicios en un mensaje: una linea por servicio, cada una con
  su comando; se cargan juntos tras confirmar (las lineas incompletas se avisan y no se cargan).
- Avisos antes de confirmar (no bloquean): servicio duplicado, chofer o vehiculo ya ocupado
  (+-90 min), chofer con permiso ese dia, vehiculo en mantenimiento o fuera de servicio, y
  ciudades que Google no ubica bien (se sugiere escribir la provincia).
- `/hoy` lista los servicios de hoy. `/deshacer` (o el boton) anula lo ultimo que cargo esa
  persona dentro de los 10 minutos, solo si sigue pendiente.
- Quien carga: con `TELEGRAM_USER_MAP` (`{"<id de Telegram>":"correo@usuario"}`) cada persona
  del grupo se vincula a un usuario Admin/Responsable: el servicio se carga como ese usuario
  (un Responsable solo en sus areas) y queda anotado en comentarios. Si alguien no esta en el
  mapa, el bot le responde su id de Telegram para que el Admin lo agregue. Sin la variable,
  cualquiera del grupo carga como antes. Cada persona tiene su propio borrador.
- Menu de comandos de Telegram (`/dm`, `/hoy`...): `node --env-file=.env scripts/telegram-set-commands.mjs`.
- El estado de la conversacion se guarda en `TelegramDraft` (una fila por chat, se borra al
  confirmar/cancelar o a las 6 h sin uso) porque Render free se puede dormir entre mensajes.
Requiere `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_CHAT_ID`,
y `TELEGRAM_WEBHOOK_SECRET` configurados (`ANTHROPIC_API_KEY` es opcional) - sin eso, el
webhook simplemente no hace nada. Pasos (una sola vez):
  1. Hablar con `@BotFather` en Telegram: `/newbot` (token). Ya no hace falta desactivar el
     modo privacidad: en el chat privado el bot ve todos los mensajes.
  2. Crear un grupo privado con el bot adentro, mandar un mensaje cualquiera, y pegarle
     a `https://api.telegram.org/bot<token>/getUpdates` para sacar el `chat_id`
     (numero negativo) - ese va en `TELEGRAM_ALLOWED_CHAT_ID`.
  3. Generar una API key en [console.anthropic.com](https://console.anthropic.com) >
     API Keys > `ANTHROPIC_API_KEY`.
  4. Generar un secreto random para `TELEGRAM_WEBHOOK_SECRET` (ej.
     `python3 -c "import secrets; print(secrets.token_hex(24))"`).
  5. Una vez deployado con esas 4 variables, registrar el webhook:
     `curl "https://api.telegram.org/bot<token>/setWebhook" -d "url=https://<tu-backend>/api/telegram/webhook" -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"`.

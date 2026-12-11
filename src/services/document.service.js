import { randomUUID } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";
import {
  createDocument as createDocumentRecord,
  deleteDocumentById,
  findDocumentById,
  findDocuments,
  updateDocumentById,
} from "../models/document.model.js";
import { deleteObject, getSignedUrlForKey, uploadObject } from "./storage.service.js";
import { compressImage } from "../utils/imageProcessor.js";
import { findUserById, updateUserById } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { personalDesdeGmnl, reenviarDocumentoAGmnl } from "./hubPersonal.service.js";

// La oficina puede consultar documentos de otras personas según su cargo.
const isPrivileged = (actor) => actor.cargo === "OWNER" || actor.cargo === "ADMIN" || actor.cargo === "RRHH";

// Documentos personales que cada persona sube por su cuenta desde su perfil (choferes, Responsables y Admin). El resto de tipos (contrato,
// UNILAV, responsivas, permiso de trasporto, 13ma/14ma) son de la empresa: los carga y los gestiona solo la oficina.
export const SELF_DOCUMENT_TYPES = ["CARTA_IDENTITA", "PATENTE", "TRADUZIONE_PATENTE", "CODICE_FISCALE", "PASSAPORTO", "SOGGIORNO"];
const isSelfType = (tipo) => SELF_DOCUMENT_TYPES.includes(tipo);
// Cargos con carga personal desde el perfil. RRHH gestiona la documentación desde su sección.
const SELF_UPLOAD_CARGOS = ["CHOFER", "ADMIN", "OWNER"];

// Límite para los Responsables y para el borrado de documentos por RRHH.
const assertChofer = async (usuarioId) => {
  const owner = await findUserById(usuarioId);
  if (owner?.cargo !== "CHOFER") throw new AppError("Solo puedes gestionar documentos de choferes", 403);
};

const personalInterno = { cargo: { not: "CLIENTE" }, correoElectronico: { not: SIN_ASIGNAR_CORREO } };

const assertPersonalInterno = async (id) => {
  const usuario = await prisma.user.findFirst({ where: { id, ...personalInterno }, select: { id: true } });
  if (!usuario) throw new AppError("Solo puedes gestionar documentos del personal interno", 403);
};

export const listPersonalParaDocumentos = () => prisma.user.findMany({
  where: personalInterno,
  select: { id: true, nombre: true, apellido: true, cargo: true, documentosNoTiene: true },
  orderBy: [{ apellido: "asc" }, { nombre: "asc" }, { id: "asc" }],
});

// ¿La persona esta enlazada con GMNL y GMNL manda en el personal?
const personaEnlazadaConGmnl = async (usuarioId) => {
  if (!(await personalDesdeGmnl())) return false;
  const u = await findUserById(usuarioId);
  return Boolean(u?.hubId) && u.cargo !== "CLIENTE";
};

// write = crear, reemplazar o borrar. Ver el propio documento siempre se puede; modificarlo, solo si es uno de los personales.
const assertAccess = async (actor, document, { write = false, deleting = false } = {}) => {
  if (actor.cargo === "RRHH" && !deleting) return assertPersonalInterno(document.usuarioId);
  if (document.usuarioId === actor.id) {
    if (!write || actor.cargo === "OWNER" || (SELF_UPLOAD_CARGOS.includes(actor.cargo) && isSelfType(document.tipoDocumento))) return;
    throw new AppError("Este documento lo gestiona la oficina", 403);
  }
  if (actor.cargo === "OWNER") return;
  if (actor.cargo === "ADMIN" || actor.cargo === "RRHH") return assertChofer(document.usuarioId);
  throw new AppError("No tienes permisos para realizar esta accion", 403);
};

// PDFs se suben tal cual; las imagenes se comprimen y normalizan a webp con Sharp.
const processFile = async (file) => {
  if (file.mimetype === "application/pdf") {
    return { buffer: file.buffer, mimeType: "application/pdf", ext: "pdf" };
  }
  const buffer = await compressImage(file.buffer);
  return { buffer, mimeType: "image/webp", ext: "webp" };
};

const buildStorageKey = (usuarioId, tipoDocumento, ext) =>
  `documentos/${usuarioId}/${tipoDocumento}-${Date.now()}-${randomUUID()}.${ext}`;

// El bucket es privado: la respuesta siempre lleva una URL firmada fresca, nunca la key interna.
const toResponse = async (document) => ({
  id: document.id,
  usuarioId: document.usuarioId,
  tipoDocumento: document.tipoDocumento,
  archivoUrl: await getSignedUrlForKey(document.archivoKey),
  mimeType: document.mimeType,
  fechaScadenza: document.fechaScadenza,
  createdAt: document.createdAt,
  updatedAt: document.updatedAt,
});

export const createDocumentForUser = async (actor, file, data) => {
  if (!file) {
    throw new AppError("El archivo es obligatorio", 400);
  }

  // Sin usuarioId (o con el propio) es un documento personal: cada persona sube solo los suyos, de los 6 tipos personales.
  // La oficina (OWNER, ADMIN, RRHH) puede ademas cargar cualquier tipo a un chofer.
  let targetUsuarioId = actor.id;
  if (actor.cargo === "RRHH") {
    targetUsuarioId = data.usuarioId ?? actor.id;
    await assertPersonalInterno(targetUsuarioId);
  } else if (isPrivileged(actor) && data.usuarioId && data.usuarioId !== actor.id) {
    targetUsuarioId = data.usuarioId;
    if (actor.cargo !== "OWNER") await assertChofer(targetUsuarioId);
  } else {
    if (!SELF_UPLOAD_CARGOS.includes(actor.cargo)) throw new AppError("No tienes permisos para subir documentos propios", 403);
    if (actor.cargo !== "OWNER" && !isSelfType(data.tipoDocumento)) {
      throw new AppError("Ese documento lo carga la oficina", 403);
    }
  }

  const { buffer, mimeType, ext } = await processFile(file);
  // Con GMNL mandando, el documento de una persona enlazada se guarda primero en GMNL Logistic (si no lo acepta, no se guarda nada).
  await reenviarDocumentoAGmnl(actor, targetUsuarioId, data.tipoDocumento, { buffer, mimeType, nombre: file.originalname }, data.fechaScadenza);
  const archivoKey = buildStorageKey(targetUsuarioId, data.tipoDocumento, ext);

  await uploadObject(archivoKey, buffer, mimeType);

  const document = await createDocumentRecord({
    usuarioId: targetUsuarioId,
    tipoDocumento: data.tipoDocumento,
    archivoKey,
    mimeType,
    fechaScadenza: data.fechaScadenza,
  });

  // Si lo tenia marcado como "no tengo", ya no: acaba de subirlo.
  const owner = await findUserById(targetUsuarioId);
  if (owner?.documentosNoTiene?.includes(data.tipoDocumento)) {
    await updateUserById(targetUsuarioId, { documentosNoTiene: owner.documentosNoTiene.filter((t) => t !== data.tipoDocumento) });
  }

  return toResponse(document);
};

export const listDocumentsForActor = async (actor, queryUsuarioId) => {
  const usuarioId = isPrivileged(actor) ? queryUsuarioId : actor.id;
  if (actor.cargo === "RRHH" && usuarioId) await assertPersonalInterno(usuarioId);
  if (actor.cargo === "ADMIN" && usuarioId && usuarioId !== actor.id) await assertChofer(usuarioId);
  const documents = await findDocuments(usuarioId, { soloChoferes: actor.cargo === "RRHH" && !usuarioId });
  return Promise.all(documents.map(toResponse));
};

export const getDocumentByIdForActor = async (actor, id) => {
  const document = await findDocumentById(id);
  if (!document) {
    throw new AppError("Documento no encontrado", 404);
  }
  await assertAccess(actor, document);
  return toResponse(document);
};

export const updateDocumentForActor = async (actor, id, data, file) => {
  const document = await findDocumentById(id);
  if (!document) {
    throw new AppError("Documento no encontrado", 404);
  }
  await assertAccess(actor, document, { write: true });
  // Nadie puede cambiar el tipo de su propio documento a uno de la empresa (por ejemplo, hacer pasar un archivo suyo por un "contrato").
  if (data.tipoDocumento && document.usuarioId === actor.id && !["OWNER", "RRHH"].includes(actor.cargo) && !isSelfType(data.tipoDocumento)) {
    throw new AppError("Ese documento lo carga la oficina", 403);
  }

  const payload = { ...data };

  // Con GMNL mandando: el tipo no se cambia (en GMNL cada tipo es un documento distinto) y el archivo o la fecha nuevos van primero a GMNL.
  const enGmnl = await personaEnlazadaConGmnl(document.usuarioId);
  if (enGmnl && data.tipoDocumento && data.tipoDocumento !== document.tipoDocumento) {
    throw new AppError("En GMNL Logistic cada tipo es un documento distinto: sube el archivo con el tipo correcto en vez de cambiarlo.", 409);
  }
  const procesado = file ? await processFile(file) : null;
  if (enGmnl && (procesado || data.fechaScadenza !== undefined)) {
    await reenviarDocumentoAGmnl(actor, document.usuarioId, document.tipoDocumento, procesado && { buffer: procesado.buffer, mimeType: procesado.mimeType, nombre: file.originalname }, data.fechaScadenza ?? document.fechaScadenza);
  }

  if (file) {
    const { buffer, mimeType, ext } = procesado;
    const newKey = buildStorageKey(document.usuarioId, data.tipoDocumento ?? document.tipoDocumento, ext);
    await uploadObject(newKey, buffer, mimeType);
    await deleteObject(document.archivoKey);
    payload.archivoKey = newKey;
    payload.mimeType = mimeType;
  }

  const updated = await updateDocumentById(id, payload);
  return toResponse(updated);
};

export const deleteDocumentForActor = async (actor, id) => {
  const document = await findDocumentById(id);
  if (!document) {
    throw new AppError("Documento no encontrado", 404);
  }
  await assertAccess(actor, document, { write: true, deleting: true });
  if (await personaEnlazadaConGmnl(document.usuarioId)) {
    throw new AppError("Los documentos de esta persona se gestionan en GMNL Logistic: borralo o reemplazalo alli.", 409);
  }

  await deleteObject(document.archivoKey);
  await deleteDocumentById(id);
};

// Usado por user.service.js antes de borrar un usuario, para no dejar archivos huerfanos en R2.
export const purgeDocumentsForUser = async (usuarioId) => {
  const documents = await findDocuments(usuarioId);
  await Promise.all(documents.map((document) => deleteObject(document.archivoKey)));
};

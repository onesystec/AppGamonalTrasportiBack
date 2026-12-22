import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";
import { setClienteVehiculos } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { sincronizzaAperti } from "./collegamentoInvio.service.js";

// "Acceso clientes": que vehiculos ve cada usuario cliente y cada app conectada. Lo usan el Owner y Admin/Responsables; aqui solo salen nombres y
// vehiculos (los usuarios cliente los crea y edita el Owner en sus propias rutas).

const APP_CONECTADA = { ruolo: "CLIENTE", stato: "ATTIVO" };

export const listarVehiculosPorCliente = async () => {
  const [usuarios, apps, flota] = await Promise.all([
    prisma.user.findMany({
      where: { cargo: "CLIENTE" },
      orderBy: [{ nombre: "asc" }, { apellido: "asc" }],
      select: { id: true, nombre: true, apellido: true, estado: true, cliente: { select: { nombre: true } }, clienteVehiculos: true },
    }),
    prisma.collegamento.findMany({ where: APP_CONECTADA, orderBy: { remotoNome: "asc" }, select: { id: true, remotoNome: true, vehiculosCondivisos: true } }),
    prisma.vehiculo.findMany({
      where: { targa: { not: SIN_ASIGNAR_TARGA }, archivado: false },
      orderBy: { targa: "asc" },
      select: { id: true, targa: true, modelo: true, mostrarEnMapa: true },
    }),
  ]);
  // De las listas solo cuentan los vehiculos que siguen en la flota.
  const enFlota = new Set(flota.map((v) => v.id));
  const vigentes = (ids) => (ids ?? []).filter((id) => enFlota.has(id));
  return {
    usuarios: usuarios.map((u) => ({
      id: u.id,
      nombre: `${u.nombre} ${u.apellido}`.trim(),
      empresa: u.cliente?.nombre ?? null,
      estado: u.estado,
      vehiculos: vigentes(u.clienteVehiculos),
    })),
    apps: apps.map((a) => ({ id: a.id, nombre: a.remotoNome, vehiculos: vigentes(a.vehiculosCondivisos) })),
    flota,
  };
};

const soloExistentes = async (ids) => {
  const unicos = [...new Set(ids)];
  if (!unicos.length) return [];
  const vehiculos = await prisma.vehiculo.findMany({ where: { id: { in: unicos } }, select: { id: true } });
  return vehiculos.map((v) => v.id);
};

export const guardarVehiculosDeUsuario = async (id, ids) => {
  const usuario = await prisma.user.findFirst({ where: { id, cargo: "CLIENTE" }, select: { id: true } });
  if (!usuario) throw new AppError("El usuario cliente no existe", 404);
  const vehiculos = await soloExistentes(ids);
  await setClienteVehiculos(id, vehiculos);
  return { vehiculos };
};

// A la app conectada se le vuelve a avisar de los servicios abiertos, por si ahora ya se puede dar la targa.
export const guardarVehiculosDeApp = async (id, ids) => {
  const app = await prisma.collegamento.findFirst({ where: { id, ...APP_CONECTADA }, select: { id: true } });
  if (!app) throw new AppError("La app conectada no existe", 404);
  const vehiculos = await soloExistentes(ids);
  await prisma.collegamento.update({ where: { id }, data: { vehiculosCondivisos: vehiculos } });
  void sincronizzaAperti();
  return { vehiculos };
};

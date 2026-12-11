import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { Buffer } from "node:buffer";
import cron from "node-cron";
import swaggerUi from "swagger-ui-express";
import PDFDocument from "pdfkit";
import { createReportWorkbook, formatCopAmount, formatGenerationTimestamp } from "./report-format.js";
import { PrismaClient } from "@prisma/client";
import { createAppConfig } from "./config.js";
import { getAppContact } from "./app-contact.js";
import { readRulePdf, removeRulePdf } from "./rules-files.js";
import { createRulesPdf, createRulesWord } from "./rules-documents.js";
import { canPublishRules, modificationWindow, rulesContent, rulesStatus, validateConsultationContact, validateRulesMetadata } from "./rules-policy.js";
import { canAccessWithoutMember, savePasswordChange, validatePassword, verifyPasswordChange } from "./password.js";
import { addMonthsClamped, allocatePayment, allocatePaymentByConcept, calculateMonthlyInterest, inferPaymentConcept, recalculateLoanLedger, roundMoney, validateLoanTerms } from "./loan-finance.js";
import { createLoan, updateLoan } from "./loan-creation.js";
import { summarizeLoanPayments } from "./debt-summary.js";
import {
  assertSettlementMatches,
  loadSettlement,
  reopenSettlement,
  saveProvisionalSettlement,
  saveSettlement
} from "./liquidation.js";
import { normalizeLiquidationConfig } from "./liquidation-distribution.js";
import { allocateInitialSalePayment, assertActivityCanReopen, calculateActivityParticipantGains, calculateActivityProfit, calculateParticipantBalance, calculateSaleTotals, inspectActivityClosure, latestActivityClosureEvents, normalizeOptionalActivityCost, participantBalanceWithoutPayment, saleWithBalance, pendingSaleDebts, snapshotSaleProduct, summarizeActivityFinancials, summarizeActivityReceivables } from "./activity-finance.js";
import { activitySalesScope, canManageActivitySales } from "./activity-sales-access.js";
import { validateVigenciaConfiguration } from "./vigencia-config.js";
import { parseCalendarDate } from "./calendar-date.js";
import { adminOnlyFieldNames, defaultFieldVisibility, filterActivityFinancialSummary, filterVisibleFields, roleFieldCatalog, visibleReportColumns } from "./field-permissions.js";
import { presentSavings } from "./savings-presentation.js";
import { buildSavingsVigenciaWhere, buildSavingsWhere } from "./savings-filters.js";
import {
  calculateRaffleDistribution,
  isRaffleDateInVigencia,
  normalizeRaffleAmount,
  normalizeRafflePaymentDate,
  planRaffleSchedule,
  projectRaffleDistribution,
  sumRaffleAmounts
} from "./raffle-finance.js";
import { assertRaffleCanReopen, assertRaffleVigenciaOpen, findRaffleMatches, raffleComparisonMethods, raffleNoWinnerRecipients, rafflePaymentTiming, resolveLatePaymentLiquidationDecisions, resolveRaffleSelection } from "./raffle-results.js";

const app = express();
const prisma = new PrismaClient();
const { port, jwtSecret, corsOrigins } = createAppConfig();

function normalizeMemberRaffleNumber(value) {
  const raffleNumber = String(value ?? "").trim();
  if (!raffleNumber) return null;
  if (!/^\d{2,4}$/.test(raffleNumber)) throw new RangeError("El número de rifa debe contener entre 2 y 4 cifras");
  return raffleNumber;
}

app.use(helmet());
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || corsOrigins.includes(origin)),
  credentials: true
}));
app.use(express.json({ limit: "1mb" }));
app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 300 }));

const openapi = {
  openapi: "3.0.3",
  info: { title: "Ahorro Navideño API", version: "1.0.0" },
  servers: [{ url: "/api" }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Vigencia: { type: "object", properties: { id: { type: "string" }, year: { type: "integer" }, status: { type: "string" } } },
      Member: { type: "object", properties: { id: { type: "string" }, document: { type: "string" }, firstName: { type: "string" }, lastName: { type: "string" }, role: { type: "string" }, status: { type: "string" } } }
    }
  },
  paths: {
    "/auth/login": { post: { summary: "Iniciar sesión", responses: { 200: { description: "JWT and refresh token" } } } },
    "/vigencias": { get: { summary: "Listar vigencias", security: [{ bearerAuth: [] }], responses: { 200: { description: "Listado paginado" } } } },
    "/socios": { get: { summary: "Listar socios", security: [{ bearerAuth: [] }], responses: { 200: { description: "Listado paginado" } } } },
    "/ahorros": { get: { summary: "Listar ahorros", security: [{ bearerAuth: [] }], responses: { 200: { description: "Listado paginado" } } } },
    "/ahorros/vigencias": { get: { summary: "Listar vigencias disponibles para consultar ahorros", description: "Para socios, devuelve solo su vigencia actual y las vigencias con ahorros propios, exponiendo únicamente id y año.", security: [{ bearerAuth: [] }], responses: { 200: { description: "Opciones de vigencia con su identificador interno y año visible" } } } },
    "/dashboard": { get: { summary: "KPIs ejecutivos", security: [{ bearerAuth: [] }], responses: { 200: { description: "Indicadores" } } } }
  }
};

app.use("/docs", swaggerUi.serve, swaggerUi.setup(openapi));

function signAccessToken(user) {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role }, jwtSecret, { expiresIn: process.env.JWT_EXPIRES_IN || "15m" });
}

function authenticate(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return res.status(401).json({ error: "Token requerido" });
  try {
    const tokenUser = jwt.verify(header.slice(7), jwtSecret);
    prisma.user.findUnique({ where: { id: tokenUser.sub } })
      .then(async (user) => {
        if (!user || user.deletedAt || user.status !== "ACTIVO" || (user.lockedUntil && user.lockedUntil > new Date())) {
          return res.status(401).json({ error: "La cuenta está inactiva o bloqueada" });
        }
        req.user = { sub: user.id, email: user.email, role: user.role };
        const member = await prisma.member.findUnique({ where: { userId: user.id }, select: { id: true } });
        req.memberId = member?.id || null;
        next();
      })
      .catch(next);
  } catch {
    res.status(401).json({ error: "Token inválido o expirado" });
  }
}

function requireAdmin(req, res, next) {
  if (req.user.role !== "ADMINISTRADOR") return res.status(403).json({ error: "Se requiere rol administrador" });
  next();
}

const permissionModules = [
  "dashboard", "perfil", "socios", "usuarios", "ahorros", "prestamos", "pagos",
  "actividades", "rifas", "deudas", "liquidaciones", "vigencias", "reportes", "configuracion", "reglas", "permisos"
];
const permissionActions = ["ver", "consultar", "crear", "editar", "eliminar", "aprobar", "exportar", "imprimir"];

function defaultPermission(role, module, action) {
  if (role === "ADMINISTRADOR") return true;
  if (!["ver", "consultar"].includes(action)) return false;
  return ["dashboard", "perfil", "socios", "ahorros", "prestamos", "pagos", "actividades", "rifas", "deudas", "liquidaciones", "reportes"].includes(module);
}

function requirePermission(module, action) {
  return async (req, res, next) => {
    try {
      if (req.user.role === "ADMINISTRADOR") return next();
      const configured = await prisma.rolePermission.findUnique({
        where: { role_module_action: { role: req.user.role, module, action } }
      });
      const allowed = configured ? configured.allowed : defaultPermission(req.user.role, module, action);
      if (!allowed) return res.status(403).json({ error: "No tiene permiso para esta acción" });
      next();
    } catch (error) { next(error); }
  };
}

function requireResourcePermission(action) {
  const moduleByResource = {
    socios: "socios", usuarios: "usuarios", ahorros: "ahorros", prestamos: "prestamos",
    actividades: "actividades", rifas: "rifas", vigencias: "vigencias"
  };
  return (req, res, next) => {
    const module = moduleByResource[req.params.resource];
    if (!module) return res.status(404).json({ error: "Recurso no disponible" });
    return requirePermission(module, action)(req, res, next);
  };
}

const fieldRelationModules = {
  member: "socios", winner: "socios", vigencia: "vigencias", loan: "prestamos",
  user: "usuarios", recordedByUser: "usuarios", payments: "pagos",
  participants: "actividades", sales: "deudas", activities: "deudas",
  raffles: "deudas", loans: "deudas", totals: "deudas", distributions: "rifas",
  entries: "rifas", winners: "rifas", projection: "rifas", program: "rifas",
  currentVersion: "reglas", versions: "reglas", contacts: "reglas", uploadedBy: "usuarios"
};

async function applyFieldPermissions(role, module, items) {
  if (!Array.isArray(items) || items.length === 0) return items;
  const permissions = await prisma.roleFieldPermission.findMany({ where: { role } });
  const configuredByModule = permissions.reduce((grouped, permission) => {
    (grouped[permission.module] ||= []).push(permission);
    return grouped;
  }, {});
  const nestedFilter = (value, childModule) => {
    const records = Array.isArray(value) ? value : [value];
    const configured = Object.fromEntries((configuredByModule[childModule] || []).map((permission) => [permission.field, permission.visible]));
    const filteredRecords = records.map((record) => {
      if (!record || typeof record !== "object") return record;
      const filtered = filterVisibleFields(role, childModule, record, configured);
      for (const [field, child] of Object.entries(filtered)) {
        const nestedModule = fieldRelationModules[field];
        if (nestedModule && child && typeof child === "object") filtered[field] = nestedFilter(child, nestedModule);
      }
      return filtered;
    });
    return Array.isArray(value) ? filteredRecords : filteredRecords[0];
  };
  const configured = Object.fromEntries((configuredByModule[module] || []).map((permission) => [permission.field, permission.visible]));
  return items.map((item) => {
    const filtered = filterVisibleFields(role, module, item, configured);
    if (module === "actividades" && item.financialSummary && role === "ADMINISTRADOR") {
      filtered.financialSummary = filterActivityFinancialSummary(role, item.financialSummary, configured);
    }
    for (const [field, value] of Object.entries(filtered)) {
      const nestedModule = fieldRelationModules[field];
      if (nestedModule && value && typeof value === "object") filtered[field] = nestedFilter(value, nestedModule);
    }
    return filtered;
  });
}

async function applyObjectFieldPermissions(role, module, item) {
  const [filtered] = await applyFieldPermissions(role, module, [item]);
  return filtered;
}

async function audit(req, action, entity, entityId, metadata, client = prisma) {
  await client.auditLog.create({ data: { userId: req.user?.sub, action, entity, entityId, metadata: metadata ?? undefined, ipAddress: req.ip } });
}

async function ensureFutureRaffleEntries(tx, member) {
  if (member.status !== "ACTIVO" || member.deletedAt || !["SOCIO", "ADMINISTRADOR"].includes(member.role)) return 0;
  if (member.role === "ADMINISTRADOR") {
    const saving = await tx.saving.findFirst({
      where: { memberId: member.id, vigenciaId: member.vigenciaId, deletedAt: null },
      select: { id: true }
    });
    if (!saving) return 0;
  }

  const now = new Date();
  const program = await tx.raffleProgram.findUnique({
    where: { vigenciaId: member.vigenciaId },
    select: {
      months: { where: { drawAt: { gt: now }, finalizedAt: null }, select: { id: true, monthlyAmount: true } }
    }
  });
  if (!program?.months.length) return 0;

  const created = await tx.raffleMemberPayment.createMany({
    data: program.months.map((month) => ({
      id: crypto.randomUUID(),
      raffleMonthId: month.id,
      memberId: member.id,
      amount: month.monthlyAmount
    })),
    skipDuplicates: true
  });
  return created.count;
}

async function recalculateActivityGains(tx, activity) {
  const sales = await tx.activitySale.findMany({ where: { activityId: activity.id } });
  const participants = await tx.activityParticipant.findMany({
    where: { activityId: activity.id },
    select: { memberId: true }
  });
  if (!participants.length) return;

  const savings = await tx.saving.groupBy({
    by: ["memberId"],
    where: {
      memberId: { in: participants.map(({ memberId }) => memberId) },
      vigenciaId: activity.vigenciaId,
      deletedAt: null
    },
    _sum: { amount: true }
  });
  const savingsByMember = new Map(savings.map((row) => [row.memberId, Number(row._sum.amount || 0)]));
  let gains;
  try { gains = calculateActivityParticipantGains({ ...activity, sales }, participants, savingsByMember); }
  catch (error) { if (error instanceof RangeError) error.status = 400; throw error; }

  for (const { memberId, gain } of gains) {
    await tx.activityParticipant.update({
      where: { activityId_memberId: { activityId: activity.id, memberId } },
      data: { gain }
    });
  }
}

async function assertActivityOpen(tx, activity) {
  if (activity.vigencia?.status !== "ABIERTA") {
    const error = new Error("La vigencia de esta actividad no está abierta");
    error.status = 409;
    throw error;
  }
  const latest = await tx.auditLog.findFirst({
    where: { entity: "activity", entityId: activity.id, action: { in: ["ACTIVITY_CLOSED", "ACTIVITY_REOPENED"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { action: true }
  });
  if (latest?.action === "ACTIVITY_CLOSED") {
    const error = new Error("La actividad está cerrada y solo se permite su consulta histórica");
    error.status = 409;
    throw error;
  }
}

async function loadActivityClosureContext(tx, activityId) {
  return tx.activity.findFirst({
    where: { id: activityId, deletedAt: null },
    include: {
      vigencia: { select: { status: true } },
      participants: {
        include: { member: { select: { firstName: true, lastName: true } }, payments: true },
        orderBy: { member: { lastName: "asc" } }
      },
      sales: {
        include: { member: { select: { firstName: true, lastName: true } }, payments: true },
        orderBy: { createdAt: "asc" }
      }
    }
  });
}

function parseActivityProduct(body) {
  if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 200) {
    const error = new Error("Ingrese el producto (máximo 200 caracteres)");
    error.status = 400;
    throw error;
  }
  let unitCost;
  try { unitCost = normalizeOptionalActivityCost(body.unitCost); }
  catch (cause) {
    if (!(cause instanceof RangeError)) throw cause;
    const error = new Error("Costo unitario debe ser un valor no negativo con máximo dos decimales");
    error.status = 400;
    throw error;
  }
  const unitPrice = parseActivityAmount(body.unitPrice, "Precio unitario");
  return { name: body.name.trim(), unitCost, unitPrice };
}

function parseSaleQuantity(value, unitCost, unitPrice) {
  const quantity = Number(value);
  try {
    calculateSaleTotals({ quantity, unitCost, unitPrice });
  } catch (error) {
    if (error instanceof RangeError) error.status = 400;
    throw error;
  }
  return quantity;
}

function parseActivityAmount(value, label) {
  if (value === undefined || value === null || String(value).trim() === "") {
    const error = new Error(`${label} es obligatorio`);
    error.status = 400;
    throw error;
  }
  const raw = String(value).trim();
  const amount = Number(raw);
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(raw) || !Number.isFinite(amount) || !Number.isSafeInteger(Math.round(amount * 100))) {
    const error = new Error(`${label} debe ser un valor no negativo con máximo dos decimales`);
    error.status = 400;
    throw error;
  }
  return roundMoney(amount);
}

function parseActivityPaymentDate(value, label) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    try {
      return new Date(parseCalendarDate(value, label).getTime() + (5 * 60 * 60 * 1000));
    } catch (error) {
      if (error instanceof RangeError) error.status = 400;
      throw error;
    }
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    const error = new Error(`${label} no es válida`);
    error.status = 400;
    throw error;
  }
  return date;
}

app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "Ahorro Navideño" }));
app.get("/api/app-contact", (_req, res, next) => {
  try {
    res.json(getAppContact());
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const { email, username, password } = req.body;
    const login = email || username;
    const user = await prisma.user.findFirst({ where: { OR: [{ email: login }, { username: login }] } });
    if (!user) {
      await prisma.accessLog.create({ data: { event: "LOGIN_FAILED", success: false, ipAddress: req.ip, userAgent: req.get("user-agent") } });
      return res.status(401).json({ error: "Credenciales inválidas o cuenta no disponible" });
    }
    if (user.deletedAt || user.status !== "ACTIVO" || (user.lockedUntil && user.lockedUntil > new Date())) {
      await prisma.accessLog.create({ data: { userId: user.id, event: "LOGIN_REJECTED", success: false, ipAddress: req.ip, userAgent: req.get("user-agent") } });
      return res.status(401).json({ error: "Credenciales inválidas o cuenta no disponible" });
    }
    if (!(await bcrypt.compare(password, user.passwordHash))) {
      const attempts = user.failedLoginAttempts + 1;
      const lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
      await prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: attempts, lockedUntil } });
      await prisma.accessLog.create({ data: { userId: user.id, event: "LOGIN_FAILED", success: false, ipAddress: req.ip, userAgent: req.get("user-agent") } });
      return res.status(401).json({ error: lockedUntil ? "Cuenta bloqueada por 15 minutos tras varios intentos" : "Credenciales inválidas" });
    }
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } });
    await prisma.accessLog.create({ data: { userId: user.id, event: "LOGIN_SUCCESS", success: true, ipAddress: req.ip, userAgent: req.get("user-agent") } });
    const accessToken = signAccessToken(user);
    const refreshToken = crypto.randomBytes(48).toString("hex");
    await prisma.refreshToken.create({
      data: {
        tokenHash: crypto.createHash("sha256").update(refreshToken).digest("hex"),
        userId: user.id,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      }
    });
    res.json({ accessToken, refreshToken, user: { id: user.id, email: user.email, role: user.role, username: user.username, firstName: user.firstName, lastName: user.lastName } });
  } catch (error) { next(error); }
});

app.post("/api/auth/refresh", async (req, res, next) => {
  try {
    const tokenHash = crypto.createHash("sha256").update(req.body.refreshToken || "").digest("hex");
    const stored = await prisma.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!stored || stored.user.deletedAt || stored.user.status !== "ACTIVO" || stored.revokedAt || stored.expiresAt < new Date()) return res.status(401).json({ error: "Refresh token inválido" });
    res.json({ accessToken: signAccessToken(stored.user) });
  } catch (error) { next(error); }
});

app.use("/api", authenticate);

app.post("/api/auth/cambiar-clave", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, message: { error: "Demasiados intentos. Inténtelo más tarde" } }), async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { id: true, passwordHash: true } });
    if (!user) return res.status(401).json({ error: "Cuenta no disponible" });
    const error = await verifyPasswordChange(req.body.currentPassword, req.body.newPassword, user.passwordHash);
    if (error) return res.status(400).json({ error });
    const passwordHash = await bcrypt.hash(req.body.newPassword, 12);
    const updated = await savePasswordChange(prisma, user, passwordHash);
    if (!updated) return res.status(409).json({ error: "La cuenta o contraseña cambió; vuelva a intentarlo" });
    await audit(req, "CHANGE_PASSWORD", "user", user.id);
    res.json({ message: "Contraseña actualizada. Inicie sesión nuevamente." });
  } catch (error) { next(error); }
});

app.use("/api", (req, res, next) => {
  if (!canAccessWithoutMember(req.user.role, req.memberId, req.path)) {
    return res.status(403).json({ error: "Su cuenta aún no tiene un perfil de socio asociado. Solicite la vinculación al administrador." });
  }
  next();
});

app.get("/api/auth/permisos", async (req, res, next) => {
  try {
    const configured = await prisma.rolePermission.findMany({ where: { role: req.user.role } });
    const permissions = Object.fromEntries(permissionModules.map((module) => [module, Object.fromEntries(
      permissionActions.map((action) => {
        const found = configured.find((item) => item.module === module && item.action === action);
        return [action, found ? found.allowed : defaultPermission(req.user.role, module, action)];
      })
    )]));
    res.json({ role: req.user.role, permissions });
  } catch (error) { next(error); }
});

function paginate(query) {
  const page = Math.max(1, Number(query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize || 20)));
  return { skip: (page - 1) * pageSize, take: pageSize, page, pageSize };
}

function utcDay(value) {
  const date = new Date(value);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

async function accrueLoanInterest(now = new Date(), client = prisma, vigenciaId) {
  const loans = await client.loan.findMany({
    where: {
      status: "ACTIVO", balance: { gt: 0 }, deletedAt: null, vigencia: { status: "ABIERTA" },
      ...(vigenciaId ? { vigenciaId } : {})
    },
    select: { id: true, balance: true, rate: true, pendingInterest: true, generatedInterest: true, interestAnchorAt: true, lastInterestAt: true }
  });
  for (const loan of loans) {
    const accrual = calculateMonthlyInterest({
      balance: loan.balance, rate: loan.rate, anchorAt: loan.interestAnchorAt,
      lastAccruedAt: loan.lastInterestAt, now
    });
    if (!accrual.periods) continue;
    await client.loan.updateMany({
      where: {
        id: loan.id,
        lastInterestAt: loan.lastInterestAt,
        balance: loan.balance,
        pendingInterest: loan.pendingInterest,
        interestAnchorAt: loan.interestAnchorAt,
        rate: loan.rate,
        status: "ACTIVO"
      },
      data: {
        pendingInterest: roundMoney(Number(loan.pendingInterest) + accrual.generated),
        generatedInterest: roundMoney(Number(loan.generatedInterest) + accrual.generated),
        lastInterestAt: accrual.lastAccruedAt
      }
    });
  }
}

async function resolveVigenciaId(vigenciaId) {
  if (vigenciaId) return vigenciaId;
  const vigencia = await prisma.vigencia.findFirst({ where: { deletedAt: null, status: "ABIERTA" }, orderBy: { year: "desc" } });
  return vigencia?.id;
}

function ruleModificationError(period) {
  const window = modificationWindow(period.vigencia.startDate);
  if (window.canModify) return null;
  const error = new Error(`El período de modificación terminó el ${window.deadline.toISOString().slice(0, 10)}. Las reglas son definitivas.`);
  error.status = 409;
  return error;
}

async function findRulePeriod(vigenciaId, client = prisma) {
  return client.rulePeriod.findUnique({
    where: { vigenciaId },
    include: { vigencia: { select: { id: true, year: true, startDate: true, status: true } } }
  });
}

async function recordRuleChange(client, rulePeriodId, actorUserId, action, summary, metadata) {
  await client.ruleChangeLog.create({
    data: { rulePeriodId, actorUserId, action, summary, metadata: metadata ?? undefined }
  });
}

function contactSnapshot(contact) {
  return {
    userId: contact.userId,
    contactType: contact.contactType,
    jobTitle: contact.jobTitle,
    phone: contact.phone,
    city: contact.city,
    department: contact.department,
    hours: contact.hours,
    observations: contact.observations,
    active: contact.active
  };
}

async function ensureConsultationAdmin(client, userId) {
  const user = await client.user.findFirst({
    where: { id: userId, role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null },
    select: { id: true }
  });
  if (!user) {
    const error = new Error("Seleccione un usuario activo con rol Administrador para atender consultas");
    error.status = 400;
    throw error;
  }
  return user;
}

function ruleDocumentFileName(title, year, extension) {
  const stem = title.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "reglas";
  return `${stem}-${year}.${extension}`;
}

function ruleContentChecksum(period) {
  return crypto.createHash("sha256")
    .update(JSON.stringify([period.vigencia.year, period.title, rulesContent(period)]))
    .digest("hex");
}

async function createRulesVersion(client, period, actorUserId, publishedAt) {
  const checksum = ruleContentChecksum(period);
  const content = rulesContent(period);
  const latest = await client.ruleVersion.findFirst({
    where: { rulePeriodId: period.id }, orderBy: { version: "desc" }
  });
  if (latest?.checksum === checksum) {
    if (publishedAt && !latest.publishedAt) {
      return client.ruleVersion.update({ where: { id: latest.id }, data: { publishedAt } });
    }
    return latest;
  }
  return client.ruleVersion.create({
    data: {
      rulePeriodId: period.id,
      version: (latest?.version || 0) + 1,
      title: period.title,
      description: period.description,
      content,
      fileName: ruleDocumentFileName(period.title, period.vigencia.year, "pdf"),
      filePath: null,
      fileSize: null,
      checksum,
      uploadedById: actorUserId,
      publishedAt: publishedAt || null
    }
  });
}

async function userIsOnlyActiveRulesContact(userId, client = prisma) {
  const assignments = await client.ruleConsultationContact.findMany({
    where: { userId, active: true },
    select: { rulePeriodId: true }
  });
  for (const { rulePeriodId } of assignments) {
    const otherActiveContacts = await client.ruleConsultationContact.count({
      where: {
        rulePeriodId, active: true, userId: { not: userId },
        user: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null }
      }
    });
    if (!otherActiveContacts) return true;
  }
  return false;
}

function publicRulePeriod(period, role) {
  const window = modificationWindow(period.vigencia.startDate);
  const status = rulesStatus({
    publishedAt: period.publishedAt,
    startDate: period.vigencia.startDate,
    year: period.vigencia.year
  });
  const visibleVersions = (period.versions || [])
    .filter((version) => role === "ADMINISTRADOR" || version.publishedAt)
  const latestPublishedVersionId = [...visibleVersions].reverse().find((version) => version.publishedAt)?.id;
  const versions = visibleVersions.map((version) => ({
      id: version.id,
      version: version.version,
      title: version.title,
      description: version.description,
      content: version.content,
      fileName: version.fileName,
      fileSize: version.fileSize,
      publishedAt: version.publishedAt,
      createdAt: version.createdAt,
      uploadedBy: version.uploadedBy,
      status: version.publishedAt ? (version.id === latestPublishedVersionId ? status : "HISTORICA") : "BORRADOR"
    }));
  const currentVersion = [...versions].reverse().find((version) => version.publishedAt) || null;
  const contacts = (period.contacts || [])
    .filter((contact) => contact.active && contact.user?.role === "ADMINISTRADOR" && contact.user?.status === "ACTIVO" && !contact.user?.deletedAt)
    .map((contact) => ({
      id: contact.id,
      userId: contact.userId,
      name: `${contact.user.firstName} ${contact.user.lastName}`.trim(),
      email: contact.user.email,
      contactType: contact.contactType,
      jobTitle: contact.jobTitle,
      phone: contact.phone,
      city: contact.city,
      department: contact.department,
      hours: contact.hours,
      observations: contact.observations,
      active: contact.active
    }));
  return {
    id: period.id,
    vigenciaId: period.vigenciaId,
    year: period.vigencia.year,
    title: period.title,
    description: period.description,
    content: rulesContent(period),
    status,
    publishedAt: period.publishedAt,
    startDate: period.vigencia.startDate,
    modificationDeadline: window.deadline,
    canModify: window.canModify,
    daysRemaining: window.daysRemaining,
    currentVersion,
    versions,
    contacts
  };
}

async function updateRuleStatuses() {
  const periods = await prisma.rulePeriod.findMany({ select: { id: true } });
  for (const { id } of periods) {
    const now = new Date();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await prisma.$transaction(async (tx) => {
          const period = await tx.rulePeriod.findUnique({
            where: { id },
            include: { vigencia: { select: { year: true, startDate: true } } }
          });
          if (!period) return;
          const window = modificationWindow(period.vigencia.startDate, now);
          if (!period.publishedAt && !window.canModify) {
            const [activeContactCount, latest] = await Promise.all([
              tx.ruleConsultationContact.count({
                where: {
                  rulePeriodId: period.id, active: true,
                  user: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null }
                }
              }),
              tx.ruleVersion.findFirst({
                where: { rulePeriodId: period.id }, orderBy: { version: "desc" }
              })
            ]);
            const hasContent = Boolean(rulesContent(period)) || Boolean(latest?.filePath);
            if (canPublishRules({ hasContent, activeContactCount })) {
              const version = rulesContent(period)
                ? await createRulesVersion(tx, period, period.createdById, now)
                : await tx.ruleVersion.update({ where: { id: latest.id }, data: { publishedAt: now } });
              const published = await tx.rulePeriod.update({
                where: { id: period.id },
                data: { publishedAt: now, status: rulesStatus({
                  publishedAt: now, startDate: period.vigencia.startDate, year: period.vigencia.year
                }, now) }
              });
              await recordRuleChange(tx, period.id, null, "PUBLISHED_AUTOMATICALLY",
                `Las reglas se publicaron automáticamente en la versión ${version.version}`, {
                  version: version.version, publishedAt: now
                });
              if (published.status !== period.status) {
                await recordRuleChange(tx, period.id, null, "STATUS_CHANGED",
                  `Estado de las reglas actualizado automáticamente a ${published.status}`, {
                    previousStatus: period.status, status: published.status
                  });
              }
              return;
            }
          }
          const status = rulesStatus({
            publishedAt: period.publishedAt, startDate: period.vigencia.startDate, year: period.vigencia.year
          }, now);
          if (period.status !== status) {
            await tx.rulePeriod.update({ where: { id: period.id }, data: { status } });
            await recordRuleChange(tx, period.id, null, "STATUS_CHANGED",
              `Estado de las reglas actualizado automáticamente a ${status}`, {
                previousStatus: period.status, status
              });
          }
        }, { isolationLevel: "Serializable" });
        break;
      } catch (error) {
        if (error.code !== "P2034" || attempt > 0) throw error;
      }
    }
  }
}

app.get("/api/reglas", async (req, res, next) => {
  try {
    await updateRuleStatuses();
    const periods = await prisma.rulePeriod.findMany({
      where: req.user.role === "ADMINISTRADOR" ? {} : { publishedAt: { not: null } },
      include: {
        vigencia: { select: { id: true, year: true, startDate: true, status: true } },
        versions: { orderBy: { version: "asc" }, include: { uploadedBy: { select: { firstName: true, lastName: true } } } },
        contacts: { include: { user: { select: { firstName: true, lastName: true, email: true, role: true, status: true, deletedAt: true } } } }
      },
      orderBy: { vigencia: { year: "desc" } }
    });
    const items = periods.map((period) => publicRulePeriod(period, req.user.role))
      .filter((period) => req.user.role === "ADMINISTRADOR" || period.status !== "BORRADOR");
    res.json({ items: await applyFieldPermissions(req.user.role, "reglas", items) });
  } catch (error) { next(error); }
});

app.get("/api/reglas/vigencias-disponibles", requireAdmin, async (req, res, next) => {
  try {
    const periods = await prisma.vigencia.findMany({
      where: { deletedAt: null },
      select: { id: true, year: true, startDate: true, status: true, rules: { select: { id: true } } },
      orderBy: { year: "desc" }
    });
    const items = periods.filter((period) => !period.rules).map(({ rules, ...period }) => period);
    res.json({ items: await applyFieldPermissions(req.user.role, "vigencias", items) });
  } catch (error) { next(error); }
});

app.get("/api/reglas/administradores", requireAdmin, async (_req, res, next) => {
  try {
    const items = await prisma.user.findMany({
      where: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null },
      select: { id: true, firstName: true, lastName: true, email: true },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }]
    });
    res.json({ items: await applyFieldPermissions("ADMINISTRADOR", "usuarios", items) });
  } catch (error) { next(error); }
});

app.post("/api/reglas", requireAdmin, async (req, res, next) => {
  try {
    const { title, description, content } = validateRulesMetadata(req.body);
    const vigencia = await prisma.vigencia.findFirst({ where: { id: req.body.vigenciaId, deletedAt: null } });
    if (!vigencia) return res.status(404).json({ error: "No se encontró la vigencia anual" });
    const contactInput = validateConsultationContact(req.body.contact || {});
    const period = await prisma.$transaction(async (tx) => {
      await ensureConsultationAdmin(tx, req.body.contact?.userId);
      const created = await tx.rulePeriod.create({
        data: {
          vigenciaId: vigencia.id, title, description, content, createdById: req.user.sub,
          contacts: { create: { ...contactInput, userId: req.body.contact.userId } }
        }
      });
      await recordRuleChange(tx, created.id, req.user.sub, "CREATED", "Se creó el borrador de reglas y se asignó el contacto principal", {
        vigencia: vigencia.year, title, contactUserId: req.body.contact.userId
      });
      return created;
    }, { isolationLevel: "Serializable" });
    const full = await findRulePeriod(vigencia.id);
    res.status(201).json(publicRulePeriod({
      ...full,
      versions: [],
      contacts: await prisma.ruleConsultationContact.findMany({
        where: { rulePeriodId: period.id },
        include: { user: { select: { firstName: true, lastName: true, email: true, role: true, status: true, deletedAt: true } } }
      })
    }, req.user.role));
  } catch (error) {
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    if (error.code === "P2002") return res.status(409).json({ error: "Ya existen reglas para esa vigencia" });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.get("/api/reglas/:vigenciaId", async (req, res, next) => {
  try {
    await updateRuleStatuses();
    let period = await findRulePeriod(req.params.vigenciaId);
    if (!period || (req.user.role !== "ADMINISTRADOR" && !period.publishedAt)) {
      return res.status(404).json({ error: "No hay reglas publicadas para esa vigencia" });
    }
    const status = rulesStatus({ publishedAt: period.publishedAt, startDate: period.vigencia.startDate, year: period.vigencia.year });
    if (period.status !== status) period = await prisma.rulePeriod.update({
      where: { id: period.id }, data: { status },
      include: { vigencia: { select: { id: true, year: true, startDate: true, status: true } } }
    });
    const full = await prisma.rulePeriod.findUnique({
      where: { id: period.id },
      include: {
        vigencia: { select: { id: true, year: true, startDate: true, status: true } },
        versions: { orderBy: { version: "asc" }, include: { uploadedBy: { select: { firstName: true, lastName: true } } } },
        contacts: { include: { user: { select: { firstName: true, lastName: true, email: true, role: true, status: true, deletedAt: true } } } }
      }
    });
    res.json(await applyObjectFieldPermissions(req.user.role, "reglas", publicRulePeriod(full, req.user.role)));
  } catch (error) { next(error); }
});

app.delete("/api/reglas/:vigenciaId", requireAdmin, async (req, res, next) => {
  try {
    const period = await prisma.rulePeriod.findUnique({
      where: { vigenciaId: req.params.vigenciaId },
      select: {
        id: true,
        title: true,
        versions: { select: { filePath: true, fileName: true } }
      }
    });
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    await prisma.$transaction(async (tx) => {
      await tx.rulePeriod.delete({ where: { id: period.id } });
      await audit(req, "DELETE", "reglamento_vigencia", period.id, {
        vigenciaId: req.params.vigenciaId,
        title: period.title,
        deletedVersions: period.versions.map(({ fileName }) => fileName)
      }, tx);
    }, { isolationLevel: "Serializable" });

    const cleanupResults = await Promise.allSettled(
      period.versions.filter((version) => version.filePath).map((version) => removeRulePdf(version.filePath))
    );
    const failedCleanupCount = cleanupResults.filter((result) => result.status === "rejected").length;
    if (failedCleanupCount) {
      console.error(`Se eliminó el reglamento ${period.id}, pero no se pudieron limpiar ${failedCleanupCount} archivo(s) PDF`);
      return res.json({
        message: "La regla se eliminó de la base de datos, pero no se pudieron eliminar todos sus archivos PDF del almacenamiento",
        cleanupWarning: true
      });
    }
    res.json({ message: "Se eliminó la regla, sus versiones PDF, contactos e historial" });
  } catch (error) {
    if (error.code === "P2025") return res.status(404).json({ error: "No se encontró el reglamento" });
    next(error);
  }
});

app.patch("/api/reglas/:vigenciaId", requireAdmin, async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    const locked = ruleModificationError(period);
    if (locked) throw locked;
    const metadata = validateRulesMetadata({
      title: req.body.title ?? period.title,
      description: req.body.description ?? period.description,
      content: req.body.description !== undefined
        ? req.body.description
        : req.body.content ?? period.content ?? period.description
    });
    const updated = await prisma.$transaction(async (tx) => {
      const item = await tx.rulePeriod.update({ where: { id: period.id }, data: metadata });
      await recordRuleChange(tx, period.id, req.user.sub, "METADATA_UPDATED", "Se actualizó el contenido o los datos generales de las reglas", {
        previous: { title: period.title, description: period.description },
        current: {
          title: metadata.title,
          description: metadata.description,
          contentChanged: period.content !== metadata.content
        }
      });
      return item;
    });
    res.json(publicRulePeriod({
      ...period, ...updated,
      versions: await prisma.ruleVersion.findMany({ where: { rulePeriodId: period.id }, orderBy: { version: "asc" }, include: { uploadedBy: { select: { firstName: true, lastName: true } } } }),
      contacts: await prisma.ruleConsultationContact.findMany({
        where: { rulePeriodId: period.id },
        include: { user: { select: { firstName: true, lastName: true, email: true, role: true, status: true, deletedAt: true } } }
      })
    }, req.user.role));
  } catch (error) {
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/reglas/:vigenciaId/versiones", requireAdmin, async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    const locked = ruleModificationError(period);
    if (locked) throw locked;
    if (!rulesContent(period)) return res.status(409).json({ error: "Escriba las reglas en el campo Descripción antes de guardar una versión" });
    const currentChecksum = ruleContentChecksum(period);
    const version = await prisma.$transaction(async (tx) => {
      const latestVersion = await tx.ruleVersion.findFirst({
        where: { rulePeriodId: period.id }, orderBy: { version: "desc" }, select: { checksum: true }
      });
      if (latestVersion?.checksum === currentChecksum) {
        const error = new Error("El contenido no ha cambiado desde la última versión");
        error.status = 409;
        throw error;
      }
      const created = await createRulesVersion(tx, period, req.user.sub, null);
      await recordRuleChange(tx, period.id, req.user.sub, "VERSION_CREATED", `Se guardó la versión ${created.version}`, {
        version: created.version, fileName: created.fileName, checksum: created.checksum
      });
      return created;
    }, { isolationLevel: "Serializable" });
    res.status(201).json({ id: version.id, version: version.version, fileName: version.fileName, publishedAt: version.publishedAt });
  } catch (error) {
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    if (error.code === "P2034" || error.code === "P2002") return res.status(409).json({ error: "Las reglas cambiaron durante la operación; actualice e inténtelo nuevamente" });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/reglas/:vigenciaId/publicar", requireAdmin, async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    const latestVersion = await prisma.ruleVersion.findFirst({ where: { rulePeriodId: period.id }, orderBy: { version: "desc" } });
    if (!rulesContent(period) && !latestVersion?.filePath) {
      return res.status(409).json({ error: "Escriba las reglas en el campo Descripción antes de publicarlas" });
    }
    const now = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const activeContactCount = await tx.ruleConsultationContact.count({
        where: {
          rulePeriodId: period.id, active: true,
          user: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null }
        }
      });
      if (!canPublishRules({ hasContent: Boolean(rulesContent(period)) || Boolean(latestVersion?.filePath), activeContactCount })) {
        const error = new Error(!rulesContent(period) && !latestVersion?.filePath
          ? "Escriba las reglas en el campo Descripción antes de publicarlas"
          : "Asigne al menos un contacto activo con rol Administrador antes de publicar");
        error.status = 409;
        throw error;
      }
      const latest = await tx.ruleVersion.findFirst({
        where: { rulePeriodId: period.id }, orderBy: { version: "desc" }
      });
      const unchangedPublishedVersion = period.publishedAt && latest?.publishedAt &&
        (rulesContent(period) ? latest.checksum === ruleContentChecksum(period) : Boolean(latest.filePath));
      if (unchangedPublishedVersion) {
        return { status: period.status, publishedAt: period.publishedAt, version: latest.version, alreadyPublished: true };
      }
      const currentVersion = rulesContent(period)
        ? await createRulesVersion(tx, period, req.user.sub, now)
        : await tx.ruleVersion.update({ where: { id: latest.id }, data: { publishedAt: latest.publishedAt || now } });
      const published = await tx.rulePeriod.update({
        where: { id: period.id },
        data: { publishedAt: period.publishedAt || now, status: rulesStatus({
          publishedAt: period.publishedAt || now, startDate: period.vigencia.startDate, year: period.vigencia.year
        }) }
      });
      await recordRuleChange(tx, period.id, req.user.sub, "PUBLISHED", `Se publicó la versión ${currentVersion.version}`, {
        version: currentVersion.version, publishedAt: currentVersion.publishedAt || now
      });
      return { status: published.status, publishedAt: published.publishedAt, version: currentVersion.version, alreadyPublished: false };
    }, { isolationLevel: "Serializable" });
    res.json(updated);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.delete("/api/reglas/:vigenciaId/versiones/:versionId", requireAdmin, async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    const locked = ruleModificationError(period);
    if (locked) throw locked;
    const version = await prisma.ruleVersion.findFirst({
      where: { id: req.params.versionId, rulePeriodId: period.id }
    });
    if (!version) return res.status(404).json({ error: "No se encontró la versión del PDF" });
    const publishedCount = await prisma.ruleVersion.count({ where: { rulePeriodId: period.id, publishedAt: { not: null } } });
    if (version.publishedAt && publishedCount <= 1) {
      return res.status(409).json({ error: "No se puede eliminar el único PDF publicado. Cargue una versión de reemplazo primero." });
    }
    await prisma.$transaction(async (tx) => {
      await tx.ruleVersion.delete({ where: { id: version.id } });
      await recordRuleChange(tx, period.id, req.user.sub, "VERSION_DELETED", `Se eliminó la versión ${version.version} (${version.fileName})`, {
        version: version.version, fileName: version.fileName, checksum: version.checksum
      });
    });
    if (version.filePath) await removeRulePdf(version.filePath);
    res.json({ message: "Versión eliminada" });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.get("/api/reglas/:vigenciaId/versiones/:versionId/pdf", async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period || (req.user.role !== "ADMINISTRADOR" && !period.publishedAt)) {
      return res.status(404).json({ error: "No se encontró el reglamento" });
    }
    const version = await prisma.ruleVersion.findFirst({
      where: {
        id: req.params.versionId, rulePeriodId: period.id,
        ...(req.user.role === "ADMINISTRADOR" ? {} : { publishedAt: { not: null } })
      }
    });
    if (!version) return res.status(404).json({ error: "No se encontró la versión publicada" });
    const content = version.filePath
      ? await readRulePdf(version.filePath)
      : await createRulesPdf({ ...version, year: period.vigencia.year });
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `${req.query.download === "1" ? "attachment" : "inline"}; filename="${version.fileName.replace(/["\\]/g, "_")}"`,
      "Content-Length": String(content.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox"
    });
    res.send(content);
  } catch (error) {
    if (error.code === "ENOENT") return res.status(410).json({ error: "El PDF ya no está disponible en el almacenamiento del servidor" });
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    next(error);
  }
});

app.get("/api/reglas/:vigenciaId/versiones/:versionId/word", async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period || (req.user.role !== "ADMINISTRADOR" && !period.publishedAt)) {
      return res.status(404).json({ error: "No se encontró el reglamento" });
    }
    const version = await prisma.ruleVersion.findFirst({
      where: {
        id: req.params.versionId, rulePeriodId: period.id,
        ...(req.user.role === "ADMINISTRADOR" ? {} : { publishedAt: { not: null } })
      }
    });
    if (!version) return res.status(404).json({ error: "No se encontró la versión publicada" });
    if (!version.content.trim()) return res.status(409).json({ error: "Esta versión antigua no tiene contenido editable para generar un documento Word" });
    const content = await createRulesWord({ ...version, year: period.vigencia.year });
    res.set({
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${ruleDocumentFileName(version.title, period.vigencia.year, "docx")}"`,
      "Content-Length": String(content.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });
    res.send(content);
  } catch (error) {
    next(error);
  }
});

app.get("/api/reglas/:vigenciaId/contactos", async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period || (req.user.role !== "ADMINISTRADOR" && !period.publishedAt)) return res.status(404).json({ error: "No se encontró el reglamento" });
    const items = await prisma.ruleConsultationContact.findMany({
      where: { rulePeriodId: period.id },
      include: { user: { select: { firstName: true, lastName: true, email: true, role: true, status: true, deletedAt: true } } },
      orderBy: [{ contactType: "asc" }, { createdAt: "asc" }]
    });
    res.json({ items: items.map((item) => ({
      id: item.id, userId: item.userId,
      name: `${item.user.firstName} ${item.user.lastName}`.trim(), email: item.user.email,
      contactType: item.contactType, jobTitle: item.jobTitle, phone: item.phone, city: item.city,
      department: item.department, hours: item.hours, observations: item.observations,
      active: item.active && item.user.role === "ADMINISTRADOR" && item.user.status === "ACTIVO" && !item.user.deletedAt
    })).filter((item) => req.user.role === "ADMINISTRADOR" || item.active) });
  } catch (error) { next(error); }
});

app.post("/api/reglas/:vigenciaId/contactos", requireAdmin, async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    const contact = validateConsultationContact(req.body);
    const created = await prisma.$transaction(async (tx) => {
      await ensureConsultationAdmin(tx, req.body.userId);
      const item = await tx.ruleConsultationContact.create({
        data: { ...contact, userId: req.body.userId, rulePeriodId: period.id }
      });
      await recordRuleChange(tx, period.id, req.user.sub, "CONTACT_ADDED", "Se agregó un contacto para consultas", {
        contactId: item.id, current: contactSnapshot(item)
      });
      return item;
    }, { isolationLevel: "Serializable" });
    res.status(201).json(created);
  } catch (error) {
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    if (error.code === "P2002") return res.status(409).json({ error: "Este administrador ya está asociado a la vigencia" });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/reglas/:vigenciaId/contactos/:contactId", requireAdmin, async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    const current = await prisma.ruleConsultationContact.findFirst({
      where: { id: req.params.contactId, rulePeriodId: period.id }
    });
    if (!current) return res.status(404).json({ error: "No se encontró el contacto" });
    const contact = validateConsultationContact({
      ...current, ...req.body, contactType: req.body.contactType ?? current.contactType
    });
    const userId = req.body.userId ?? current.userId;
    const updated = await prisma.$transaction(async (tx) => {
      const latest = await tx.ruleConsultationContact.findFirst({
        where: { id: current.id, rulePeriodId: period.id }
      });
      if (!latest) { const error = new Error("No se encontró el contacto"); error.status = 404; throw error; }
      if (latest.updatedAt.getTime() !== current.updatedAt.getTime()) {
        const error = new Error("El contacto cambió; actualice la información e inténtelo nuevamente");
        error.status = 409;
        throw error;
      }
      if (req.body.userId || req.body.active === true) await ensureConsultationAdmin(tx, userId);
      if (latest.active && req.body.active === false) {
        const remaining = await tx.ruleConsultationContact.count({
          where: {
            rulePeriodId: period.id, active: true, id: { not: latest.id },
            user: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null }
          }
        });
        if (!remaining) {
          const error = new Error("Cada vigencia debe conservar al menos un contacto activo con rol Administrador");
          error.status = 409;
          throw error;
        }
      }
      const item = await tx.ruleConsultationContact.update({
        where: { id: latest.id }, data: { ...contact, userId, ...(typeof req.body.active === "boolean" ? { active: req.body.active } : {}) }
      });
      await recordRuleChange(tx, period.id, req.user.sub, "CONTACT_UPDATED", "Se actualizaron los datos del contacto de consultas", {
        contactId: item.id, previous: contactSnapshot(latest), current: contactSnapshot(item)
      });
      return item;
    }, { isolationLevel: "Serializable" });
    res.json(updated);
  } catch (error) {
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    if (error.code === "P2002") return res.status(409).json({ error: "Este administrador ya está asociado a la vigencia" });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.delete("/api/reglas/:vigenciaId/contactos/:contactId", requireAdmin, async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period) return res.status(404).json({ error: "No se encontró el reglamento" });
    await prisma.$transaction(async (tx) => {
      const contact = await tx.ruleConsultationContact.findFirst({
        where: { id: req.params.contactId, rulePeriodId: period.id }
      });
      if (!contact) { const error = new Error("No se encontró el contacto"); error.status = 404; throw error; }
      if (contact.active) {
        const remaining = await tx.ruleConsultationContact.count({
          where: {
            rulePeriodId: period.id, active: true, id: { not: contact.id },
            user: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null }
          }
        });
        if (!remaining) {
          const error = new Error("Cada vigencia debe conservar al menos un contacto activo con rol Administrador");
          error.status = 409;
          throw error;
        }
      }
      const updated = await tx.ruleConsultationContact.update({ where: { id: contact.id }, data: { active: false } });
      await recordRuleChange(tx, period.id, req.user.sub, "CONTACT_DEACTIVATED", "Se desactivó un contacto de consultas", {
        contactId: contact.id, previous: contactSnapshot(contact), current: contactSnapshot(updated)
      });
    }, { isolationLevel: "Serializable" });
    res.json({ message: "Contacto desactivado" });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.get("/api/reglas/:vigenciaId/historial", async (req, res, next) => {
  try {
    const period = await findRulePeriod(req.params.vigenciaId);
    if (!period || (req.user.role !== "ADMINISTRADOR" && !period.publishedAt)) return res.status(404).json({ error: "No se encontró el reglamento" });
    const items = await prisma.ruleChangeLog.findMany({
      where: { rulePeriodId: period.id },
      include: { actor: { select: { firstName: true, lastName: true, email: true } } },
      orderBy: { createdAt: "desc" }
    });
    res.json({ items: items.map(({ actor, ...item }) => ({
      ...item,
      metadata: req.user.role === "ADMINISTRADOR" ? item.metadata : null,
      actorName: actor ? `${actor.firstName} ${actor.lastName}`.trim() || actor.email : "Sistema"
    })) });
  } catch (error) { next(error); }
});

app.get("/api/vigencias", requirePermission("vigencias", "consultar"), requireAdmin, async (req, res, next) => {
  try {
    const p = paginate(req.query);
    const where = { deletedAt: null };
    if (req.query.status) where.status = req.query.status;
    if (req.query.vigenciaId) where.vigenciaId = req.query.vigenciaId;
    if (req.query.search) {
      const year = Number(req.query.search);
      if (Number.isInteger(year)) where.year = year;
    }
    const [items, total] = await Promise.all([
      prisma.vigencia.findMany({ where, skip: p.skip, take: p.take, orderBy: { year: "desc" } }),
      prisma.vigencia.count({ where })
    ]);
    res.json({ items: await applyFieldPermissions(req.user.role, "vigencias", items), total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.post("/api/vigencias", requirePermission("vigencias", "crear"), requireAdmin, async (req, res, next) => {
  try {
    const year = Number(req.body.year);
    let configuration;
    try {
      configuration = validateVigenciaConfiguration({
        year,
        collectionFrequencyDays: req.body.collectionFrequencyDays,
        startDate: req.body.startDate,
        lastPaymentDate: req.body.lastPaymentDate,
        activityCommissionPercent: req.body.activityCommissionPercent,
        loanCommissionPercent: req.body.loanCommissionPercent,
        raffleCommissionPercent: req.body.raffleCommissionPercent,
        allowMultipleRaffleWinners: req.body.allowMultipleRaffleWinners
      });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const item = await prisma.vigencia.create({ data: { year, status: "ABIERTA", ...configuration } });
    await audit(req, "CREATE", "vigencia", item.id, {
      year: item.year,
      collectionFrequencyDays: item.collectionFrequencyDays,
      startDate: item.startDate,
      lastPaymentDate: item.lastPaymentDate,
      activityCommissionPercent: item.activityCommissionPercent,
      loanCommissionPercent: item.loanCommissionPercent,
      raffleCommissionPercent: item.raffleCommissionPercent,
      allowMultipleRaffleWinners: item.allowMultipleRaffleWinners
    });
    res.status(201).json(item);
  } catch (error) { next(error); }
});

app.patch("/api/vigencias/:id", requirePermission("vigencias", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const existing = await prisma.vigencia.findFirst({ where: { id: req.params.id, deletedAt: null } });
    if (!existing) return res.status(404).json({ error: "No se encontró la vigencia" });
    if (req.body.status !== undefined && req.body.status !== existing.status) {
      return res.status(400).json({ error: "El estado de la vigencia solo puede cambiarse desde el flujo de Liquidaciones." });
    }

    let configuration;
    try {
      configuration = validateVigenciaConfiguration({
        year: req.body.year ?? existing.year,
        collectionFrequencyDays: req.body.collectionFrequencyDays ?? existing.collectionFrequencyDays,
        startDate: req.body.startDate ?? existing.startDate,
        lastPaymentDate: req.body.lastPaymentDate ?? existing.lastPaymentDate,
        activityCommissionPercent: req.body.activityCommissionPercent ?? existing.activityCommissionPercent,
        loanCommissionPercent: req.body.loanCommissionPercent ?? existing.loanCommissionPercent,
        raffleCommissionPercent: req.body.raffleCommissionPercent ?? existing.raffleCommissionPercent,
        allowMultipleRaffleWinners: req.body.allowMultipleRaffleWinners ?? existing.allowMultipleRaffleWinners
      });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const item = await prisma.vigencia.update({
      where: { id: existing.id },
      data: {
        ...configuration,
        ...(req.body.year !== undefined ? { year: Number(req.body.year) } : {}),
      }
    });
    await audit(req, "UPDATE", "vigencia", item.id, {
      status: item.status,
      collectionFrequencyDays: item.collectionFrequencyDays,
      startDate: item.startDate,
      lastPaymentDate: item.lastPaymentDate,
      activityCommissionPercent: item.activityCommissionPercent,
      loanCommissionPercent: item.loanCommissionPercent,
      raffleCommissionPercent: item.raffleCommissionPercent,
      allowMultipleRaffleWinners: item.allowMultipleRaffleWinners
    });
    res.json(item);
  } catch (error) { next(error); }
});

app.get("/api/socios", requirePermission("socios", "consultar"), async (req, res, next) => {
  try {
    const p = paginate(req.query);
    const where = { deletedAt: null };
    if (req.user.role === "SOCIO") {
      if (!req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
      where.id = req.memberId;
    }
    if (req.query.vigenciaId) where.vigenciaId = req.query.vigenciaId;
    if (req.query.status) where.status = req.query.status;
    if (req.query.search) where.OR = [
      { firstName: { contains: req.query.search, mode: "insensitive" } },
      { lastName: { contains: req.query.search, mode: "insensitive" } },
      { document: { contains: req.query.search, mode: "insensitive" } }
    ];
    const [items, total] = await Promise.all([prisma.member.findMany({ where, skip: p.skip, take: p.take, orderBy: { lastName: "asc" }, include: { vigencia: true } }), prisma.member.count({ where })]);
    res.json({ items: await applyFieldPermissions(req.user.role, "socios", items), total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.get("/api/perfil", requirePermission("perfil", "consultar"), async (req, res, next) => {
  try {
    if (!req.memberId) return res.status(404).json({ error: "No hay un perfil de socio asociado a esta cuenta" });
    const member = await prisma.member.findFirst({ where: { id: req.memberId, deletedAt: null }, include: { vigencia: true } });
    if (!member) return res.status(404).json({ error: "Perfil no encontrado" });
    const [item] = await applyFieldPermissions(req.user.role, "socios", [member]);
    res.json({ items: await applyFieldPermissions(req.user.role, "socios", [item]), total: 1 });
  } catch (error) { next(error); }
});

app.post("/api/socios", requirePermission("socios", "crear"), requireAdmin, async (req, res, next) => {
  try {
    const vigenciaId = await resolveVigenciaId(req.body.vigenciaId);
    if (!vigenciaId) return res.status(400).json({ error: "Debe existir una vigencia abierta" });
    if (!req.body.document?.trim() || !req.body.firstName?.trim() || !req.body.lastName?.trim()) {
      return res.status(400).json({ error: "Documento, nombres y apellidos son obligatorios" });
    }
    let raffleNumber;
    try { raffleNumber = normalizeMemberRaffleNumber(req.body.raffleNumber); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const item = await prisma.$transaction(async (tx) => {
      const member = await tx.member.create({ data: {
        document: req.body.document,
        firstName: req.body.firstName,
        lastName: req.body.lastName,
        birthDate: req.body.birthDate ? new Date(req.body.birthDate) : undefined,
        phone: req.body.phone,
        email: req.body.email,
        address: req.body.address,
        raffleNumber,
        raffleNumberRegisteredAt: raffleNumber ? new Date() : null,
        role: req.body.role || "SOCIO",
        status: req.body.status || "ACTIVO",
        vigenciaId
      } });
      if (member.role === "SOCIO") await ensureFutureRaffleEntries(tx, member);
      return member;
    }, { isolationLevel: "Serializable" });
    await audit(req, "CREATE", "member", item.id, { document: item.document, raffleNumber: item.raffleNumber });
    res.status(201).json(item);
  } catch (error) {
    if (error.code === "P2002") {
      const target = Array.isArray(error.meta?.target) ? error.meta.target.join(" ") : String(error.meta?.target || "");
      return res.status(409).json({
        error: target.includes("raffleNumber") || target.includes("numero_rifa")
          ? "Ese número de rifa ya está asignado en la vigencia"
          : "Ya existe un socio con ese documento o correo"
      });
    }
    next(error);
  }
});

app.patch("/api/socios/:id", requirePermission("socios", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const input = { ...req.body };
    delete input.raffleNumberRegisteredAt;
    let raffleNumber;
    if (Object.hasOwn(req.body, "raffleNumber")) {
      try { raffleNumber = normalizeMemberRaffleNumber(req.body.raffleNumber); }
      catch (error) { return res.status(400).json({ error: error.message }); }
    }
    const result = await prisma.$transaction(async (tx) => {
      const current = Object.hasOwn(req.body, "raffleNumber")
        ? await tx.member.findUnique({ where: { id: req.params.id }, select: { raffleNumber: true, raffleNumberRegisteredAt: true } })
        : null;
      const data = Object.hasOwn(req.body, "raffleNumber")
        ? {
          ...input,
          raffleNumber,
          raffleNumberRegisteredAt: raffleNumber !== current?.raffleNumber
            ? raffleNumber ? new Date() : null
            : current.raffleNumberRegisteredAt
        }
        : input;
      const member = await tx.member.update({ where: { id: req.params.id }, data });
      await ensureFutureRaffleEntries(tx, member);
      return { member, data };
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "member", result.member.id, result.data);
    res.json(result.member);
  } catch (error) {
    if (error.code === "P2002") {
      const target = Array.isArray(error.meta?.target) ? error.meta.target.join(" ") : String(error.meta?.target || "");
      return res.status(409).json({
        error: target.includes("raffleNumber") || target.includes("numero_rifa")
          ? "Ese número de rifa ya está asignado en la vigencia"
          : "Ya existe un socio con ese documento o correo"
      });
    }
    next(error);
  }
});

app.get("/api/ahorros/vigencias", requirePermission("ahorros", "consultar"), async (req, res, next) => {
  try {
    const member = req.user.role === "SOCIO"
      ? await prisma.member.findFirst({
        where: { id: req.memberId, deletedAt: null },
        select: { vigenciaId: true }
      })
      : null;
    if (req.user.role === "SOCIO" && !member) {
      await audit(req, "VIEW_MODULE_DENIED", "saving_vigencias", null, {
        role: req.user.role, module: "ahorros", reason: "missing_member_profile"
      });
      return res.status(403).json({ error: "Usuario sin socio vinculado" });
    }

    const items = await prisma.vigencia.findMany({
      where: buildSavingsVigenciaWhere(req.user.role, req.memberId, member?.vigenciaId),
      select: { id: true, year: true },
      orderBy: { year: "desc" }
    });
    await audit(req, "VIEW_MODULE", "saving_vigencias", null, {
      role: req.user.role,
      module: "ahorros",
      accessedAt: new Date().toISOString(),
      recordCount: items.length,
      ...(member ? { currentVigenciaId: member.vigenciaId } : {})
    });
    res.json({
      items: items.map((item) => ({
        ...item,
        ...(member ? { isCurrent: item.id === member.vigenciaId } : {})
      }))
    });
  } catch (error) {
    try {
      await audit(req, "VIEW_MODULE_ERROR", "saving_vigencias", null, {
        role: req.user?.role || "DESCONOCIDO",
        module: "ahorros",
        occurredAt: new Date().toISOString(),
        error: error.message
      });
    } catch (auditError) {
      console.error("No fue posible auditar el error al consultar las vigencias de ahorros:", auditError);
    }
    next(error);
  }
});

app.get("/api/ahorros", requirePermission("ahorros", "consultar"), async (req, res, next) => {
  try {
    const p = paginate(req.query);
    const where = buildSavingsWhere(req.user.role, req.memberId, req.query);
    if (req.user.role === "SOCIO") {
      if (!req.memberId) {
        await audit(req, "VIEW_MODULE_DENIED", "ahorros", null, {
          role: req.user.role, module: "ahorros", reason: "missing_member_profile"
        });
        return res.status(403).json({ error: "Usuario sin socio vinculado" });
      }
    }
    const [items, total, totals] = await Promise.all([
      prisma.saving.findMany({ where, skip: p.skip, take: p.take, orderBy: { date: "desc" }, include: { member: true, vigencia: true } }),
      prisma.saving.count({ where }),
      prisma.saving.aggregate({ where: { ...where, date: { lte: new Date() } }, _sum: { amount: true } })
    ]);
    const [sumField] = await applyFieldPermissions(req.user.role, "ahorros", [{ amount: totals._sum.amount || 0 }]);
    const savingsWithYear = items.map((item) => ({ ...item, vigenciaYear: item.vigencia?.year ?? null }));
    const visibleSavings = await applyFieldPermissions(req.user.role, "ahorros", savingsWithYear);
    await audit(req, "VIEW_MODULE", "ahorros", req.query.vigenciaId || null, {
      role: req.user.role,
      module: "ahorros",
      vigenciaId: req.query.vigenciaId || null,
      accessedAt: new Date().toISOString(),
      recordCount: total,
      ...(req.user.role === "SOCIO" ? { memberId: req.memberId } : {})
    });
    res.json({ items: presentSavings(req.user.role, items, visibleSavings), ...(Object.hasOwn(sumField, "amount") ? { sum: sumField.amount } : {}), total, page: p.page, pageSize: p.pageSize });
  } catch (error) {
    try {
      await audit(req, "VIEW_MODULE_ERROR", "ahorros", req.query.vigenciaId || null, {
        role: req.user?.role || "DESCONOCIDO",
        module: "ahorros",
        vigenciaId: req.query.vigenciaId || null,
        occurredAt: new Date().toISOString(),
        error: error.message
      });
    } catch (auditError) {
      console.error("No fue posible auditar el error al consultar ahorros:", auditError);
    }
    next(error);
  }
});

app.post("/api/ahorros", requirePermission("ahorros", "crear"), requireAdmin, async (req, res, next) => {
  try {
    const vigenciaId = await resolveVigenciaId(req.body.vigenciaId);
    const amount = Number(req.body.amount);
    if (!req.body.memberId || !vigenciaId || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: "Socio, vigencia y monto válido son obligatorios" });
    }
    let savingDate;
    try {
      savingDate = req.body.date ? parseCalendarDate(req.body.date, "la fecha del ahorro") : undefined;
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const result = await prisma.$transaction(async (tx) => {
      const period = await tx.vigencia.findFirst({ where: { id: vigenciaId, deletedAt: null, status: "ABIERTA" } });
      if (!period) {
        const error = new Error("Solo se pueden registrar ahorros en una vigencia abierta");
        error.status = 409;
        throw error;
      }
      const member = await tx.member.findFirst({
        where: { id: req.body.memberId, vigenciaId, status: "ACTIVO", deletedAt: null }
      });
      if (!member) {
        const error = new Error("El socio debe estar activo y pertenecer a la vigencia seleccionada");
        error.status = 400;
        throw error;
      }
      const item = await tx.saving.create({
        data: {
          memberId: req.body.memberId,
          vigenciaId,
          amount,
          date: savingDate,
          observation: req.body.observation
        }
      });
      await ensureFutureRaffleEntries(tx, member);
      return item;
    }, { isolationLevel: "Serializable" });
    const item = result;
    await audit(req, "CREATE", "saving", item.id, { amount: String(item.amount) });
    res.status(201).json(item);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/ahorros/:id", requirePermission("ahorros", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const data = {};
    if (req.body.date !== undefined) {
      try {
        data.date = parseCalendarDate(req.body.date, "la fecha del ahorro");
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
    }
    if (req.body.observation !== undefined) {
      if (req.body.observation !== null && typeof req.body.observation !== "string") {
        return res.status(400).json({ error: "La observación debe ser texto" });
      }
      data.observation = req.body.observation;
    }
    if (!Object.keys(data).length) return res.status(400).json({ error: "Indique la fecha o la observación que desea modificar" });

    const existing = await prisma.saving.findFirst({ where: { id: req.params.id, deletedAt: null }, include: { vigencia: true } });
    if (!existing) return res.status(404).json({ error: "No se encontró el ahorro" });
    if (existing.vigencia.status !== "ABIERTA") return res.status(409).json({ error: "Solo se pueden modificar ahorros de una vigencia abierta" });
    const item = await prisma.saving.update({ where: { id: existing.id }, data });
    await audit(req, "UPDATE", "saving", item.id, {
      date: item.date,
      observation: item.observation
    });
    res.json(item);
  } catch (error) { next(error); }
});

app.get("/api/prestamos", requirePermission("prestamos", "consultar"), async (req, res, next) => {
  try {
    await accrueLoanInterest();
    const p = paginate(req.query);
    const where = req.query.status ? { status: req.query.status, deletedAt: null } : { deletedAt: null };
    if (req.query.memberId) where.memberId = req.query.memberId;
    if (req.query.vigenciaId) where.vigenciaId = req.query.vigenciaId;
    if (req.query.search) where.OR = [
      { borrowerName: { contains: req.query.search, mode: "insensitive" } },
      { member: { OR: [
        { firstName: { contains: req.query.search, mode: "insensitive" } },
        { lastName: { contains: req.query.search, mode: "insensitive" } },
        { document: { contains: req.query.search, mode: "insensitive" } }
      ] } }
    ];
    if (req.user.role === "SOCIO") {
      if (!req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
      where.memberId = req.memberId;
    }
    const [items, total] = await Promise.all([prisma.loan.findMany({ where, skip: p.skip, take: p.take, orderBy: { date: "desc" }, include: { member: true, vigencia: true, payments: true } }), prisma.loan.count({ where })]);
    res.json({ items: await applyFieldPermissions(req.user.role, "prestamos", items), total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.post("/api/prestamos", requirePermission("prestamos", "crear"), requireAdmin, async (req, res, next) => {
  try {
    const principal = parseActivityAmount(req.body.principal, "Monto");
    const termsError = validateLoanTerms(req.body);
    if (termsError) return res.status(400).json({ error: termsError });
    const rate = Number(req.body.rate);
    const vigenciaId = await resolveVigenciaId(req.body.vigenciaId);
    const loanDate = req.body.date ? new Date(req.body.date) : new Date();
    if (!vigenciaId || !Number.isFinite(principal) || principal <= 0 || Number.isNaN(loanDate.getTime()) || loanDate > new Date()) {
      return res.status(400).json({ error: "Deudor, vigencia, monto y tasa válida son obligatorios" });
    }
    const item = await createLoan(prisma, { ...req.body, principal, vigenciaId, date: loanDate });
    await audit(req, "CREATE", "loan", item.id, { principal, rate, type: item.type, memberId: item.memberId });
    res.status(201).json(item);
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.patch("/api/prestamos/:id", requirePermission("prestamos", "editar"), requireAdmin, async (req, res, next) => {
  try {
    await accrueLoanInterest();
    const allowed = ["type", "memberId", "borrowerName", "principal", "rate", "date", "interestStartDays", "observations"];
    const data = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowed.includes(key)));
    if (!Object.keys(data).length) return res.status(400).json({ error: "No hay cambios para guardar" });
    if ("observations" in data && typeof data.observations !== "string") return res.status(400).json({ error: "Las observaciones deben ser texto" });
    if ("principal" in data) {
      data.principal = parseActivityAmount(data.principal, "Monto");
      if (data.principal <= 0) return res.status(400).json({ error: "El monto debe ser mayor que cero" });
    }
    if ("date" in data) {
      if (typeof data.date !== "string" || !data.date.trim()) return res.status(400).json({ error: "Indique una fecha de desembolso válida" });
      data.date = new Date(data.date);
    }
    const item = await updateLoan(prisma, req.params.id, data);
    await audit(req, "UPDATE", "loan", item.id, { fields: Object.keys(data) });
    res.json(item);
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.get("/api/prestamos/resumen", requirePermission("prestamos", "consultar"), async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    await accrueLoanInterest();
    const loanWhere = { deletedAt: null, ...(req.query.vigenciaId ? { vigenciaId: req.query.vigenciaId } : {}) };
    if (req.user.role === "SOCIO") {
      if (!req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
      loanWhere.memberId = req.memberId;
    }
    const [loans, payments, memberCount] = await Promise.all([
      prisma.loan.findMany({ where: loanWhere, select: { memberId: true, principal: true, balance: true, pendingInterest: true, generatedInterest: true, status: true } }),
      prisma.loanPayment.findMany({ where: { loan: loanWhere, annulledAt: null }, select: { amount: true, principal: true, interest: true } }),
      req.user.role === "SOCIO"
        ? Promise.resolve(1)
        : prisma.member.count({ where: { status: "ACTIVO", ...(req.query.vigenciaId ? { vigenciaId: req.query.vigenciaId } : {}) } })
    ]);
    const membersWithDebt = new Set(
      loans.filter((loan) => Number(loan.balance) > 0 || Number(loan.pendingInterest) > 0)
        .map((loan) => loan.memberId)
        .filter(Boolean)
    ).size;
    const summary = {
      capitalPrestadoTotal: loans.reduce((sum, loan) => sum + Number(loan.principal), 0),
      capitalRecuperado: payments.reduce((sum, payment) => sum + Number(payment.principal), 0),
      capitalPendiente: loans.reduce((sum, loan) => sum + Number(loan.balance), 0),
      interesesGenerados: loans.reduce((sum, loan) => sum + Number(loan.generatedInterest), 0),
      interesesPendientes: loans.reduce((sum, loan) => sum + Number(loan.pendingInterest), 0),
      interesesRecaudados: payments.reduce((sum, payment) => sum + Number(payment.interest), 0),
      carteraTotal: loans.reduce((sum, loan) => sum + Number(loan.balance) + Number(loan.pendingInterest), 0),
      totalRecaudado: payments.reduce((sum, payment) => sum + Number(payment.amount), 0),
      prestamosActivos: loans.filter((loan) => loan.status === "ACTIVO").length,
      prestamosFinalizados: loans.filter((loan) => ["FINALIZADO", "PAGADO"].includes(loan.status)).length,
      prestamosCancelados: loans.filter((loan) => Number(loan.balance) === 0 && Number(loan.pendingInterest) === 0).length,
      prestamosConDeuda: loans.filter((loan) => Number(loan.balance) > 0 || Number(loan.pendingInterest) > 0).length,
      sociosConDeuda: membersWithDebt,
      sociosAlDia: Math.max(0, memberCount - membersWithDebt)
    };
    summary.gananciasDistribuibles = summary.interesesRecaudados;
    res.json(await applyObjectFieldPermissions(req.user.role, "prestamos", summary));
  } catch (error) { next(error); }
});

app.post("/api/pagos", requirePermission("pagos", "crear"), requireAdmin, async (req, res, next) => {
  try {
    const amount = parseActivityAmount(req.body.amount, "El valor del pago");
    const paymentDate = req.body.date ? new Date(req.body.date) : new Date();
    const concept = req.body.concept;
    if (!req.body.loanId || amount <= 0) return res.status(400).json({ error: "Préstamo y valor de pago válido son obligatorios" });
    if (!["INTERES", "CAPITAL"].includes(concept)) return res.status(400).json({ error: "Seleccione si el pago corresponde a intereses o capital" });
    if (Number.isNaN(paymentDate.getTime()) || paymentDate > new Date()) return res.status(400).json({ error: "La fecha del pago no es válida" });
    const result = await prisma.$transaction(async (tx) => {
      const loan = await tx.loan.findUnique({ where: { id: req.body.loanId }, include: { vigencia: true } });
      if (!loan) return { error: "Préstamo no encontrado", status: 404 };
      if (loan.status !== "ACTIVO") return { error: "El préstamo no está activo", status: 400 };
      if (loan.vigencia.status !== "ABIERTA") return { error: "Solo se pueden registrar pagos mientras la vigencia del préstamo esté abierta", status: 409 };
      if (utcDay(paymentDate) < utcDay(loan.date)) return { error: "La fecha del pago no puede ser anterior al desembolso", status: 400 };
      const createdPayment = await tx.loanPayment.create({ data: {
        loanId: loan.id,
        amount,
        principal: concept === "CAPITAL" ? amount : 0,
        interest: concept === "INTERES" ? amount : 0,
        mora: 0,
        previousBalance: Number(loan.balance),
        newBalance: Number(loan.balance),
        observations: req.body.observations || null,
        recordedBy: req.user.sub,
        date: paymentDate
      } });
      const activePayments = await tx.loanPayment.findMany({
        where: { loanId: loan.id, annulledAt: null },
        orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      });
      const ledger = recalculateLoanLedger({
        principal: loan.principal,
        rate: loan.rate,
        date: loan.date,
        anchorAt: loan.interestAnchorAt,
        payments: activePayments,
        now: new Date()
      });
      const calculatedPayments = new Map(ledger.payments.map((entry) => [entry.id, entry]));
      let payment;
      for (const entry of activePayments) {
        const calculated = calculatedPayments.get(entry.id);
        const data = {
          amount: calculated.amount,
          interest: calculated.interest,
          principal: calculated.principal,
          previousBalance: calculated.previousBalance,
          newBalance: calculated.newBalance
        };
        const changed = ["interest", "principal", "previousBalance", "newBalance"]
          .some((key) => Number(entry[key]) !== data[key]);
        const updated = await tx.loanPayment.update({ where: { id: entry.id }, data });
        if (entry.id === createdPayment.id) payment = updated;
        else if (changed) {
          const previousConcept = inferPaymentConcept(entry);
          await audit(req, "RECALCULATE", "loan_payment", entry.id, {
            reason: "Recalcular conceptos al registrar un pago",
            concept: previousConcept,
            previous: {
              interest: String(entry.interest), principal: String(entry.principal),
              previousBalance: String(entry.previousBalance), newBalance: String(entry.newBalance)
            },
            calculated: data
          }, tx);
        }
      }
      await tx.loan.update({ where: { id: loan.id }, data: {
        balance: ledger.balance,
        pendingInterest: ledger.pendingInterest,
        generatedInterest: ledger.generatedInterest,
        lastInterestAt: ledger.lastInterestAt,
        status: ledger.status
      } });
      return { payment };
    }, { isolationLevel: "Serializable" });
    if (result.error) return res.status(result.status).json({ error: result.error });
    const { payment } = result;
    await audit(req, "CREATE", "loan_payment", payment.id, {
      loanId: payment.loanId, amount: String(payment.amount),
      interest: String(payment.interest), principal: String(payment.principal),
      previousBalance: String(payment.previousBalance), newBalance: String(payment.newBalance)
    });
    res.status(201).json(payment);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.get("/api/pagos", requirePermission("pagos", "consultar"), async (req, res, next) => {
  try {
    await accrueLoanInterest();
    const p = paginate(req.query);
    const loanWhere = {};
    if (req.user.role === "SOCIO") {
      if (!req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
      loanWhere.memberId = req.memberId;
    }
    const where = { loan: loanWhere };
    if (req.query.loanId) where.loanId = req.query.loanId;
    if (req.query.status === "ANULADO") where.annulledAt = { not: null };
    if (req.query.status === "REGISTRADO") where.annulledAt = null;
    if (req.query.date) {
      const day = new Date(`${req.query.date}T00:00:00.000Z`);
      const nextDay = new Date(day);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      where.date = { gte: day, lt: nextDay };
    }
    if (req.query.search) where.loan = {
      ...loanWhere,
      OR: [
        { borrowerName: { contains: req.query.search, mode: "insensitive" } },
        { member: { OR: [
          { firstName: { contains: req.query.search, mode: "insensitive" } },
          { lastName: { contains: req.query.search, mode: "insensitive" } }
        ] } }
      ]
    };
    const [items, total] = await Promise.all([
      prisma.loanPayment.findMany({ where, skip: p.skip, take: p.take, orderBy: { date: "desc" }, include: { loan: { include: { member: true } }, recordedByUser: { select: { firstName: true, lastName: true } } } }),
      prisma.loanPayment.count({ where })
    ]);
    res.json({ items: await applyFieldPermissions(req.user.role, "pagos", items), total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

async function paymentBelongsToClosedSettlement(tx, payment) {
  if (!["LIQUIDADA", "CERRADA"].includes(payment.loan.vigencia.status)) return false;
  const last = await tx.liquidation.findFirst({
    where: { vigenciaId: payment.loan.vigenciaId },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true }
  });
  return !last || payment.createdAt <= last.createdAt;
}

app.patch("/api/pagos/:id", requirePermission("pagos", "editar"), requireAdmin, async (req, res, next) => {
  try {
    await accrueLoanInterest();
    const paymentDate = req.body.date ? new Date(req.body.date) : null;
    if (paymentDate && (Number.isNaN(paymentDate.getTime()) || paymentDate > new Date())) return res.status(400).json({ error: "La fecha del pago no es válida" });
    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.loanPayment.findUnique({ where: { id: req.params.id }, include: { loan: { include: { vigencia: true } } } });
      if (!payment || payment.annulledAt) return { error: "Pago activo no encontrado", status: 404 };
      if (await paymentBelongsToClosedSettlement(tx, payment)) return { error: "No se puede modificar un pago incluido en una liquidación", status: 409 };
      if (paymentDate && utcDay(paymentDate) < utcDay(payment.loan.date)) return { error: "La fecha del pago no puede ser anterior al desembolso", status: 400 };
      if (paymentDate && utcDay(paymentDate) < utcDay(payment.loan.lastInterestAt)) return { error: "La fecha del pago no puede ser anterior al último cálculo de intereses", status: 400 };
      const laterPayment = await tx.loanPayment.findFirst({ where: { loanId: payment.loanId, annulledAt: null, createdAt: { gt: payment.createdAt } } });
      if (laterPayment || utcDay(payment.loan.lastInterestAt) > utcDay(payment.date)) return { error: "No se puede editar un pago después de pagos o intereses posteriores; anúlelo mediante el procedimiento contable", status: 409 };
      const amount = req.body.amount === undefined ? Number(payment.amount) : Number(req.body.amount);
      if (!Number.isFinite(amount) || amount <= 0) return { error: "El valor del pago debe ser mayor que cero", status: 400 };
      const loan = payment.loan;
      const priorBalance = roundMoney(Number(loan.balance) + Number(payment.principal));
      const priorInterest = roundMoney(Number(loan.pendingInterest) + Number(payment.interest));
      const allocation = allocatePaymentByConcept(amount, priorBalance, priorInterest, inferPaymentConcept(payment));
      if (!allocation) return { error: "El pago supera el saldo disponible para su concepto", status: 400 };
      const updated = await tx.loanPayment.update({ where: { id: payment.id }, data: {
        amount: allocation.amount, interest: allocation.interest, principal: allocation.principal,
        previousBalance: priorBalance, newBalance: allocation.balance,
        observations: req.body.observations === undefined ? payment.observations : req.body.observations,
        date: paymentDate || payment.date
      } });
      await tx.loan.update({ where: { id: loan.id }, data: {
        balance: allocation.balance, pendingInterest: allocation.pendingInterest,
        status: allocation.balance === 0 && allocation.pendingInterest === 0 ? "FINALIZADO" : "ACTIVO"
      } });
      return { payment: updated };
    }, { isolationLevel: "Serializable" });
    if (result.error) return res.status(result.status).json({ error: result.error });
    await audit(req, "UPDATE", "loan_payment", result.payment.id, { amount: String(result.payment.amount) });
    res.json(result.payment);
  } catch (error) { next(error); }
});

app.delete("/api/pagos/:id", requirePermission("pagos", "eliminar"), requireAdmin, async (req, res, next) => {
  try {
    await accrueLoanInterest();
    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.loanPayment.findUnique({ where: { id: req.params.id }, include: { loan: { include: { vigencia: true } } } });
      if (!payment || payment.annulledAt) return { error: "Pago activo no encontrado", status: 404 };
      if (await paymentBelongsToClosedSettlement(tx, payment)) return { error: "No se puede anular un pago incluido en una liquidación", status: 409 };
      const laterPayment = await tx.loanPayment.findFirst({ where: { loanId: payment.loanId, annulledAt: null, createdAt: { gt: payment.createdAt } } });
      if (laterPayment || utcDay(payment.loan.lastInterestAt) > utcDay(payment.date)) return { error: "No se puede anular un pago después de pagos o intereses posteriores; primero debe corregirse el movimiento más reciente", status: 409 };
      const loan = payment.loan;
      const balance = roundMoney(Number(loan.balance) + Number(payment.principal));
      const pendingInterest = roundMoney(Number(loan.pendingInterest) + Number(payment.interest));
      const annulled = await tx.loanPayment.update({ where: { id: payment.id }, data: {
        annulledAt: new Date(), annulledBy: req.user.sub,
        cancellationReason: req.body.reason || "Anulación administrativa"
      } });
      await tx.loan.update({ where: { id: loan.id }, data: { balance, pendingInterest, status: "ACTIVO" } });
      return { payment: annulled };
    }, { isolationLevel: "Serializable" });
    if (result.error) return res.status(result.status).json({ error: result.error });
    await audit(req, "ANNUL", "loan_payment", result.payment.id, { reason: result.payment.cancellationReason });
    res.json({ id: result.payment.id, annulledAt: result.payment.annulledAt });
  } catch (error) { next(error); }
});

app.get("/api/actividades", requirePermission("actividades", "consultar"), async (req, res, next) => {
  try {
    const p = paginate(req.query);
    const where = req.user.role === "SOCIO"
      ? { deletedAt: null, OR: [{ participants: { some: { memberId: req.memberId || "" } } }, { sales: { some: { memberId: req.memberId || "" } } }] }
      : { deletedAt: null };
    if (req.query.vigenciaId) where.vigenciaId = req.query.vigenciaId;
    if (req.query.search) where.AND = [{ OR: [
      { name: { contains: req.query.search, mode: "insensitive" } },
      { description: { contains: req.query.search, mode: "insensitive" } }
    ] }];
    if (req.query.date) {
      const day = new Date(`${req.query.date}T00:00:00.000Z`);
      const nextDay = new Date(day);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      where.date = { gte: day, lt: nextDay };
    }
    const [items, total] = await Promise.all([
      prisma.activity.findMany({
        where,
        skip: p.skip,
        take: p.take,
        orderBy: { date: "desc" },
        include: {
          vigencia: true,
          sales: { select: { quantity: true, unitCost: true, unitPrice: true, payments: { select: { amount: true } } } },
          participants: {
            include: {
              member: true,
              payments: {
                orderBy: { paidAt: "asc" },
                include: { recordedBy: { select: { firstName: true, lastName: true } } }
              }
            },
            orderBy: { member: { lastName: "asc" } }
          }
        }
      }),
      prisma.activity.count({ where })
    ]);
    const closureEvents = items.length ? await prisma.auditLog.findMany({
      where: { entity: "activity", action: { in: ["ACTIVITY_CLOSED", "ACTIVITY_REOPENED"] }, entityId: { in: items.map(({ id }) => id) } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, action: true, entityId: true, createdAt: true }
    }) : [];
    const latestEvents = latestActivityClosureEvents(closureEvents);
    const withBalances = items.map((activity) => {
      const { sales, ...activityWithoutSales } = activity;
      const equalGains = calculateActivityParticipantGains(
        { ...activity, sales: sales || [] },
        activity.participants,
        new Map()
      );
      const gainsByMember = new Map(equalGains.map(({ memberId, gain }) => [memberId, gain]));
      const participants = activity.participants.map((participant) => {
        const balance = calculateParticipantBalance(
          activity.participantCost,
          participant.payments.map((payment) => payment.amount)
        );
        return {
          ...participant,
          gain: gainsByMember.get(participant.memberId) ?? participant.gain,
          ...balance,
          paymentStatus: balance.balance === 0
            ? "PAGADO"
            : Number(balance.amountPaid) > 0
              ? "ABONADO"
              : "PENDIENTE"
        };
      });
      return {
        ...activityWithoutSales,
        closedAt: latestEvents.get(activity.id)?.action === "ACTIVITY_CLOSED" ? latestEvents.get(activity.id).createdAt : null,
        ...(req.user.role === "ADMINISTRADOR"
          ? { financialSummary: { ...summarizeActivityFinancials(activity, sales || []), ...summarizeActivityReceivables(activity) } }
          : {}),
        participants: req.user.role === "SOCIO"
          ? participants.filter((participant) => participant.memberId === req.memberId)
          : participants
      };
    });
    const visibleActivities = await applyFieldPermissions(req.user.role, "actividades", withBalances);
    const itemsWithCapabilities = visibleActivities.map((activity, index) => ({
      ...activity,
      closedAt: withBalances[index].closedAt,
      ...(req.user.role === "ADMINISTRADOR" && withBalances[index].vigencia
        ? { vigencia: { ...activity.vigencia, status: withBalances[index].vigencia.status } }
        : {}),
      canManageSales: !withBalances[index].closedAt && canManageActivitySales(req.user.role, withBalances[index].vigencia?.status)
    }));
    res.json({ items: itemsWithCapabilities, total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.get("/api/actividades/:id/cierre/validar", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const activity = await loadActivityClosureContext(prisma, req.params.id);
    if (!activity) return res.status(404).json({ error: "Actividad no encontrada" });
    await assertActivityOpen(prisma, activity);
    res.set("Cache-Control", "private, no-store").json({
      activityId: activity.id,
      activityName: activity.name,
      activityDate: activity.date,
      status: "ABIERTA",
      ...inspectActivityClosure(activity)
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/actividades/:id/cerrar", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const observations = String(req.body.observations || "").trim();
    if (observations.length > 2000) return res.status(400).json({ error: "Las observaciones no pueden superar 2000 caracteres" });
    if (req.body.confirmOperationalCompleteness !== true) {
      return res.status(400).json({ error: "Confirme que los ingresos, gastos, ventas y movimientos están completos" });
    }
    const result = await prisma.$transaction(async (tx) => {
      let activity = await loadActivityClosureContext(tx, req.params.id);
      if (!activity) { const error = new Error("Actividad no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, activity);
      await recalculateActivityGains(tx, activity);
      activity = await loadActivityClosureContext(tx, req.params.id);
      const validation = inspectActivityClosure(activity);
      if (!validation.canClose) {
        const error = new Error("No se puede cerrar la actividad hasta resolver las validaciones pendientes");
        error.status = 409;
        error.closure = validation;
        throw error;
      }
      const closedAt = new Date();
      await audit(req, "ACTIVITY_CLOSED", "activity", activity.id, {
        status: "CERRADA",
        closedAt: closedAt.toISOString(),
        participantCount: validation.participantCount,
        directIncome: validation.financialSummary.directIncome,
        directCosts: validation.financialSummary.directCosts,
        activityGain: validation.financialSummary.activityGain,
        salesIncome: validation.financialSummary.salesIncome,
        salesCosts: validation.financialSummary.salesCosts,
        salesGain: validation.financialSummary.salesGain,
        totalIncome: validation.financialSummary.totalIncome,
        totalCosts: validation.financialSummary.totalCosts,
        totalGain: validation.financialSummary.gain,
        assignedGain: validation.assignedGain,
        participantsPending: validation.receivables.participantsPending,
        salesPending: validation.receivables.salesPending,
        totalPending: validation.receivables.totalPending,
        pendingParticipants: validation.pendingParticipants,
        pendingSales: validation.pendingSales,
        observations,
        operationalCompletenessConfirmed: true
      }, tx);
      return { closedAt, closure: validation };
    }, { isolationLevel: "Serializable" });
    res.json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message, ...(error.closure ? { closure: error.closure } : {}) });
    next(error);
  }
});

app.post("/api/actividades/:id/reabrir", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({ error: "Indique un motivo de reapertura entre 5 y 500 caracteres" });
    }
    const result = await prisma.$transaction(async (tx) => {
      const activity = await loadActivityClosureContext(tx, req.params.id);
      if (!activity) { const error = new Error("Actividad no encontrada"); error.status = 404; throw error; }
      const latest = await tx.auditLog.findFirst({
        where: { entity: "activity", entityId: activity.id, action: { in: ["ACTIVITY_CLOSED", "ACTIVITY_REOPENED"] } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, action: true, createdAt: true }
      });
      assertActivityCanReopen(activity.vigencia.status, latest);
      await recalculateActivityGains(tx, activity);
      const reopenedAt = new Date();
      await audit(req, "ACTIVITY_REOPENED", "activity", activity.id, {
        reason,
        activityName: activity.name,
        previousStatus: "CERRADA",
        newStatus: "ABIERTA",
        previousClosureId: latest.id,
        reopenedAt: reopenedAt.toISOString()
      }, tx);
      return { id: activity.id, status: "ABIERTA", reopenedAt };
    }, { isolationLevel: "Serializable" });
    res.json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

function requireActivityProductClient(_req, res, next) {
  if (!prisma.activityProduct) {
    return res.status(503).json({ error: "El cliente Prisma no incluye el catálogo de productos. Detenga el backend, ejecute pnpm --filter @natillera/backend prisma:generate y reinicie el backend." });
  }
  next();
}

app.get("/api/actividades/:id/productos", requirePermission("actividades", "consultar"), requireAdmin, requireActivityProductClient, async (req, res, next) => {
  try {
    const activity = await prisma.activity.findFirst({ where: { id: req.params.id, deletedAt: null }, select: { id: true } });
    if (!activity) return res.status(404).json({ error: "Actividad no encontrada" });
    const items = await prisma.activityProduct.findMany({ where: { activityId: activity.id }, orderBy: [{ name: "asc" }, { id: "asc" }] });
    res.json({ items: await applyFieldPermissions(req.user.role, "actividades", items) });
  } catch (error) { next(error); }
});

app.post("/api/actividades/:id/productos", requirePermission("actividades", "editar"), requireAdmin, requireActivityProductClient, async (req, res, next) => {
  try {
    const data = parseActivityProduct(req.body);
    const product = await prisma.$transaction(async (tx) => {
      const activity = await tx.activity.findFirst({ where: { id: req.params.id, deletedAt: null }, include: { vigencia: true } });
      if (!activity) { const error = new Error("Actividad no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, activity);
      return tx.activityProduct.create({ data: { ...data, activityId: activity.id } });
    }, { isolationLevel: "Serializable" });
    await audit(req, "CREATE", "activity_product", product.id, { activityId: req.params.id, ...data });
    res.status(201).json(product);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.put("/api/actividades/:id/productos/:productId", requirePermission("actividades", "editar"), requireAdmin, requireActivityProductClient, async (req, res, next) => {
  try {
    const data = parseActivityProduct(req.body);
    const product = await prisma.$transaction(async (tx) => {
      const existing = await tx.activityProduct.findFirst({
        where: { id: req.params.productId, activityId: req.params.id, activity: { deletedAt: null } },
        include: { activity: { include: { vigencia: true } } }
      });
      if (!existing) { const error = new Error("Producto no encontrado"); error.status = 404; throw error; }
      await assertActivityOpen(tx, existing.activity);
      return tx.activityProduct.update({ where: { id: existing.id }, data });
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "activity_product", product.id, { activityId: req.params.id, ...data });
    res.json(product);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.get("/api/actividades/:id/ventas", requirePermission("actividades", "consultar"), async (req, res, next) => {
  try {
    const role = req.user.role;
    const memberId = role === "SOCIO" ? req.memberId : null;
    if (role === "SOCIO" && !memberId) {
      await audit(req, "VIEW_MODULE_DENIED", "activity_sales", req.params.id, { role, module: "ventas", reason: "missing_member_profile" });
      return res.status(403).json({ error: "Usuario sin socio vinculado" });
    }
    const { activityWhere, salesWhere } = activitySalesScope(role, memberId, req.params.id);
    const activity = await prisma.activity.findFirst({
      where: activityWhere,
      select: { id: true, name: true, date: true }
    });
    if (!activity) {
      await audit(req, "VIEW_MODULE_DENIED", "activity_sales", req.params.id, { role, module: "ventas", reason: "activity_not_accessible" });
      return res.status(404).json({ error: "Actividad no encontrada" });
    }
    const sales = await prisma.activitySale.findMany({
      where: salesWhere,
      include: {
        member: { select: { id: true, firstName: true, lastName: true } },
        payments: { orderBy: { paidAt: "asc" }, include: { recordedBy: { select: { firstName: true, lastName: true } } } }
      }, orderBy: { createdAt: "asc" }
    });
    const items = await applyFieldPermissions(role, "actividades", sales.map((sale) => ({
      ...saleWithBalance(sale),
      date: sale.createdAt
    })));
    const summary = items.reduce((result, sale) => ({
      totalPurchases: result.totalPurchases + Number(sale.amountDue || 0),
      totalPending: result.totalPending + Number(sale.balance || 0),
      purchaseCount: result.purchaseCount + 1
    }), { totalPurchases: 0, totalPending: 0, purchaseCount: 0 });
    await audit(req, "VIEW_MODULE", "activity_sales", activity.id, {
      role,
      module: "ventas",
      accessedAt: new Date().toISOString(),
      recordCount: items.length,
      ...(role === "SOCIO" ? { memberId } : {})
    });
    res.json({ items, summary });
  } catch (error) {
    try {
      await audit(req, "VIEW_MODULE_ERROR", "activity_sales", req.params.id, {
        role: req.user?.role || "DESCONOCIDO",
        module: "ventas",
        occurredAt: new Date().toISOString(),
        error: error.message
      });
    } catch (auditError) {
      console.error("No fue posible auditar el error al consultar ventas:", auditError);
    }
    next(error);
  }
});

app.post("/api/actividades/:id/ventas", requirePermission("actividades", "editar"), requireAdmin, requireActivityProductClient, async (req, res, next) => {
  try {
    if (typeof req.body.memberId !== "string" || !req.body.memberId) return res.status(400).json({ error: "Seleccione el socio comprador" });
    const batchRequest = Array.isArray(req.body.items);
    const requestedItems = batchRequest
      ? req.body.items
      : [{ productId: req.body.productId, quantity: req.body.quantity }];
    if (!requestedItems.length || requestedItems.length > 100) {
      return res.status(400).json({ error: "Agregue entre 1 y 100 productos a la venta" });
    }
    if (requestedItems.some((item) => !item || typeof item.productId !== "string" || !item.productId)) {
      return res.status(400).json({ error: "Seleccione un producto para cada artículo de la venta" });
    }
    const initialPayment = parseActivityAmount(req.body.initialPayment ?? 0, "Abono inicial");
    const sales = await prisma.$transaction(async (tx) => {
      const activity = await tx.activity.findFirst({ where: { id: req.params.id, deletedAt: null }, include: { vigencia: true } });
      if (!activity) { const error = new Error("Actividad no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, activity);
      const member = await tx.member.findFirst({ where: { id: req.body.memberId, vigenciaId: activity.vigenciaId, status: "ACTIVO", deletedAt: null } });
      if (!member) { const error = new Error("El comprador debe ser un socio activo de la vigencia"); error.status = 400; throw error; }
      const productIds = [...new Set(requestedItems.map((item) => item.productId))];
      const products = await tx.activityProduct.findMany({ where: { id: { in: productIds }, activityId: activity.id } });
      if (products.length !== productIds.length) {
        const error = new Error("Todos los productos deben pertenecer a esta actividad"); error.status = 400; throw error;
      }
      const productsById = new Map(products.map((product) => [product.id, product]));
      let saleLines;
      try {
        saleLines = requestedItems.map((item) => {
          const product = productsById.get(item.productId);
          const unitPrice = parseActivityAmount(item.unitPrice ?? product.unitPrice, "Valor unitario del producto");
          const quantity = parseSaleQuantity(item.quantity, product.unitCost, unitPrice);
          const saleData = snapshotSaleProduct(product, quantity, 0, unitPrice);
          return {
            productId: product.id,
            saleData,
            price: calculateSaleTotals(saleData).price
          };
        });
      } catch (error) {
        if (error instanceof RangeError) error.status = 400;
        throw error;
      }
      let allocations;
      try {
        allocations = allocateInitialSalePayment(saleLines.map((line) => line.price), initialPayment);
      } catch (error) {
        if (error instanceof RangeError) error.status = 400;
        throw error;
      }
      const created = [];
      for (const [index, line] of saleLines.entries()) {
        const amount = allocations[index];
        created.push(await tx.activitySale.create({
          data: {
            ...line.saleData,
            activityId: activity.id,
            memberId: member.id,
            ...(amount > 0 ? { payments: { create: { amount, recordedById: req.user.sub } } } : {})
          }
        }));
      }
      await recalculateActivityGains(tx, activity);
      return created.map((sale, index) => ({
        sale,
        productId: saleLines[index].productId,
        initialPayment: allocations[index]
      }));
    }, { isolationLevel: "Serializable" });
    for (const { sale, productId, initialPayment: allocatedPayment } of sales) {
      await audit(req, "CREATE", "activity_sale", sale.id, {
        activityId: req.params.id, memberId: req.body.memberId,
        productId, quantity: sale.quantity, initialPayment: allocatedPayment
      });
    }
    if (batchRequest) return res.status(201).json({ items: sales.map(({ sale }) => sale) });
    const [{ sale }] = sales;
    res.status(201).json(sale);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.put("/api/actividades/:id/ventas/:saleId", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const sale = await tx.activitySale.findFirst({
        where: { id: req.params.saleId, activityId: req.params.id, activity: { deletedAt: null } },
        include: { activity: { include: { vigencia: true } }, payments: true }
      });
      if (!sale) { const error = new Error("Venta no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, sale.activity);
      const quantity = parseSaleQuantity(req.body.quantity, sale.unitCost, sale.unitPrice);
      const paid = calculateParticipantBalance(0, sale.payments.map((payment) => payment.amount)).amountPaid;
      if (calculateSaleTotals({ quantity, unitCost: sale.unitCost, unitPrice: sale.unitPrice }).price < paid) { const error = new Error("El valor de la venta no puede ser menor que los abonos registrados"); error.status = 409; throw error; }
      const updated = await tx.activitySale.update({ where: { id: sale.id }, data: { quantity } });
      await recalculateActivityGains(tx, sale.activity);
      return updated;
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "activity_sale", result.id, { quantity: result.quantity });
    res.json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.delete("/api/actividades/:id/ventas/:saleId", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    await prisma.$transaction(async (tx) => {
      const sale = await tx.activitySale.findFirst({
        where: { id: req.params.saleId, activityId: req.params.id, activity: { deletedAt: null } },
        include: {
          activity: { include: { vigencia: true } },
          payments: { select: { id: true, amount: true, paidAt: true, observations: true } },
          member: { select: { firstName: true, lastName: true } }
        }
      });
      if (!sale) { const error = new Error("Venta no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, sale.activity);
      for (const payment of sale.payments) {
        await audit(req, "DELETE", "activity_sale_payment", payment.id, {
          saleId: sale.id, amount: String(payment.amount), paidAt: payment.paidAt.toISOString(),
          observations: payment.observations, reason: "Eliminación de la venta asociada"
        }, tx);
      }
      if (sale.payments.length) {
        await tx.activitySalePayment.deleteMany({ where: { saleId: sale.id } });
      }
      await tx.activitySale.delete({ where: { id: sale.id } });
      await audit(req, "DELETE", "activity_sale", sale.id, {
        activityId: req.params.id, memberId: sale.memberId,
        memberName: `${sale.member.firstName} ${sale.member.lastName}`.trim(),
        product: sale.product, quantity: sale.quantity,
        paymentsDeleted: sale.payments.length,
        amountPaidDeleted: String(sale.payments.reduce((total, payment) => total + Number(payment.amount), 0))
      }, tx);
      await recalculateActivityGains(tx, sale.activity);
    }, { isolationLevel: "Serializable" });
    res.json({ id: req.params.saleId });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/actividades/:id/ventas/:saleId/abonos", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const amount = parseActivityAmount(req.body.amount, "El abono");
    if (amount <= 0) return res.status(400).json({ error: "El abono debe ser mayor que cero" });
    const result = await prisma.$transaction(async (tx) => {
      const sale = await tx.activitySale.findFirst({
        where: { id: req.params.saleId, activityId: req.params.id, activity: { deletedAt: null } },
        include: { payments: true, activity: { include: { vigencia: true } } }
      });
      if (!sale) { const error = new Error("Venta no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, sale.activity);
      const balance = saleWithBalance(sale).balance;
      if (amount > balance) { const error = new Error(`El abono supera el saldo pendiente de ${balance}`); error.status = 400; throw error; }
      return tx.activitySalePayment.create({ data: {
        saleId: sale.id, amount, recordedById: req.user.sub, observations: req.body.observations || null
      } });
    }, { isolationLevel: "Serializable" });
    await audit(req, "PAYMENT", "activity_sale_payment", result.id, { saleId: req.params.saleId, amount });
    res.status(201).json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/actividades/:id/ventas/:saleId/abonos/:paymentId", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const amount = parseActivityAmount(req.body.amount, "El abono");
    if (amount <= 0) return res.status(400).json({ error: "El abono debe ser mayor que cero" });
    const paidAt = req.body.paidAt ? parseActivityPaymentDate(req.body.paidAt, "La fecha del abono") : null;
    if (paidAt && paidAt > new Date()) {
      return res.status(400).json({ error: "La fecha del abono no es válida" });
    }
    const result = await prisma.$transaction(async (tx) => {
      const sale = await tx.activitySale.findFirst({
        where: { id: req.params.saleId, activityId: req.params.id, activity: { deletedAt: null } },
        include: {
          activity: { include: { vigencia: true } },
          payments: true
        }
      });
      if (!sale) { const error = new Error("Venta no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, sale.activity);
      const payment = sale.payments.find((entry) => entry.id === req.params.paymentId);
      if (!payment) { const error = new Error("Abono no encontrado"); error.status = 404; throw error; }
      const balance = participantBalanceWithoutPayment(calculateSaleTotals(sale).price, sale.payments, payment.id);
      if (amount > balance.balance) {
        const error = new Error(`El abono supera el saldo disponible de ${balance.balance}`); error.status = 400; throw error;
      }
      const updated = await tx.activitySalePayment.update({
        where: { id: payment.id },
        data: {
          amount,
          ...(paidAt ? { paidAt } : {}),
          ...(req.body.observations !== undefined ? { observations: req.body.observations || null } : {})
        }
      });
      return { payment: updated, previous: payment };
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "activity_sale_payment", result.payment.id, {
      saleId: req.params.saleId, amount: String(result.payment.amount),
      paidAt: result.payment.paidAt.toISOString(), observations: result.payment.observations,
      previous: {
        amount: String(result.previous.amount),
        paidAt: result.previous.paidAt.toISOString(),
        observations: result.previous.observations
      }
    });
    res.json(result.payment);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.delete("/api/actividades/:id/ventas/:saleId/abonos/:paymentId", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    await prisma.$transaction(async (tx) => {
      const sale = await tx.activitySale.findFirst({
        where: { id: req.params.saleId, activityId: req.params.id, activity: { deletedAt: null } },
        include: {
          activity: { include: { vigencia: true } },
          payments: { where: { id: req.params.paymentId } }
        }
      });
      if (!sale) { const error = new Error("Venta no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, sale.activity);
      const payment = sale.payments[0];
      if (!payment) { const error = new Error("Abono no encontrado"); error.status = 404; throw error; }
      await tx.activitySalePayment.delete({ where: { id: payment.id } });
      await audit(req, "DELETE", "activity_sale_payment", payment.id, {
        activityId: req.params.id, saleId: sale.id,
        amount: String(payment.amount), paidAt: payment.paidAt.toISOString(),
        observations: payment.observations, reason: "Eliminación individual de abono"
      }, tx);
      await recalculateActivityGains(tx, sale.activity);
    }, { isolationLevel: "Serializable" });
    res.json({ id: req.params.paymentId });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/actividades", requirePermission("actividades", "crear"), requireAdmin, async (req, res, next) => {
  try {
    const vigenciaId = await resolveVigenciaId(req.body.vigenciaId);
    if (!req.body.name?.trim() || !vigenciaId) {
      return res.status(400).json({ error: "Nombre y vigencia son obligatorios" });
    }
    const income = parseActivityAmount(req.body.income, "Ingresos");
    const costs = parseActivityAmount(req.body.costs, "Costos");
    const participantCost = parseActivityAmount(req.body.participantCost ?? 0, "Valor por participante");
    const date = req.body.date ? new Date(req.body.date) : undefined;
    if (date && !Number.isFinite(date.getTime())) return res.status(400).json({ error: "Ingrese una fecha válida" });
    const memberIds = [...new Set(Array.isArray(req.body.participantIds) ? req.body.participantIds : [])];
    const item = await prisma.$transaction(async (tx) => {
      const vigencia = await tx.vigencia.findFirst({ where: { id: vigenciaId, deletedAt: null } });
      if (!vigencia) {
        const error = new Error("Vigencia no encontrada");
        error.status = 404;
        throw error;
      }
      if (vigencia.status !== "ABIERTA") {
        const error = new Error("Solo se pueden registrar actividades en una vigencia abierta");
        error.status = 409;
        throw error;
      }
      const activity = await tx.activity.create({
        data: {
          name: req.body.name.trim(),
          description: req.body.description || null,
          date,
          income,
          costs,
          participantCost,
          vigenciaId
        }
      });
      if (memberIds.length) {
        const members = await tx.member.findMany({
          where: { id: { in: memberIds }, vigenciaId, status: "ACTIVO", deletedAt: null },
          select: { id: true }
        });
        if (members.length !== memberIds.length) {
          const error = new Error("Todos los participantes deben ser socios activos de la vigencia");
          error.status = 400;
          throw error;
        }
        await tx.activityParticipant.createMany({
          data: memberIds.map((memberId) => ({ activityId: activity.id, memberId }))
        });
        await recalculateActivityGains(tx, activity);
      }
      return activity;
    }, { isolationLevel: "Serializable" });
    await audit(req, "CREATE", "activity", item.id, { income, costs, participantCost });
    res.status(201).json(item);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/actividades/:id", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const data = {};
    for (const field of ["income", "costs", "participantCost"]) {
      if (Object.hasOwn(req.body, field)) {
        data[field] = parseActivityAmount(
          req.body[field],
          field === "participantCost" ? "Valor por participante" : field === "income" ? "Ingresos" : "Costos"
        );
      }
    }
    if (Object.hasOwn(req.body, "name")) {
      if (typeof req.body.name !== "string" || !req.body.name.trim()) return res.status(400).json({ error: "El nombre es obligatorio" });
      data.name = req.body.name.trim();
    }
    if (Object.hasOwn(req.body, "description")) data.description = req.body.description || null;
    if (Object.hasOwn(req.body, "date")) {
      const date = new Date(req.body.date);
      if (!Number.isFinite(date.getTime())) return res.status(400).json({ error: "Ingrese una fecha válida" });
      data.date = date;
    }
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.activity.findFirst({
        where: { id: req.params.id, deletedAt: null },
        include: { vigencia: { select: { status: true } } }
      });
      if (!existing) {
        const error = new Error("Actividad no encontrada");
        error.status = 404;
        throw error;
      }
      await assertActivityOpen(tx, existing);
      const participantCost = data.participantCost ?? Number(existing.participantCost);
      if (participantCost < Number(existing.participantCost)) {
        const payments = await tx.activityParticipantPayment.findMany({
          where: { activityId: existing.id },
          select: { memberId: true, amount: true }
        });
        const paidByMember = new Map();
        for (const payment of payments) {
          paidByMember.set(payment.memberId, (paidByMember.get(payment.memberId) || 0) + Number(payment.amount));
        }
        if ([...paidByMember.values()].some((paid) => paid > participantCost)) {
          const error = new Error("El valor por participante no puede ser menor que un abono ya registrado");
          error.status = 409;
          throw error;
        }
      }
      const activity = await tx.activity.update({ where: { id: existing.id }, data });
      await recalculateActivityGains(tx, activity);
      return activity;
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "activity", result.id, data);
    res.json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.put("/api/actividades/:id/participantes", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    if (!Array.isArray(req.body.memberIds)) return res.status(400).json({ error: "Envíe la lista de socios participantes" });
    const memberIds = [...new Set(req.body.memberIds)];
    const result = await prisma.$transaction(async (tx) => {
      const activity = await tx.activity.findFirst({
        where: { id: req.params.id, deletedAt: null },
        include: { vigencia: { select: { status: true } } }
      });
      if (!activity) {
        const error = new Error("Actividad no encontrada");
        error.status = 404;
        throw error;
      }
      await assertActivityOpen(tx, activity);
      const members = memberIds.length
        ? await tx.member.findMany({
          where: { id: { in: memberIds }, vigenciaId: activity.vigenciaId, status: "ACTIVO", deletedAt: null },
          select: { id: true }
        })
        : [];
      if (members.length !== memberIds.length) {
        const error = new Error("Todos los participantes deben ser socios activos de la vigencia");
        error.status = 400;
        throw error;
      }

      const existing = await tx.activityParticipant.findMany({
        where: { activityId: activity.id },
        select: { memberId: true }
      });
      const removedIds = existing.map(({ memberId }) => memberId).filter((memberId) => !memberIds.includes(memberId));
      if (removedIds.length) {
        const hasPayments = await tx.activityParticipantPayment.findFirst({
          where: { activityId: activity.id, memberId: { in: removedIds } },
          select: { id: true }
        });
        if (hasPayments) {
          const error = new Error("No se puede retirar a un participante con abonos registrados");
          error.status = 409;
          throw error;
        }
        await tx.activityParticipant.deleteMany({ where: { activityId: activity.id, memberId: { in: removedIds } } });
      }
      await tx.activityParticipant.createMany({
        data: memberIds.map((memberId) => ({ activityId: activity.id, memberId })),
        skipDuplicates: true
      });
      await recalculateActivityGains(tx, activity);
      return tx.activityParticipant.findMany({
        where: { activityId: activity.id },
        include: { member: true, payments: { orderBy: { paidAt: "asc" } } },
        orderBy: { member: { lastName: "asc" } }
      });
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "activity_participants", req.params.id, { memberIds });
    res.json({ items: result });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/actividades/:id/participantes/:memberId/abonos", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const amount = parseActivityAmount(req.body.amount, "El abono");
    if (amount <= 0) return res.status(400).json({ error: "El abono debe ser mayor que cero" });
    const paidAt = req.body.paidAt ? new Date(req.body.paidAt) : new Date();
    if (!Number.isFinite(paidAt.getTime()) || paidAt > new Date()) {
      return res.status(400).json({ error: "La fecha del abono no es válida" });
    }
    const result = await prisma.$transaction(async (tx) => {
      const activity = await tx.activity.findFirst({
        where: { id: req.params.id, deletedAt: null },
        include: {
          vigencia: { select: { status: true } },
          participants: {
            where: { memberId: req.params.memberId },
            include: { payments: { select: { amount: true } } }
          }
        }
      });
      if (!activity) {
        const error = new Error("Actividad no encontrada");
        error.status = 404;
        throw error;
      }
      await assertActivityOpen(tx, activity);
      const participant = activity.participants[0];
      if (!participant) {
        const error = new Error("El socio no está registrado como participante de esta actividad");
        error.status = 404;
        throw error;
      }
      const balance = calculateParticipantBalance(
        activity.participantCost,
        participant.payments.map((payment) => payment.amount)
      );
      if (amount > balance.balance) {
        const error = new Error(`El abono supera el saldo pendiente de ${balance.balance}`);
        error.status = 400;
        throw error;
      }
      const payment = await tx.activityParticipantPayment.create({
        data: {
          id: crypto.randomUUID(),
          activityId: activity.id,
          memberId: participant.memberId,
          amount,
          paidAt,
          observations: req.body.observations || null,
          recordedById: req.user.sub
        }
      });
      return { payment, balance: calculateParticipantBalance(activity.participantCost, [...participant.payments.map(({ amount: paid }) => paid), amount]) };
    }, { isolationLevel: "Serializable" });
    await audit(req, "ACTIVITY_PARTICIPANT_PAYMENT", "activity_participant_payment", result.payment.id, {
      activityId: req.params.id,
      memberId: req.params.memberId,
      amount,
      paidAt
    });
    res.status(201).json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/actividades/:id/participantes/:memberId/abonos/:paymentId", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const amount = parseActivityAmount(req.body.amount, "El abono");
    if (amount <= 0) return res.status(400).json({ error: "El abono debe ser mayor que cero" });
    const paidAt = req.body.paidAt ? parseActivityPaymentDate(req.body.paidAt, "La fecha del abono") : null;
    if (paidAt && paidAt > new Date()) {
      return res.status(400).json({ error: "La fecha del abono no es válida" });
    }
    const result = await prisma.$transaction(async (tx) => {
      const activity = await tx.activity.findFirst({
        where: { id: req.params.id, deletedAt: null },
        include: {
          vigencia: { select: { status: true } },
          participants: {
            where: { memberId: req.params.memberId },
            include: { payments: true }
          }
        }
      });
      if (!activity) { const error = new Error("Actividad no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, activity);
      const participant = activity.participants[0];
      if (!participant) { const error = new Error("El socio no está registrado como participante de esta actividad"); error.status = 404; throw error; }
      const payment = participant.payments.find((entry) => entry.id === req.params.paymentId);
      if (!payment) { const error = new Error("Abono no encontrado"); error.status = 404; throw error; }
      const balance = participantBalanceWithoutPayment(activity.participantCost, participant.payments, payment.id);
      if (amount > balance.balance) {
        const error = new Error(`El abono supera el saldo disponible de ${balance.balance}`); error.status = 400; throw error;
      }
      const updated = await tx.activityParticipantPayment.update({
        where: { id: payment.id },
        data: {
          amount,
          ...(paidAt ? { paidAt } : {}),
          ...(req.body.observations !== undefined ? { observations: req.body.observations || null } : {})
        }
      });
      return { payment: updated, previous: payment };
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "activity_participant_payment", result.payment.id, {
      activityId: req.params.id, memberId: req.params.memberId,
      amount: String(result.payment.amount), paidAt: result.payment.paidAt.toISOString(),
      observations: result.payment.observations,
      previous: {
        amount: String(result.previous.amount), paidAt: result.previous.paidAt.toISOString(),
        observations: result.previous.observations
      }
    });
    res.json(result.payment);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.delete("/api/actividades/:id/participantes/:memberId/abonos/:paymentId", requirePermission("actividades", "editar"), requireAdmin, async (req, res, next) => {
  try {
    await prisma.$transaction(async (tx) => {
      const activity = await tx.activity.findFirst({
        where: { id: req.params.id, deletedAt: null },
        include: {
          vigencia: { select: { status: true } },
          participants: {
            where: { memberId: req.params.memberId },
            include: { payments: { where: { id: req.params.paymentId } } }
          }
        }
      });
      if (!activity) { const error = new Error("Actividad no encontrada"); error.status = 404; throw error; }
      await assertActivityOpen(tx, activity);
      const payment = activity.participants[0]?.payments[0];
      if (!payment) { const error = new Error("Abono no encontrado"); error.status = 404; throw error; }
      await tx.activityParticipantPayment.delete({ where: { id: payment.id } });
      await audit(req, "DELETE", "activity_participant_payment", payment.id, {
        activityId: req.params.id, memberId: req.params.memberId,
        amount: String(payment.amount), paidAt: payment.paidAt.toISOString(),
        observations: payment.observations, reason: "Eliminación individual de abono"
      }, tx);
    }, { isolationLevel: "Serializable" });
    res.json({ id: req.params.paymentId });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/rifas-mensuales/configuracion", requirePermission("rifas", "crear"), requireAdmin, async (req, res, next) => {
  try {
    let monthlyAmount;
    try {
      monthlyAmount = normalizeRaffleAmount(req.body.monthlyAmount);
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).json({ error: error.message });
      throw error;
    }
    if (Number(monthlyAmount) <= 0) {
      return res.status(400).json({ error: "El valor mensual por socio debe ser mayor que cero" });
    }

    const vigencia = await prisma.vigencia.findFirst({
      where: { id: req.body.vigenciaId, deletedAt: null },
      select: { id: true, year: true, status: true }
    });
    if (!vigencia) return res.status(400).json({ error: "Seleccione una vigencia válida" });
    if (vigencia.status !== "ABIERTA") return res.status(409).json({ error: "Solo se pueden configurar rifas para una vigencia abierta" });

    const drawDates = req.body.drawDates;
    if (!Array.isArray(drawDates) || drawDates.length !== 12) {
      return res.status(400).json({ error: "Debe enviar una posición por cada mes; las fechas son opcionales para meses sin sorteo" });
    }
    const schedules = drawDates.flatMap((drawAt, index) => {
      if (drawAt === null || drawAt === "") return [];
      return [{ month: index + 1, drawAt: new Date(drawAt) }];
    });
    if (!schedules.length) {
      return res.status(400).json({ error: "Debe programar al menos un sorteo en la vigencia" });
    }
    if (schedules.some(({ drawAt }) => !isRaffleDateInVigencia(drawAt, vigencia.year))) {
      return res.status(400).json({ error: "Cada sorteo debe tener una fecha válida dentro del año de la vigencia" });
    }

    const { program, memberCount } = await prisma.$transaction(async (tx) => {
      const members = await tx.member.findMany({
        where: {
          vigenciaId: vigencia.id,
          status: "ACTIVO",
          deletedAt: null,
          OR: [
            { role: "SOCIO" },
            { role: "ADMINISTRADOR", savings: { some: { vigenciaId: vigencia.id, deletedAt: null } } }
          ]
        },
        select: { id: true },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }]
      });
      if (!members.length) {
        const error = new Error("La vigencia no tiene participantes activos con derecho a rifas");
        error.status = 400;
        throw error;
      }
      const createdProgram = await tx.raffleProgram.create({
        data: {
          vigenciaId: vigencia.id,
          monthlyAmount,
          months: {
            create: schedules.map(({ month, drawAt }) => ({
              month,
              drawAt,
              monthlyAmount,
              entries: {
                create: members.map(({ id: memberId }) => ({ memberId, amount: monthlyAmount }))
              }
            }))
          }
        },
        include: { months: { orderBy: { month: "asc" } } }
      });
      return { program: createdProgram, memberCount: members.length };
    }, { isolationLevel: "Serializable" });

    await audit(req, "CREATE", "raffle_program", program.id, {
      vigenciaId: vigencia.id,
      monthlyAmount,
      scheduledDraws: program.months.length,
      memberCount
    });
    res.status(201).json(program);
  } catch (error) {
    if (error.code === "P2002") return res.status(409).json({ error: "Ya existe una configuración de rifas para esta vigencia" });
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.code === "P2021" || error.code === "P2022") {
      console.error("La base de datos no tiene el esquema de rifas mensuales por socio:", error);
      const migration = error.code === "P2021"
        ? "database/migracion_rifa_por_socio_y_calendario.sql"
        : "database/migracion_control_cuotas_rifa.sql";
      return res.status(503).json({
        error: `La base de datos aún no tiene el esquema requerido para rifas mensuales. Ejecute ${migration} en pgAdmin 4 y reinicie el backend.`
      });
    }
    next(error);
  }
});

app.patch("/api/rifas-mensuales/configuracion", requirePermission("rifas", "editar"), requireAdmin, async (req, res, next) => {
  try {
    let monthlyAmount;
    try { monthlyAmount = normalizeRaffleAmount(req.body.monthlyAmount); }
    catch (error) { if (error instanceof RangeError) return res.status(400).json({ error: error.message }); throw error; }
    if (Number(monthlyAmount) <= 0) return res.status(400).json({ error: "El valor mensual por socio debe ser mayor que cero" });
    if (!Array.isArray(req.body.drawDates) || req.body.drawDates.length !== 12) {
      return res.status(400).json({ error: "Debe enviar una posición por cada mes" });
    }
    const result = await prisma.$transaction(async (tx) => {
      const program = await tx.raffleProgram.findUnique({
        where: { vigenciaId: req.body.vigenciaId },
        include: { vigencia: true, months: true }
      });
      if (!program || program.vigencia.deletedAt) { const error = new Error("Configuración no encontrada"); error.status = 404; throw error; }
      if (program.vigencia.status !== "ABIERTA") { const error = new Error("La vigencia no está abierta"); error.status = 409; throw error; }
      const now = new Date();
      const members = await tx.member.findMany({
        where: { vigenciaId: program.vigenciaId, status: "ACTIVO", deletedAt: null, OR: [
          { role: "SOCIO" },
          { role: "ADMINISTRADOR", savings: { some: { vigenciaId: program.vigenciaId, deletedAt: null } } }
        ] },
        select: { id: true }
      });
      let added = 0;
      let changed = 0;
      const changes = planRaffleSchedule(req.body.drawDates, program.months, program.vigencia.year, now);
      for (const { month, drawAt, existingId } of changes) {
        if (existingId) {
          await tx.raffleMonth.update({ where: { id: existingId }, data: { drawAt } });
          changed += 1;
        } else {
          if (!members.length) { const error = new Error("La vigencia no tiene participantes activos con derecho a rifas"); error.status = 400; throw error; }
          await tx.raffleMonth.create({ data: {
            programId: program.id, month, drawAt, monthlyAmount,
            entries: { create: members.map(({ id: memberId }) => ({ memberId, amount: monthlyAmount })) }
          } });
          added += 1;
        }
      }
      await tx.raffleProgram.update({ where: { id: program.id }, data: { monthlyAmount } });
      return {
        id: program.id, added, changed, monthlyAmount,
        previousMonthlyAmount: String(program.monthlyAmount),
        scheduleChanges: changes.map(({ month, drawAt, existingId }) => ({
          month, drawAt: drawAt.toISOString(),
          previousDrawAt: existingId ? program.months.find((item) => item.id === existingId).drawAt.toISOString() : null
        }))
      };
    }, { isolationLevel: "Serializable" });
    await audit(req, "UPDATE", "raffle_program", result.id, { vigenciaId: req.body.vigenciaId, previousMonthlyAmount: result.previousMonthlyAmount, monthlyAmount, scheduleChanges: result.scheduleChanges });
    res.json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.get("/api/rifas-mensuales", requirePermission("rifas", "consultar"), async (req, res, next) => {
  try {
    if (req.user.role === "SOCIO" && !req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
    const where = { program: { vigencia: { deletedAt: null } } };
    if (req.query.vigenciaId) where.program.vigenciaId = req.query.vigenciaId;
    const entryWhere = req.user.role === "SOCIO" ? { memberId: req.memberId } : undefined;
    const distributionWhere = req.user.role === "SOCIO" ? { memberId: req.memberId } : undefined;
    const months = await prisma.raffleMonth.findMany({
      where,
      orderBy: [{ program: { vigencia: { year: "desc" } } }, { month: "asc" }],
      include: {
        program: {
          include: {
            vigencia: { select: {
              id: true, year: true, status: true, activityCommissionPercent: true, loanCommissionPercent: true,
              raffleCommissionPercent: true, allowMultipleRaffleWinners: true
            } }
          }
        },
        winner: { select: { id: true, firstName: true, lastName: true, raffleNumber: true } },
        entries: {
          where: entryWhere,
          include: {
            member: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                raffleNumber: true,
                raffleNumberRegisteredAt: true,
                createdAt: true,
                vigenciaId: true,
                status: true,
                role: true,
                deletedAt: true
              }
            }
          },
          orderBy: [{ member: { lastName: "asc" } }, { member: { firstName: "asc" } }]
        },
        distributions: {
          where: distributionWhere,
          include: {
            member: { select: { id: true, firstName: true, lastName: true, raffleNumber: true } },
            user: { select: { id: true, firstName: true, lastName: true, email: true } }
          }
        }
      }
    });
    const entryMemberIds = [...new Set(months.flatMap((month) => month.entries.map((entry) => entry.memberId)))];
    const savingsByMember = entryMemberIds.length
      ? await prisma.saving.groupBy({
        by: ["memberId", "vigenciaId"],
        where: {
          memberId: { in: entryMemberIds },
          vigenciaId: { in: [...new Set(months.map((month) => month.program.vigenciaId))] },
          deletedAt: null
        }
      })
      : [];
    const membersWithVigenciaSavings = new Set(savingsByMember.map(({ memberId, vigenciaId }) => `${memberId}:${vigenciaId}`));
    const liquidationDecisionEvents = new Map();
    for (const vigenciaId of new Set(months.map((month) => month.program.vigenciaId))) {
      const memberIds = months.filter((month) => month.program.vigenciaId === vigenciaId)
        .flatMap((month) => month.entries.map(({ memberId }) => memberId));
      const decisions = await loadRaffleLiquidationDecisions(
        prisma,
        memberIds.map((memberId) => raffleLiquidationDecisionId(vigenciaId, memberId))
      );
      for (const [decisionId, event] of decisions) liquidationDecisionEvents.set(decisionId, event);
    }
    const items = months.map((month) => {
      if (month.monthlyAmount == null) {
        const error = new Error("El cliente Prisma no incluye el valor mensual por sorteo. Detenga el backend, ejecute prisma:generate y reinícielo.");
        error.status = 503;
        throw error;
      }
      const winningDistributions = month.distributions.filter((item) => item.type === "GANADOR");
      const isOwnWin = month.winnerMemberId === req.memberId || winningDistributions.some((item) => item.memberId === req.memberId);
      const entries = month.entries.map((entry) => {
        const member = entry.member;
        const hasVigenciaSavings = membersWithVigenciaSavings.has(`${entry.memberId}:${month.program.vigenciaId}`);
        const isEligibleRole = member.role === "SOCIO" || (member.role === "ADMINISTRADOR" && hasVigenciaSavings);
        const paymentTiming = rafflePaymentTiming(entry.paidAt, month.drawAt);
        const isPaidOnTime = paymentTiming.eligible && Boolean(entry.paidAt);
        const discount = Number(entry.discountedAmount);
        const liquidationDecision = liquidationDecisionEvents.get(raffleLiquidationDecisionId(month.program.vigenciaId, entry.memberId));
        return {
          ...entry,
          member: { ...member, hasVigenciaSavings },
          status: paymentTiming.late ? "PAGO FUERA DE PLAZO" : isPaidOnTime ? "PAGADO" : discount >= Number(entry.amount) ? "DESCONTADO" : discount > 0 ? "DESCUENTO PARCIAL" : "PENDIENTE",
          daysLate: paymentTiming.daysLate,
          eligible: Boolean(isPaidOnTime && member.status === "ACTIVO" && member.vigenciaId === month.program.vigenciaId && isEligibleRole && !member.deletedAt),
          ...(req.user.role === "ADMINISTRADOR" && paymentTiming.late ? {
            liquidationIncluded: liquidationDecision?.metadata?.include ?? null,
            liquidationDecisionAt: liquidationDecision?.createdAt || null
          } : {})
        };
      });
      return {
        ...month,
        monthlyAmount: month.monthlyAmount,
        programMonthlyAmount: req.user.role === "SOCIO" ? undefined : month.program.monthlyAmount,
        vigenciaId: month.program.vigenciaId,
        vigencia: month.program.vigencia,
        hasWinner: winningDistributions.length > 0 || Boolean(month.winnerMemberId),
        winnerCount: month.winnerCount || winningDistributions.length || (month.winnerMemberId ? 1 : 0),
        winner: req.user.role === "SOCIO" && !isOwnWin ? null : month.winner,
        winners: req.user.role === "SOCIO"
          ? winningDistributions.filter((item) => item.memberId === req.memberId)
          : winningDistributions,
        winnerMemberId: req.user.role === "SOCIO" ? (isOwnWin ? req.memberId : null) : month.winnerMemberId,
        collectedAmount: req.user.role === "SOCIO" ? undefined : month.collectedAmount,
        adminCommission: req.user.role === "SOCIO" ? undefined : month.adminCommission,
        projection: req.user.role === "ADMINISTRADOR" && !month.finalizedAt
          ? projectRaffleDistribution(entries, month.program.vigencia.raffleCommissionPercent)
          : undefined,
        entries
      };
    });
    res.json({ items: await applyFieldPermissions(req.user.role, "rifas", items), total: items.length });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/rifas-mensuales/:id/pagos/:memberId", requirePermission("rifas", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const now = new Date();
    let paidAt;
    try { paidAt = normalizeRafflePaymentDate(req.body.paidAt, now); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const updated = await prisma.$transaction(async (tx) => {
      const entry = await tx.raffleMemberPayment.findUnique({
        where: { raffleMonthId_memberId: { raffleMonthId: req.params.id, memberId: req.params.memberId } },
        include: {
          raffleMonth: { include: { program: { select: { vigenciaId: true, vigencia: { select: { status: true } } } } } },
          member: { select: { id: true, status: true, role: true, deletedAt: true } }
        }
      });
      if (!entry) {
        const error = new Error("No existe una cuota de rifa para ese socio y mes");
        error.status = 404;
        throw error;
      }
      assertRaffleVigenciaOpen(entry.raffleMonth.program.vigencia.status);
      if (entry.raffleMonth.finalizedAt) {
        const error = new Error("El sorteo de este mes ya fue cerrado");
        error.status = 409;
        throw error;
      }
      const hasCurrentSavings = entry.member.role === "ADMINISTRADOR" && await tx.saving.findFirst({
        where: {
          memberId: entry.member.id,
          vigenciaId: entry.raffleMonth.program.vigenciaId,
          deletedAt: null
        },
        select: { id: true }
      });
      if (entry.member.role === "ADMINISTRADOR" && !hasCurrentSavings) {
        const error = new Error("Un miembro con rol ADMINISTRADOR debe tener ahorros en la vigencia para participar");
        error.status = 409;
        throw error;
      }
      if (
        entry.member.status !== "ACTIVO" ||
        !["SOCIO", "ADMINISTRADOR"].includes(entry.member.role) ||
        entry.member.deletedAt
      ) {
        const error = new Error("El socio no está activo para registrar esta cuota");
        error.status = 409;
        throw error;
      }
      if (entry.paidAt) {
        const error = new Error("La cuota de este socio ya está pagada");
        error.status = 409;
        throw error;
      }

      const changed = await tx.raffleMemberPayment.updateMany({
        where: { id: entry.id, paidAt: null },
        data: { paidAt, recordedById: req.user.sub }
      });
      if (changed.count !== 1) {
        const error = new Error("La cuota ya fue actualizada por otro administrador");
        error.status = 409;
        throw error;
      }
      return tx.raffleMemberPayment.findUnique({ where: { id: entry.id } });
    }, { isolationLevel: "Serializable" });
    await audit(req, "RAFFLE_FEE_PAID", "raffle_month_payment", updated.id, {
      raffleMonthId: updated.raffleMonthId,
      memberId: updated.memberId,
      amount: String(updated.amount),
      paidAt: updated.paidAt
    });
    res.json(updated);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/rifas-mensuales/:id/pagos/:memberId/fecha", requirePermission("rifas", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const now = new Date();
    let paidAt;
    try { paidAt = normalizeRafflePaymentDate(req.body.paidAt, now); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const updated = await prisma.$transaction(async (tx) => {
      const entry = await tx.raffleMemberPayment.findUnique({
        where: { raffleMonthId_memberId: { raffleMonthId: req.params.id, memberId: req.params.memberId } },
        include: { raffleMonth: { include: { program: { include: { vigencia: { select: { status: true } } } } } } }
      });
      if (!entry) {
        const error = new Error("No existe una cuota de rifa para ese socio y mes");
        error.status = 404;
        throw error;
      }
      assertRaffleVigenciaOpen(entry.raffleMonth.program.vigencia.status);
      if (entry.raffleMonth.finalizedAt) {
        const error = new Error("No se puede modificar la fecha de pago de un sorteo cerrado");
        error.status = 409;
        throw error;
      }
      if (!entry.paidAt) {
        const error = new Error("No se puede modificar la fecha de una cuota pendiente");
        error.status = 409;
        throw error;
      }
      const previousPaidAt = entry.paidAt;
      const changed = await tx.raffleMemberPayment.updateMany({
        where: { id: entry.id, paidAt: previousPaidAt },
        data: { paidAt, recordedById: req.user.sub }
      });
      if (changed.count !== 1) {
        const error = new Error("El pago ya fue actualizado por otro administrador");
        error.status = 409;
        throw error;
      }
      return {
        previousPaidAt,
        payment: await tx.raffleMemberPayment.findUnique({ where: { id: entry.id } })
      };
    }, { isolationLevel: "Serializable" });
    await audit(req, "RAFFLE_FEE_DATE_UPDATED", "raffle_month_payment", updated.payment.id, {
      raffleMonthId: updated.payment.raffleMonthId,
      memberId: updated.payment.memberId,
      previousPaidAt: updated.previousPaidAt,
      paidAt: updated.payment.paidAt
    });
    res.json(updated.payment);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/rifas-mensuales/:id/pagos/:memberId/anular", requirePermission("rifas", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const now = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const entry = await tx.raffleMemberPayment.findUnique({
        where: { raffleMonthId_memberId: { raffleMonthId: req.params.id, memberId: req.params.memberId } },
        include: { raffleMonth: { include: { program: { include: { vigencia: { select: { status: true } } } } } } }
      });
      if (!entry) {
        const error = new Error("No existe una cuota de rifa para ese socio y mes");
        error.status = 404;
        throw error;
      }
      assertRaffleVigenciaOpen(entry.raffleMonth.program.vigencia.status);
      if (entry.raffleMonth.finalizedAt) {
        const error = new Error("No se puede anular un pago de un sorteo cerrado");
        error.status = 409;
        throw error;
      }
      if (!entry.paidAt) {
        const error = new Error("La cuota ya está pendiente de pago");
        error.status = 409;
        throw error;
      }
      const changed = await tx.raffleMemberPayment.updateMany({
        where: { id: entry.id, paidAt: entry.paidAt },
        data: { paidAt: null, recordedById: null, annulledAt: now, annulledById: req.user.sub }
      });
      if (changed.count !== 1) {
        const error = new Error("El pago ya fue actualizado por otro administrador");
        error.status = 409;
        throw error;
      }
      return tx.raffleMemberPayment.findUnique({ where: { id: entry.id } });
    }, { isolationLevel: "Serializable" });
    await audit(req, "RAFFLE_FEE_ANNULLED", "raffle_month_payment", updated.id, {
      raffleMonthId: updated.raffleMonthId,
      memberId: updated.memberId,
      amount: String(updated.amount),
      annulledAt: updated.annulledAt
    });
    res.json(updated);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.patch("/api/rifas-mensuales/:id/fecha", requirePermission("rifas", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const drawAt = new Date(req.body.drawAt);
    if (!Number.isFinite(drawAt.getTime())) return res.status(400).json({ error: "Ingrese una fecha y hora válida" });
    if (drawAt <= new Date()) return res.status(400).json({ error: "La nueva fecha del sorteo debe ser futura" });

    const month = await prisma.raffleMonth.findUnique({
      where: { id: req.params.id },
      include: { program: { include: { vigencia: { select: { year: true, status: true } } } } }
    });
    if (!month) return res.status(404).json({ error: "No se encontró el sorteo mensual" });
    try { assertRaffleVigenciaOpen(month.program.vigencia.status); }
    catch (error) { return res.status(error.status).json({ error: error.message }); }
    if (month.finalizedAt) return res.status(409).json({ error: "No se puede cambiar la fecha de un sorteo ya cerrado" });
    if (!isRaffleDateInVigencia(drawAt, month.program.vigencia.year)) {
      return res.status(400).json({ error: "La nueva fecha debe estar dentro del año de la vigencia" });
    }

    const changed = await prisma.raffleMonth.updateMany({
      where: { id: month.id, finalizedAt: null },
      data: { drawAt }
    });
    if (changed.count !== 1) return res.status(409).json({ error: "El sorteo ya fue cerrado; actualice la información" });
    const updated = await prisma.raffleMonth.findUnique({ where: { id: month.id } });
    await audit(req, "UPDATE", "raffle_month_schedule", updated.id, {
      previousDrawAt: month.drawAt,
      drawAt: updated.drawAt
    });
    res.json(updated);
  } catch (error) {
    if (error.code === "P2021" || error.code === "P2022") {
      console.error("La base de datos no tiene el esquema de rifas mensuales por socio:", error);
      const migration = error.code === "P2021"
        ? "database/migracion_rifa_por_socio_y_calendario.sql"
        : "database/migracion_control_cuotas_rifa.sql";
      return res.status(503).json({
        error: `La base de datos aún no tiene el esquema requerido para rifas mensuales. Ejecute ${migration} en pgAdmin 4 y reinicie el backend.`
      });
    }
    next(error);
  }
});

function raffleLiquidationDecisionId(vigenciaId, memberId) {
  return `${vigenciaId}:${memberId}`;
}

async function loadRaffleLiquidationDecisions(tx, entityIds) {
  const ids = [...new Set(entityIds)];
  if (!ids.length) return new Map();
  const events = await tx.auditLog.findMany({
    where: { entity: "raffle_liquidation", action: "RAFFLE_LIQUIDATION_DECISION", entityId: { in: ids } },
    orderBy: { createdAt: "desc" },
    select: { entityId: true, metadata: true, createdAt: true }
  });
  const decisions = new Map();
  for (const event of events) {
    if (!decisions.has(event.entityId)) decisions.set(event.entityId, event);
  }
  return decisions;
}

async function loadMonthlyRaffleDraw(tx, raffleMonthId, now) {
  const month = await tx.raffleMonth.findUnique({
    where: { id: raffleMonthId },
    include: {
      program: {
        select: {
          vigenciaId: true,
          vigencia: {
            select: { status: true, raffleCommissionPercent: true, allowMultipleRaffleWinners: true }
          }
        }
      }
    }
  });
  if (!month) {
    const error = new Error("No se encontró el sorteo mensual");
    error.status = 404;
    throw error;
  }
  assertRaffleVigenciaOpen(month.program.vigencia.status);
  if (month.finalizedAt) {
    const error = new Error("Este sorteo ya fue cerrado. Reábralo antes de corregirlo.");
    error.status = 409;
    throw error;
  }
  if (now < month.drawAt) {
    const error = new Error("El sorteo solo se puede cerrar en la fecha y hora programadas o después");
    error.status = 409;
    throw error;
  }
  const [eligibleEntries, lateEntries] = await Promise.all([
    tx.raffleMemberPayment.findMany({
      where: {
        raffleMonthId: month.id,
        paidAt: { not: null, lte: month.drawAt },
        member: {
          vigenciaId: month.program.vigenciaId,
          status: "ACTIVO",
          deletedAt: null,
          OR: [
            { role: "SOCIO" },
            { role: "ADMINISTRADOR", savings: { some: { vigenciaId: month.program.vigenciaId, deletedAt: null } } }
          ]
        }
      },
      include: {
        member: {
          select: { id: true, firstName: true, lastName: true, raffleNumber: true, raffleNumberRegisteredAt: true, createdAt: true }
        }
      },
      orderBy: [{ member: { lastName: "asc" } }, { member: { firstName: "asc" } }]
    }),
    tx.raffleMemberPayment.findMany({
      where: { raffleMonthId: month.id, paidAt: { gt: month.drawAt }, annulledAt: null },
      include: { member: { select: { id: true, firstName: true, lastName: true } } },
      orderBy: [{ member: { lastName: "asc" } }, { member: { firstName: "asc" } }]
    })
  ]);
  const decisionEvents = await loadRaffleLiquidationDecisions(tx, lateEntries.map(({ memberId }) => raffleLiquidationDecisionId(month.program.vigenciaId, memberId)));
  const liquidationDecisions = new Map(lateEntries.map(({ memberId }) => [
    memberId,
    decisionEvents.get(raffleLiquidationDecisionId(month.program.vigenciaId, memberId)) || null
  ]));
  return { month, eligibleEntries, lateEntries, liquidationDecisions };
}

function prepareMonthlyRafflePreview({ eligibleEntries, winningNumber, comparisonMethod, allowMultipleWinners, tieBreakMode, manualWinnerMemberId, selectedWinnerMemberId }) {
  const matches = findRaffleMatches(eligibleEntries, winningNumber, comparisonMethod);
  const selection = resolveRaffleSelection(matches, allowMultipleWinners, {
    tieBreakMode,
    manualWinnerMemberId,
    selectedWinnerMemberId,
    randomIndex: (length) => crypto.randomInt(length)
  });
  return {
    winningNumber,
    comparisonMethod,
    comparisonLabel: raffleComparisonMethods[comparisonMethod].label,
    comparedDigits: raffleComparisonMethods[comparisonMethod].count,
    matches: matches.map(({ memberId, member, matchingPositions }) => ({
      memberId,
      member,
      matchingPositions
    })),
    winners: selection.winners.map(({ memberId, member, matchingPositions }) => ({
      memberId,
      member,
      matchingPositions
    })),
    tieCandidates: selection.tieCandidates.map(({ memberId, member, matchingPositions }) => ({
      memberId,
      member,
      matchingPositions
    })),
    selectionRule: selection.rule,
    allowMultipleWinners
  };
}

function monthlyRaffleContextFingerprint(context, preview, administrators) {
  const eligibleEntries = context.eligibleEntries
    .map(({ id, memberId, amount, paidAt, member }) => ({
      id,
      memberId,
      amount: String(amount),
      paidAt: paidAt?.toISOString() || null,
      raffleNumber: member.raffleNumber,
      raffleNumberRegisteredAt: member.raffleNumberRegisteredAt?.toISOString() || null,
      memberCreatedAt: member.createdAt.toISOString()
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
  const lateEntries = context.lateEntries
    .map(({ id, memberId, amount, paidAt }) => ({
      id,
      memberId,
      amount: String(amount),
      paidAt: paidAt?.toISOString() || null,
      liquidationIncluded: context.liquidationDecisions.get(memberId)?.metadata?.include ?? null
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
  const matches = preview.matches.map(({ memberId, member, matchingPositions }) => ({
    memberId,
    raffleNumber: member.raffleNumber,
    matchingPositions
  }));
  return crypto.createHash("sha256").update(JSON.stringify({
    eligibleEntries,
    lateEntries,
    matches,
    allowMultipleWinners: context.month.program.vigencia.allowMultipleRaffleWinners,
    raffleCommissionPercent: String(context.month.program.vigencia.raffleCommissionPercent),
    administratorIds: administrators.map(({ id }) => id)
  })).digest("hex");
}

function signMonthlyRafflePreview(monthId, preview, tieBreakMode, manualWinnerMemberId, context, administrators, now) {
  const selectedWinnerMemberId = preview.winners[0]?.memberId || null;
  const payload = Buffer.from(JSON.stringify({
    monthId,
    winningNumber: preview.winningNumber,
    comparisonMethod: preview.comparisonMethod,
    tieBreakMode: tieBreakMode || null,
    manualWinnerMemberId: manualWinnerMemberId || null,
    selectedWinnerMemberId,
    winnerIds: preview.winners.map(({ memberId }) => memberId),
    matchCount: preview.matches.length,
    contextFingerprint: monthlyRaffleContextFingerprint(context, preview, administrators),
    issuedAt: now.getTime()
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", jwtSecret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifyMonthlyRafflePreview(token, monthId, winningNumber, comparisonMethod, now) {
  const [payload, signature, extra] = String(token || "").split(".");
  if (!payload || !signature || extra) {
    const error = new Error("Previsualice el resultado antes de confirmar el sorteo");
    error.status = 400;
    throw error;
  }
  const expected = crypto.createHmac("sha256", jwtSecret).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, "base64url"); }
  catch { actual = Buffer.alloc(0); }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    const error = new Error("La previsualización no es válida; vuelva a consultar las coincidencias");
    error.status = 400;
    throw error;
  }
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); }
  catch {
    const error = new Error("La previsualización no es válida; vuelva a consultar las coincidencias");
    error.status = 400;
    throw error;
  }
  if (claims.monthId !== monthId || claims.winningNumber !== winningNumber || claims.comparisonMethod !== comparisonMethod ||
      !Number.isFinite(claims.issuedAt) || now.getTime() - claims.issuedAt > 10 * 60 * 1000 || claims.issuedAt > now.getTime()) {
    const error = new Error("La previsualización expiró o los datos cambiaron; vuelva a consultar las coincidencias");
    error.status = 409;
    throw error;
  }
  return claims;
}

app.post("/api/rifas-mensuales/:id/prevalidar", requirePermission("rifas", "aprobar"), requireAdmin, async (req, res, next) => {
  try {
    const now = new Date();
    const winningNumber = String(req.body.winningNumber || "").trim();
    const comparisonMethod = String(req.body.comparisonMethod || "");
    const result = await prisma.$transaction(async (tx) => {
      const context = await loadMonthlyRaffleDraw(tx, req.params.id, now);
      const preview = prepareMonthlyRafflePreview({
        ...context,
        winningNumber,
        comparisonMethod,
        allowMultipleWinners: context.month.program.vigencia.allowMultipleRaffleWinners,
        tieBreakMode: req.body.tieBreakMode,
        manualWinnerMemberId: req.body.manualWinnerMemberId
      });
      const collectedAmount = sumRaffleAmounts(context.eligibleEntries.map(({ amount }) => String(amount)));
      const administrators = Number(collectedAmount) > 0
        ? await tx.user.findMany({
          where: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null },
          select: { id: true },
          orderBy: { id: "asc" }
        })
        : [];
      return {
        ...preview,
        latePayments: context.lateEntries.map((entry) => ({
          id: entry.id,
          memberId: entry.memberId,
          member: entry.member,
          amount: String(entry.amount),
          deadline: context.month.drawAt,
          paidAt: entry.paidAt,
          daysLate: rafflePaymentTiming(entry.paidAt, context.month.drawAt).daysLate,
          liquidationIncluded: context.liquidationDecisions.get(entry.memberId)?.metadata?.include ?? null
        })),
        collectedAmount,
        previewToken: signMonthlyRafflePreview(req.params.id, preview, req.body.tieBreakMode, req.body.manualWinnerMemberId, context, administrators, now)
      };
    }, { isolationLevel: "Serializable" });
    res.set("Cache-Control", "private, no-store").json(result);
  } catch (error) {
    if (error.status || error instanceof RangeError) return res.status(error.status || 400).json({ error: error.message });
    next(error);
  }
});

app.post("/api/rifas-mensuales/:id/reabrir", requirePermission("rifas", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const reason = String(req.body.reason || "").trim();
    const comments = String(req.body.comments || "").trim();
    if (reason.length < 5) return res.status(400).json({ error: "Indique el motivo de la corrección (mínimo 5 caracteres)" });
    if (reason.length > 500 || comments.length > 2000) return res.status(400).json({ error: "El motivo o los comentarios exceden el máximo permitido" });
    const reopened = await prisma.$transaction(async (tx) => {
      const month = await tx.raffleMonth.findUnique({
        where: { id: req.params.id },
        include: {
          program: { select: { vigenciaId: true, vigencia: { select: { status: true } } } },
          winner: { select: { id: true, firstName: true, lastName: true } },
          distributions: { include: { member: { select: { id: true, firstName: true, lastName: true } }, user: { select: { id: true, firstName: true, lastName: true } } } }
        }
      });
      if (!month) {
        const error = new Error("No se encontró el sorteo mensual");
        error.status = 404;
        throw error;
      }
      assertRaffleCanReopen(month.program.vigencia.status, month.finalizedAt);
      const previousState = {
        status: "CERRADO",
        winningNumber: month.winningNumber,
        comparisonMethod: month.comparisonMethod,
        selectionRule: month.selectionRule,
        commissionPercent: String(month.commissionPercent),
        winnerMemberId: month.winnerMemberId,
        winnerName: month.winner ? `${month.winner.firstName} ${month.winner.lastName}`.trim() : null,
        winnerCount: month.winnerCount || month.distributions.filter((item) => item.type === "GANADOR").length,
        matchCount: month.matchCount || null,
        distributions: month.distributions.map((item) => ({
          type: item.type, memberId: item.memberId, userId: item.userId, amount: String(item.amount)
        }))
      };
      await tx.raffleProgramDistribution.deleteMany({ where: { raffleMonthId: month.id } });
      const result = await tx.raffleMonth.update({
        where: { id: month.id },
        data: {
          winningNumber: null,
          comparisonMethod: null,
          selectionRule: null,
          matchCount: 0,
          winnerCount: 0,
          winnerMemberId: null,
          prize: 0,
          adminCommission: 0,
          collectedAmount: 0,
          finalizedAt: null,
          correctionReason: reason,
          correctionComments: comments || null
        }
      });
      await audit(req, "RAFFLE_DRAW_REOPENED", "raffle_month", result.id, {
        ...previousState,
        newState: "ABIERTO",
        originalWinningNumber: month.winningNumber,
        originalWinnerMemberId: month.winnerMemberId,
        correctedWinningNumber: null,
        newWinnerMemberId: null,
        comparisonMethod: month.comparisonMethod,
        comparedDigits: raffleComparisonMethods[month.comparisonMethod]?.count || null,
        matchCount: month.matchCount,
        selectionRule: month.selectionRule,
        reason,
        comments
      }, tx);
      return result;
    }, { isolationLevel: "Serializable" });
    res.json(reopened);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post("/api/rifas-mensuales/:id/sortear", requirePermission("rifas", "aprobar"), requireAdmin, async (req, res, next) => {
  try {
    const now = new Date();
    const winningNumber = String(req.body.winningNumber || "").trim();
    const comparisonMethod = String(req.body.comparisonMethod || "");
    const result = await prisma.$transaction(async (tx) => {
      const context = await loadMonthlyRaffleDraw(tx, req.params.id, now);
      const previewClaims = verifyMonthlyRafflePreview(req.body.previewToken, req.params.id, winningNumber, comparisonMethod, now);
      const preview = prepareMonthlyRafflePreview({
        ...context,
        winningNumber,
        comparisonMethod,
        allowMultipleWinners: context.month.program.vigencia.allowMultipleRaffleWinners,
        tieBreakMode: previewClaims.tieBreakMode,
        manualWinnerMemberId: previewClaims.manualWinnerMemberId,
        selectedWinnerMemberId: previewClaims.selectedWinnerMemberId
      });
      const currentWinnerIds = preview.winners.map(({ memberId }) => memberId);
      if (preview.matches.length !== previewClaims.matchCount ||
          JSON.stringify(currentWinnerIds) !== JSON.stringify(previewClaims.winnerIds)) {
        const error = new Error("La elegibilidad o los resultados cambiaron después de la previsualización; vuelva a consultar las coincidencias");
        error.status = 409;
        throw error;
      }
      if (preview.selectionRule === "TIE_REQUIRES_DECISION") {
        const error = new Error("Seleccione manualmente un ganador empatado o elija el desempate aleatorio");
        error.status = 400;
        throw error;
      }
      const winners = preview.winners.map(({ member }) => member);
      const collectedAmount = sumRaffleAmounts(context.eligibleEntries.map(({ amount }) => String(amount)));
      const administrators = Number(collectedAmount) > 0
        ? await tx.user.findMany({
          where: { role: "ADMINISTRADOR", status: "ACTIVO", deletedAt: null },
          select: { id: true },
          orderBy: { id: "asc" }
        })
        : [];
      if (Number(collectedAmount) > 0 && Number(context.month.program.vigencia.raffleCommissionPercent) > 0 && administrators.length === 0) {
        const error = new Error("No hay administradores activos para recibir la comisión");
        error.status = 409;
        throw error;
      }
      if (monthlyRaffleContextFingerprint(context, preview, administrators) !== previewClaims.contextFingerprint) {
        const error = new Error("Los pagos, participantes o la configuración cambiaron después de la previsualización; vuelva a consultar el resultado");
        error.status = 409;
        throw error;
      }
      const requestedDecisions = req.body.liquidationDecisions && typeof req.body.liquidationDecisions === "object" && !Array.isArray(req.body.liquidationDecisions)
        ? req.body.liquidationDecisions
        : {};
      const pendingLiquidationDecisions = resolveLatePaymentLiquidationDecisions(
        context.lateEntries,
        context.liquidationDecisions,
        requestedDecisions
      );
      const effectiveLiquidationDecisions = new Map(context.liquidationDecisions);
      for (const { entry, include } of pendingLiquidationDecisions) {
        effectiveLiquidationDecisions.set(entry.memberId, { metadata: { include } });
      }
      const noWinnerRecipients = raffleNoWinnerRecipients(
        context.eligibleEntries,
        context.lateEntries,
        effectiveLiquidationDecisions
      );
      const payout = calculateRaffleDistribution({
        collectedAmount,
        winners,
        members: noWinnerRecipients,
        administrators,
        commissionPercent: context.month.program.vigencia.raffleCommissionPercent
      });
      if (payout.distributions.length) {
        await tx.raffleProgramDistribution.createMany({
          data: payout.distributions.map((distribution) => ({ ...distribution, raffleMonthId: context.month.id }))
        });
      }
      const raffleMonth = await tx.raffleMonth.update({
        where: { id: context.month.id },
        data: {
          collectedAmount,
          commissionPercent: context.month.program.vigencia.raffleCommissionPercent,
          winningNumber,
          comparisonMethod,
          selectionRule: preview.selectionRule,
          matchCount: preview.matches.length,
          winnerCount: winners.length,
          winnerMemberId: winners[0]?.id || null,
          prize: payout.prize,
          adminCommission: payout.adminCommission,
          finalizedAt: now
        },
        include: {
          winner: { select: { id: true, firstName: true, lastName: true, raffleNumber: true } },
          distributions: { include: { member: { select: { id: true, firstName: true, lastName: true, raffleNumber: true } } } }
        }
      });
      const previousReopen = await tx.auditLog.findFirst({
        where: { entity: "raffle_month", entityId: context.month.id, action: "RAFFLE_DRAW_REOPENED" },
        orderBy: { createdAt: "desc" },
        select: { metadata: true }
      });
      for (const { entry, include } of pendingLiquidationDecisions) {
        await audit(req, "RAFFLE_LIQUIDATION_DECISION", "raffle_liquidation",
          raffleLiquidationDecisionId(context.month.program.vigenciaId, entry.memberId), {
            vigenciaId: context.month.program.vigenciaId,
            memberId: entry.memberId,
            memberName: `${entry.member.firstName} ${entry.member.lastName}`.trim(),
            include,
            raffleMonthId: context.month.id,
            amount: String(entry.amount),
            deadline: context.month.drawAt.toISOString(),
            paidAt: entry.paidAt.toISOString(),
            daysLate: rafflePaymentTiming(entry.paidAt, context.month.drawAt).daysLate
          }, tx);
      }
      const latePaymentSnapshot = context.lateEntries.map((entry) => ({
        memberId: entry.memberId,
        memberName: `${entry.member.firstName} ${entry.member.lastName}`.trim(),
        amount: String(entry.amount),
        deadline: context.month.drawAt.toISOString(),
        paidAt: entry.paidAt.toISOString(),
        daysLate: rafflePaymentTiming(entry.paidAt, context.month.drawAt).daysLate,
        raffleParticipation: false,
        liquidationIncluded: context.liquidationDecisions.get(entry.memberId)?.metadata?.include ??
          pendingLiquidationDecisions.find(({ entry: pending }) => pending.memberId === entry.memberId)?.include ?? null
      }));
      await audit(req, "RAFFLE_DRAW_CLOSED", "raffle_month", raffleMonth.id, {
        beforeState: "ABIERTO",
        afterState: "CERRADO",
        originalWinningNumber: previousReopen?.metadata?.originalWinningNumber || null,
        originalWinnerMemberId: previousReopen?.metadata?.originalWinnerMemberId || null,
        correctedWinningNumber: winningNumber,
        comparisonMethod,
        comparedDigits: preview.comparedDigits,
        matchCount: preview.matches.length,
        winnerMemberIds: winners.map(({ id }) => id),
        winnerMemberId: winners[0]?.id || null,
        newWinnerMemberIds: winners.map(({ id }) => id),
        selectionRule: preview.selectionRule,
        tieBreakMode: previewClaims.tieBreakMode || null,
        manualWinnerMemberId: previewClaims.manualWinnerMemberId || null,
        reason: context.month.correctionReason,
        comments: context.month.correctionComments,
        collectedAmount: String(raffleMonth.collectedAmount),
        eligibilitySnapshot: context.eligibleEntries.map(({ memberId, paidAt, amount, member }) => ({
          memberId,
          paidAt: paidAt.toISOString(),
          raffleNumber: member.raffleNumber,
          raffleNumberRegisteredAt: member.raffleNumberRegisteredAt?.toISOString() || null,
          contributionAmount: String(amount)
        })),
        latePayments: latePaymentSnapshot,
        noWinnerRecipientMemberIds: noWinnerRecipients.map(({ id }) => id),
        closingObservations: String(req.body.closingObservations || "").trim().slice(0, 2000),
        adminCommission: String(raffleMonth.adminCommission),
        distributions: raffleMonth.distributions.length
      }, tx);
      return { ...raffleMonth, winners: raffleMonth.distributions.filter((item) => item.type === "GANADOR"), preview };
    }, { isolationLevel: "Serializable" });
    res.json(result);
  } catch (error) {
    if (error.status || error instanceof RangeError) return res.status(error.status || 400).json({ error: error.message });
    next(error);
  }
});

app.get("/api/rifas", requirePermission("rifas", "consultar"), async (req, res, next) => {
  try {
    const p = paginate(req.query);
    if (req.user.role === "SOCIO" && !req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
    const where = { deletedAt: null };
    if (req.user.role === "SOCIO") {
      where.OR = [
        { winnerId: req.memberId },
        { distributions: { some: { memberId: req.memberId } } }
      ];
    }
    if (req.query.vigenciaId) where.vigenciaId = req.query.vigenciaId;
    if (req.query.search) where.OR = [
      { winningNumber: { contains: req.query.search, mode: "insensitive" } },
      { winner: { OR: [
        { firstName: { contains: req.query.search, mode: "insensitive" } },
        { lastName: { contains: req.query.search, mode: "insensitive" } }
      ] } }
    ];
    if (req.user.role === "SOCIO" && req.query.search) {
      where.AND = [{ OR: where.OR }];
      where.OR = [
        { winnerId: req.memberId },
        { distributions: { some: { memberId: req.memberId } } }
      ];
    }
    if (req.query.date) {
      const day = new Date(`${req.query.date}T00:00:00.000Z`);
      const nextDay = new Date(day);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      where.date = { gte: day, lt: nextDay };
    }
    const distributionWhere = req.user.role === "SOCIO" ? { memberId: req.memberId } : undefined;
    const [items, total] = await Promise.all([
      prisma.raffle.findMany({
        where, skip: p.skip, take: p.take, orderBy: { date: "desc" },
        include: {
          winner: true,
          vigencia: true,
          distributions: {
            where: distributionWhere,
            include: {
              member: { select: { id: true, firstName: true, lastName: true } },
              user: { select: { id: true, firstName: true, lastName: true, email: true } }
            }
          }
        }
      }),
      prisma.raffle.count({ where })
    ]);
    res.json({ items: await applyFieldPermissions(req.user.role, "rifas", items), total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.post("/api/rifas", requirePermission("rifas", "crear"), requireAdmin, (_req, res) => {
  res.status(410).json({ error: "El registro directo fue reemplazado por rifas mensuales con cuotas individuales" });
});

app.get("/api/deudas", requirePermission("deudas", "consultar"), async (req, res, next) => {
  try {
    await accrueLoanInterest();
    const p = paginate(req.query);
    const where = { deletedAt: null, ...(req.query.vigenciaId ? { vigenciaId: req.query.vigenciaId } : {}) };
    if (req.user.role === "SOCIO") {
      if (!req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
      where.memberId = req.memberId;
    }
    if (req.query.memberId && req.user.role !== "SOCIO") where.memberId = req.query.memberId;
    if (req.query.search) where.OR = [
      { borrowerName: { contains: req.query.search, mode: "insensitive" } },
      { member: { OR: [
        { firstName: { contains: req.query.search, mode: "insensitive" } },
        { lastName: { contains: req.query.search, mode: "insensitive" } },
        { document: { contains: req.query.search, mode: "insensitive" } }
      ] } }
    ];
    const [loans, total] = await Promise.all([
      prisma.loan.findMany({ where, skip: p.skip, take: p.take, orderBy: { date: "desc" }, include: { member: true, vigencia: true } }),
      prisma.loan.count({ where })
    ]);
    const payments = loans.length ? await prisma.loanPayment.findMany({
      where: { loanId: { in: loans.map((loan) => loan.id) }, annulledAt: null },
      select: { loanId: true, amount: true, principal: true, date: true, annulledAt: true }
    }) : [];
    const paymentSummary = new Map();
    for (const payment of payments) {
      if (!paymentSummary.has(payment.loanId)) paymentSummary.set(payment.loanId, []);
      paymentSummary.get(payment.loanId).push(payment);
    }
    const items = loans.map((loan) => {
      const summary = summarizeLoanPayments(paymentSummary.get(loan.id) || []);
      return ({
      id: loan.id, loanId: loan.id, concept: `Préstamo ${loan.type.toLowerCase()}`,
      borrowerName: loan.borrowerName, memberId: loan.memberId, member: loan.member,
      vigenciaId: loan.vigenciaId, vigencia: loan.vigencia, principal: loan.principal,
      capitalPendiente: loan.balance, interesesPendientes: loan.pendingInterest,
      amount: roundMoney(Number(loan.balance) + Number(loan.pendingInterest)),
      totalAbonado: summary.total,
      lastPaymentDate: summary.lastPaymentDate,
      paymentHistoryMismatch: Math.abs(roundMoney(Number(loan.principal) - Number(loan.balance) - summary.principal)) >= 0.01,
      status: Number(loan.balance) === 0 && Number(loan.pendingInterest) === 0 ? "CANCELADA" : "PENDIENTE"
    }); });
    let filteredItems = await applyFieldPermissions(req.user.role, "deudas", items);
    if (req.query.status) filteredItems = filteredItems.filter((item) => item.status === req.query.status);
    res.json({ items: filteredItems, total: req.query.status ? filteredItems.length : total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.get("/api/deudas/pendientes", requirePermission("deudas", "consultar"), async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    await accrueLoanInterest();
    if (req.user.role === "SOCIO" && !req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
    const memberFilter = req.user.role === "SOCIO" ? req.memberId : req.query.memberId;
    const vigenciaId = req.query.vigenciaId || undefined;
    const search = req.query.search?.trim();
    const memberWhere = {
      deletedAt: null,
      ...(memberFilter ? { id: memberFilter } : {}),
      ...(search ? { OR: [
        { firstName: { contains: search, mode: "insensitive" } },
        { lastName: { contains: search, mode: "insensitive" } },
        { document: { contains: search, mode: "insensitive" } }
      ] } : {})
    };
    const loanConditions = [{ OR: [{ balance: { gt: 0 } }, { pendingInterest: { gt: 0 } }] }];
    if (memberFilter) loanConditions.push({ memberId: memberFilter });
    if (search) loanConditions.push({ OR: [
      { borrowerName: { contains: search, mode: "insensitive" } },
      { member: { OR: [
        { firstName: { contains: search, mode: "insensitive" } },
        { lastName: { contains: search, mode: "insensitive" } },
        { document: { contains: search, mode: "insensitive" } }
      ] } }
    ] });
    const [participants, loans, raffleFees, sales] = await Promise.all([
      prisma.activityParticipant.findMany({
        where: { activity: { deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}) }, member: memberWhere },
        include: { activity: true, member: true, payments: { select: { amount: true } } }
      }),
      prisma.loan.findMany({
        where: {
          deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}), AND: loanConditions
        },
        include: { member: true }
      }),
      prisma.raffleMemberPayment.findMany({
        where: {
          paidAt: null, annulledAt: null, member: memberWhere,
          raffleMonth: { program: vigenciaId ? { vigenciaId } : {} }
        },
        include: { member: true, raffleMonth: { select: { month: true, drawAt: true } } },
        orderBy: { raffleMonth: { drawAt: "asc" } }
      }),
      prisma.activitySale.findMany({
        where: { activity: { deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}) }, member: memberWhere },
        include: { activity: true, member: true, payments: { select: { amount: true } } }
      })
    ]);

    const byMember = new Map();
    const entryFor = (member) => {
      const key = member?.id || "sin-socio-asociado";
      if (!byMember.has(key)) {
        byMember.set(key, {
          memberId: member?.id || null,
          memberName: member ? `${member.firstName} ${member.lastName}` : "Sin socio asociado",
          activities: [], sales: [], raffles: [], loans: [],
          totals: { activities: 0, sales: 0, raffles: 0, loans: 0, total: 0 }
        });
      }
      return byMember.get(key);
    };
    const add = (entry, key, detail) => {
      entry[key].push(detail);
      entry.totals[key] = roundMoney(entry.totals[key] + detail.pending);
      entry.totals.total = roundMoney(entry.totals.total + detail.pending);
    };

    for (const participant of participants) {
      const { balance, amountDue, amountPaid } = calculateParticipantBalance(
        participant.activity.participantCost, participant.payments.map((payment) => payment.amount)
      );
      if (balance > 0) {
        add(entryFor(participant.member), "activities", {
          activityId: participant.activityId, name: participant.activity.name,
          date: participant.activity.date, amountDue, amountPaid, pending: balance
        });
      }
    }
    for (const { member, detail } of pendingSaleDebts(sales)) {
      add(entryFor(member), "sales", detail);
    }
    for (const fee of raffleFees) {
      const pending = roundMoney(Number(fee.amount) - Number(fee.discountedAmount));
      if (pending > 0) {
        add(entryFor(fee.member), "raffles", {
          raffleMonthId: fee.raffleMonthId, month: fee.raffleMonth.month,
          drawAt: fee.raffleMonth.drawAt, amountDue: Number(fee.amount), pending
        });
      }
    }
    for (const loan of loans) {
      add(entryFor(loan.member), "loans", {
        loanId: loan.id, type: loan.type, borrowerName: loan.borrowerName, date: loan.date,
        capital: Number(loan.balance), interest: Number(loan.pendingInterest),
        pending: roundMoney(Number(loan.balance) + Number(loan.pendingInterest))
      });
    }

    const rawItems = [...byMember.values()].sort((a, b) => a.memberName.localeCompare(b.memberName, "es"));
    const rawTotals = rawItems.reduce((sum, item) => ({
      activities: roundMoney(sum.activities + item.totals.activities),
      sales: roundMoney(sum.sales + item.totals.sales),
      raffles: roundMoney(sum.raffles + item.totals.raffles),
      loans: roundMoney(sum.loans + item.totals.loans),
      total: roundMoney(sum.total + item.totals.total)
    }), { activities: 0, sales: 0, raffles: 0, loans: 0, total: 0 });
    const [items, totals] = await Promise.all([
      applyFieldPermissions(req.user.role, "deudas", rawItems),
      applyObjectFieldPermissions(req.user.role, "deudas", rawTotals)
    ]);
    res.json({ items, totals });
  } catch (error) { next(error); }
});

app.get("/api/usuarios", requirePermission("usuarios", "consultar"), requireAdmin, async (req, res, next) => {
  try {
    const p = paginate(req.query);
    const where = req.query.status ? { status: req.query.status } : {};
    if (req.query.role) where.role = req.query.role;
    if (req.query.search) where.OR = [
      { firstName: { contains: req.query.search, mode: "insensitive" } },
      { lastName: { contains: req.query.search, mode: "insensitive" } },
      { document: { contains: req.query.search, mode: "insensitive" } },
      { email: { contains: req.query.search, mode: "insensitive" } },
      { username: { contains: req.query.search, mode: "insensitive" } }
    ];
    const [items, total] = await Promise.all([
      prisma.user.findMany({ where, skip: p.skip, take: p.take, orderBy: { createdAt: "desc" }, select: { id: true, email: true, username: true, firstName: true, lastName: true, document: true, role: true, status: true, createdAt: true, lastLoginAt: true, lockedUntil: true, member: { select: { id: true, firstName: true, lastName: true } } } }),
      prisma.user.count({ where })
    ]);
    res.json({ items: await applyFieldPermissions(req.user.role, "usuarios", items), total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.post("/api/usuarios", requirePermission("usuarios", "crear"), requireAdmin, async (req, res, next) => {
  try {
    const { email, username, firstName, lastName, document, password, role = "SOCIO", memberId } = req.body;
    if (!email || !username || !firstName || !lastName || !password || !["SOCIO", "ADMINISTRADOR"].includes(role)) {
      return res.status(400).json({ error: "Nombres, apellidos, correo, usuario, contraseña y rol son obligatorios" });
    }
    const passwordError = validatePassword(password);
    if (passwordError) return res.status(400).json({ error: passwordError });
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { email, username, firstName, lastName, document: document || null, passwordHash, role } });
      if (memberId) {
        const linked = await tx.member.updateMany({ where: { id: memberId, userId: null, deletedAt: null }, data: { userId: created.id } });
        if (linked.count !== 1) { const error = new Error("El perfil no existe o ya está vinculado"); error.status = 409; throw error; }
      }
      return created;
    });
    await audit(req, "CREATE", "user", user.id, { role, username });
    res.status(201).json({ id: user.id, email: user.email, username: user.username, role: user.role });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.patch("/api/usuarios/:id", requirePermission("usuarios", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const before = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!before) return res.status(404).json({ error: "Usuario no encontrado" });
    const allowed = ["email", "username", "firstName", "lastName", "document", "role"];
    const data = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowed.includes(key)));
    if (data.role && !["SOCIO", "ADMINISTRADOR"].includes(data.role)) return res.status(400).json({ error: "Rol no válido" });
    if ("document" in data && !data.document) data.document = null;
    const linkedMember = await prisma.member.findUnique({ where: { userId: before.id } });
    const effectiveRole = data.role || before.role;
    const targetMemberId = req.body.memberId || linkedMember?.id;
    if (data.role === "SOCIO" && targetMemberId) {
      const targetMember = await prisma.member.findUnique({ where: { id: targetMemberId }, select: { userId: true } });
      if (!targetMember) return res.status(404).json({ error: "Perfil de socio no encontrado" });
      if (targetMember.userId && targetMember.userId !== before.id) return res.status(409).json({ error: "El perfil ya está vinculado a otro usuario" });
    }
    const user = await prisma.$transaction(async (tx) => {
      const currentUser = await tx.user.findUnique({ where: { id: before.id }, select: { role: true } });
      if (currentUser?.role === "ADMINISTRADOR" && data.role && data.role !== "ADMINISTRADOR"
        && await userIsOnlyActiveRulesContact(before.id, tx)) {
        const error = new Error("Asigne otro contacto activo con rol Administrador antes de cambiar el rol de este usuario");
        error.status = 409;
        throw error;
      }
      const updated = await tx.user.update({ where: { id: req.params.id }, data });
      if (linkedMember && targetMemberId !== linkedMember.id) {
        const unlinked = await tx.member.updateMany({ where: { id: linkedMember.id, userId: updated.id }, data: { userId: null } });
        if (unlinked.count !== 1) { const error = new Error("La vinculación cambió; actualice la información e inténtelo nuevamente"); error.status = 409; throw error; }
      }
      if (targetMemberId) {
        const linked = await tx.member.updateMany({
          where: { id: targetMemberId, deletedAt: null, OR: [{ userId: null }, { userId: updated.id }] },
          data: { userId: updated.id, role: effectiveRole }
        });
        if (linked.count !== 1) { const error = new Error("El perfil no existe o ya está vinculado"); error.status = 409; throw error; }
      }
      return updated;
    }, { isolationLevel: "Serializable" });
    if (before.role !== user.role) await audit(req, "CHANGE_ROLE", "user", user.id, { previousRole: before.role, role: user.role });
    else await audit(req, "UPDATE", "user", user.id, { fields: Object.keys(data) });
    res.json({ id: user.id, email: user.email, username: user.username, role: user.role, status: user.status });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.post("/api/usuarios/:id/restablecer-clave", requirePermission("usuarios", "editar"), requireAdmin, async (req, res, next) => {
  try {
    const { password } = req.body;
    const passwordError = validatePassword(password);
    if (passwordError) return res.status(400).json({ error: passwordError });
    const user = await prisma.user.update({ where: { id: req.params.id }, data: { passwordHash: await bcrypt.hash(password, 12), failedLoginAttempts: 0, lockedUntil: null } });
    await prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(req, "RESET_PASSWORD", "user", user.id);
    res.json({ message: "Contraseña restablecida" });
  } catch (error) { next(error); }
});

app.patch("/api/usuarios/:id/estado", requirePermission("usuarios", "editar"), requireAdmin, async (req, res, next) => {
  try {
    if (req.params.id === req.user.sub && req.body.status !== "ACTIVO") {
      return res.status(400).json({ error: "No puede desactivar ni bloquear su propia cuenta" });
    }
    const status = req.body.status;
    if (!["ACTIVO", "INACTIVO", "BLOQUEADO"].includes(status)) return res.status(400).json({ error: "Estado no permitido" });
    const user = await prisma.$transaction(async (tx) => {
      const targetUser = await tx.user.findUnique({ where: { id: req.params.id }, select: { id: true, role: true } });
      if (!targetUser) { const error = new Error("Usuario no encontrado"); error.status = 404; throw error; }
      if (targetUser.role === "ADMINISTRADOR" && status !== "ACTIVO"
        && await userIsOnlyActiveRulesContact(targetUser.id, tx)) {
        const error = new Error("Asigne otro contacto activo con rol Administrador antes de desactivar esta cuenta");
        error.status = 409;
        throw error;
      }
      return tx.user.update({ where: { id: req.params.id }, data: {
        status,
        lockedUntil: status === "BLOQUEADO" ? new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000) : null,
        ...(status === "ACTIVO" ? { deletedAt: null, deletedBy: null } : {})
      } });
    }, { isolationLevel: "Serializable" });
    if (status !== "ACTIVO") await prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(req, status === "ACTIVO" ? "UNBLOCK_USER" : "CHANGE_USER_STATUS", "user", user.id, { previousStatus: status === "ACTIVO" ? "INACTIVO/BLOQUEADO" : "ACTIVO", status });
    res.json({ id: user.id, status: user.status });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.get("/api/usuarios/:id/accesos", requirePermission("usuarios", "consultar"), requireAdmin, async (req, res, next) => {
  try {
    const p = paginate(req.query);
    const [items, total] = await Promise.all([
      prisma.accessLog.findMany({ where: { userId: req.params.id }, skip: p.skip, take: p.take, orderBy: { createdAt: "desc" } }),
      prisma.accessLog.count({ where: { userId: req.params.id } })
    ]);
    res.json({ items, total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

const roleFields = roleFieldCatalog;

app.get("/api/permisos", requireAdmin, async (_req, res, next) => {
  try {
    const [actions, fields] = await Promise.all([
      prisma.rolePermission.findMany(),
      prisma.roleFieldPermission.findMany()
    ]);
    const result = {};
    for (const role of ["ADMINISTRADOR", "SOCIO"]) {
      result[role] = {
        modules: Object.fromEntries(permissionModules.map((module) => [module, Object.fromEntries(
          permissionActions.map((action) => {
            const configured = actions.find((permission) => permission.role === role && permission.module === module && permission.action === action);
            return [action, configured ? configured.allowed : defaultPermission(role, module, action)];
          })
        )])),
        fields: Object.fromEntries(Object.entries(roleFields).map(([module, moduleFields]) => [module, Object.fromEntries(
          moduleFields.map((field) => {
            const configured = fields.find((permission) => permission.role === role && permission.module === module && permission.field === field);
            const defaultVisible = defaultFieldVisibility(role, module, field);
            const visible = role !== "ADMINISTRADOR" && adminOnlyFieldNames.has(field)
              ? false
              : configured ? configured.visible : defaultVisible;
            return [field, visible];
          })
        )]))
      };
    }
    res.json({ modules: permissionModules, actions: permissionActions, fields: roleFields, roles: result });
  } catch (error) { next(error); }
});

app.put("/api/permisos/:role", requireAdmin, async (req, res, next) => {
  try {
    const role = req.params.role;
    if (!["ADMINISTRADOR", "SOCIO"].includes(role)) return res.status(400).json({ error: "Rol no válido" });
    const changes = [];
    await prisma.$transaction(async (tx) => {
      for (const [module, permissions] of Object.entries(req.body.modules || {})) {
        if (!permissionModules.includes(module)) continue;
        for (const [action, allowed] of Object.entries(permissions)) {
          if (!permissionActions.includes(action) || typeof allowed !== "boolean") continue;
          const previous = await tx.rolePermission.findUnique({ where: { role_module_action: { role, module, action } } });
          const before = previous ? previous.allowed : defaultPermission(role, module, action);
          await tx.rolePermission.upsert({
            where: { role_module_action: { role, module, action } },
            create: { role, module, action, allowed, updatedBy: req.user.sub },
            update: { allowed, updatedBy: req.user.sub }
          });
          if (before !== allowed) changes.push({ role, module, action, previous: before, next: allowed });
        }
      }
      for (const [module, fields] of Object.entries(req.body.fields || {})) {
        if (!roleFields[module]) continue;
        for (const [field, visible] of Object.entries(fields)) {
          if (!roleFields[module].includes(field) || typeof visible !== "boolean") continue;
          const previous = await tx.roleFieldPermission.findUnique({ where: { role_module_field: { role, module, field } } });
          const before = previous ? previous.visible : defaultFieldVisibility(role, module, field);
          if (role !== "ADMINISTRADOR" && adminOnlyFieldNames.has(field) && visible) {
            const error = new Error(`El campo ${field} está restringido a usuarios Administradores`);
            error.status = 400;
            throw error;
          }
          await tx.roleFieldPermission.upsert({
            where: { role_module_field: { role, module, field } },
            create: { role, module, field, visible, updatedBy: req.user.sub },
            update: { visible, updatedBy: req.user.sub }
          });
          if (before !== visible) changes.push({ role, module, field, previous: before, next: visible });
        }
      }
    });
    for (const change of changes) await audit(req, "UPDATE_PERMISSION", "role_permission", role, change);
    res.json({ role, updated: changes.length });
  } catch (error) { next(error); }
});

app.get("/api/auditoria/permisos", requireAdmin, async (req, res, next) => {
  try {
    const p = paginate(req.query);
    const where = { action: "UPDATE_PERMISSION" };
    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({ where, skip: p.skip, take: p.take, include: { user: { select: { email: true, username: true } } }, orderBy: { createdAt: "desc" } }),
      prisma.auditLog.count({ where })
    ]);
    res.json({ items, total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.get("/api/reportes/dashboard", requirePermission("reportes", "consultar"), async (req, res, next) => {
  try {
    const baseMemberId = req.user.role === "SOCIO" ? req.memberId : null;
    if (req.user.role === "SOCIO" && !baseMemberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
    if (req.user.role === "SOCIO" && baseMemberId) {
      const member = await prisma.member.findUnique({ where: { id: baseMemberId }, select: { role: true } });
      if (member?.role === "ADMINISTRADOR") return res.status(403).json({ error: "No tiene permiso para consultar información financiera de Administradores" });
    }
    const reportDate = new Date();
    const where = {
      ...(req.query.vigenciaId ? { vigenciaId: req.query.vigenciaId } : {}),
      ...(baseMemberId ? { memberId: baseMemberId } : {})
    };
    const reportWhere = {
      ...where,
      vigencia: { OR: [
        { status: "CERRADA" },
        { status: "LIQUIDADA", closedAt: { not: null } }
      ] },
      ...(req.user.role !== "ADMINISTRADOR" ? { roleSnapshot: { not: "ADMINISTRADOR" }, member: { role: { not: "ADMINISTRADOR" } } } : {})
    };
    const [savingRows, loans, liquidations] = await Promise.all([
      prisma.saving.aggregate({ where: { deletedAt: null, date: { lte: reportDate }, ...where }, _sum: { amount: true } }),
      prisma.loan.aggregate({ where, _sum: { principal: true, balance: true } }),
      prisma.liquidation.aggregate({ where: reportWhere, _sum: { finalAmount: true } })
    ]);
    const report = { balanceGeneral: savingRows._sum.amount || 0, carteraPrestada: loans._sum.principal || 0, carteraPendiente: loans._sum.balance || 0, totalLiquidado: liquidations._sum.finalAmount || 0 };
    res.json(await applyObjectFieldPermissions(req.user.role, "reportes", report));
  } catch (error) { next(error); }
});

app.get("/api/reportes", requirePermission("reportes", "consultar"), async (req, res, next) => {
  const items = [
      ...(req.user.role === "ADMINISTRADOR"
        ? [
            { id: "balance", name: "Balance general", format: "PDF / Excel" },
            { id: "state", name: "Estado financiero", format: "PDF / Excel" },
            { id: "gains", name: "Ganancias por vigencia", format: "PDF / Excel" },
            { id: "activity-financials", name: "Ingresos, costos y ganancias por actividad", format: "PDF / Excel" },
            { id: "portfolio", name: "Cartera de préstamos", format: "PDF / Excel" }
          ]
        : []),
      { id: "personal", name: "Mis reportes personales", format: "PDF / Excel" },
      { id: "liquidation", name: "Liquidación anual", format: "PDF / Excel" }
    ];
  const search = req.query.search?.toLocaleLowerCase("es");
  res.json({ items: search ? items.filter((item) => item.name.toLocaleLowerCase("es").includes(search) || item.id.includes(search)) : items });
});

app.get("/api/reportes/:id/export", requirePermission("reportes", "consultar"), async (req, res, next) => {
  try {
    const reportId = req.params.id;
    const format = String(req.query.format || "pdf").toLowerCase();
    if (!["pdf", "excel", "xlsx"].includes(format)) return res.status(400).json({ error: "Formato de reporte no válido" });
    if (!["balance", "state", "gains", "activity-financials", "portfolio", "personal", "liquidation"].includes(reportId)) {
      return res.status(404).json({ error: "Reporte no encontrado" });
    }
    if (req.user.role === "SOCIO" && ["balance", "state", "gains", "activity-financials", "portfolio"].includes(reportId)) {
      return res.status(403).json({ error: "No tiene permiso para descargar este reporte" });
    }
    if (req.user.role === "SOCIO" && !req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });

    const vigenciaId = req.query.vigenciaId || undefined;
    const baseMemberId = req.user.role === "SOCIO" ? req.memberId : req.query.memberId || undefined;
    if (req.user.role === "SOCIO" && baseMemberId) {
      const member = await prisma.member.findUnique({ where: { id: baseMemberId }, select: { role: true } });
      if (member?.role === "ADMINISTRADOR") return res.status(403).json({ error: "No tiene permiso para consultar información financiera de Administradores" });
    }
    const vigenciaWhere = vigenciaId ? { vigenciaId } : {};
    const generatedAt = new Date();
    const generatedAtText = formatGenerationTimestamp(generatedAt);
    const generatingUser = await prisma.user.findUnique({
      where: { id: req.user.sub },
      select: { firstName: true, lastName: true, username: true, email: true }
    });
    if (!generatingUser) return res.status(401).json({ error: "No fue posible identificar al usuario que genera el reporte" });
    const generatedBy = [generatingUser.firstName, generatingUser.lastName].filter(Boolean).join(" ")
      || generatingUser.username
      || generatingUser.email;
    let title = "Reporte financiero";
    let columns = [];
    let rows = [];
    let columnFields = [];

    if (reportId === "portfolio") {
      title = "Cartera de préstamos";
      columns = ["Socio / prestatario", "Préstamo", "Capital prestado", "Capital pendiente", "Intereses pendientes", "Estado"];
      columnFields = ["borrowerName", "borrowerName", "principal", "balance", "pendingInterest", "status"];
      const loans = await prisma.loan.findMany({
        where: { deletedAt: null, ...vigenciaWhere },
        include: { member: true },
        orderBy: { date: "desc" }
      });
      rows = loans.map((loan) => [
        loan.member ? `${loan.member.firstName} ${loan.member.lastName}` : loan.borrowerName,
        loan.borrowerName,
        Number(loan.principal),
        Number(loan.balance),
        Number(loan.pendingInterest),
        loan.status
      ]);
    } else if (reportId === "activity-financials") {
      title = "Ingresos, costos y ganancias por actividad";
      columns = ["Actividad", "Fecha", "Ingresos actividad", "Gastos actividad", "Ganancia actividad", "Ingresos por ventas", "Costos de ventas", "Ganancia ventas", "Ingresos totales", "Costos totales", "Ganancia total", "Pendiente participantes", "Pendiente ventas", "Total adeudado"];
      columnFields = ["activityName", "activityDate", "directIncome", "directCosts", "activityGain", "salesIncome", "salesCosts", "salesGain", "totalIncome", "totalCosts", "activityGain", "participantsPending", "salesPending", "totalPending"];
      const activities = await prisma.activity.findMany({
        where: { deletedAt: null, ...vigenciaWhere },
        include: { participants: { include: { payments: { select: { amount: true } } } }, sales: { include: { payments: { select: { amount: true } } } } },
        orderBy: [{ date: "asc" }, { id: "asc" }]
      });
      const summaries = activities.map((activity) => ({
        activity,
        ...summarizeActivityFinancials(activity, activity.sales),
        ...summarizeActivityReceivables(activity)
      }));
      rows = summaries.map(({ activity, directIncome, directCosts, activityGain, salesIncome, salesCosts, salesGain, totalIncome, totalCosts, gain, participantsPending, salesPending, totalPending }) => [
        activity.name, activity.date, directIncome, directCosts, activityGain, salesIncome, salesCosts, salesGain, totalIncome, totalCosts, gain, participantsPending, salesPending, totalPending
      ]);
      rows.push([
        "Total general", "",
        ...["directIncome", "directCosts", "activityGain", "salesIncome", "salesCosts", "salesGain", "totalIncome", "totalCosts", "gain", "participantsPending", "salesPending", "totalPending"]
          .map((field) => roundMoney(summaries.reduce((sum, item) => sum + item[field], 0)))
      ]);
    } else if (reportId === "personal") {
      if (!baseMemberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
      title = "Mis reportes personales";
      columns = ["Concepto", "Valor"];
      columnFields = ["concept", "amount"];
      const [savings, loans, sales] = await Promise.all([
        prisma.saving.aggregate({ where: { memberId: baseMemberId, deletedAt: null, date: { lte: generatedAt }, ...vigenciaWhere }, _sum: { amount: true } }),
        prisma.loan.aggregate({ where: { memberId: baseMemberId, deletedAt: null, ...vigenciaWhere }, _sum: { principal: true, balance: true, pendingInterest: true } }),
        prisma.activitySale.findMany({ where: { memberId: baseMemberId, activity: { deletedAt: null, ...vigenciaWhere } }, include: { payments: { select: { amount: true } } } })
      ]);
      const raffleFees = await prisma.raffleMemberPayment.findMany({
        where: { memberId: baseMemberId, paidAt: null, raffleMonth: vigenciaId ? { program: { vigenciaId } } : {} },
        select: { amount: true, discountedAmount: true, annulledAt: true }
      });
      const salesDebt = sales.reduce((sum, sale) => sum + saleWithBalance(sale).balance, 0);
      const raffleDebt = raffleFees.reduce((sum, fee) => fee.annulledAt ? sum : sum + Math.max(0, Number(fee.amount) - Number(fee.discountedAmount)), 0);
      rows = [
        ["Ahorro acumulado", Number(savings._sum.amount || 0), "savings"],
        ["Capital prestado", Number(loans._sum.principal || 0), "principal"],
        ["Capital pendiente", Number(loans._sum.balance || 0), "balance"],
        ["Intereses pendientes", Number(loans._sum.pendingInterest || 0), "pendingInterest"],
        ["Ventas pendientes", roundMoney(salesDebt), "balance"],
        ["Cuotas de rifa pendientes", roundMoney(raffleDebt), "balance"],
        ["Total de deudas", roundMoney(Number(loans._sum.balance || 0) + Number(loans._sum.pendingInterest || 0) + salesDebt + raffleDebt), "balance"]
      ];
    } else if (reportId === "liquidation") {
      title = "Liquidación anual";
      columns = ["Socio", "Ahorros", "Ganancia actividades", "Ganancia préstamos", "Ganancia rifas", "Comisión administrativa", "Ganancia total", "Descuentos aplicados", "Pendiente por pagar", "Valor neto final"];
      columns.splice(1, 0, "Participación en liquidación");
      columnFields = ["member", "liquidationParticipation", "savings", "activityGain", "loanGain", "raffleGain", "adminCommission", "totalGain", "totalDiscountsApplied", "totalPendingPayable", "finalAmount"];
      const liquidations = await prisma.liquidation.findMany({
      where: {
        ...(vigenciaId ? { vigenciaId } : {}),
        ...(baseMemberId ? { memberId: baseMemberId } : {}),
        vigencia: { OR: [
          { status: "CERRADA" },
          { status: "LIQUIDADA", closedAt: { not: null } }
        ] },
        ...(req.user.role !== "ADMINISTRADOR" ? { roleSnapshot: { not: "ADMINISTRADOR" }, member: { role: { not: "ADMINISTRADOR" } } } : {})
      },
        include: { member: { select: { firstName: true, lastName: true, role: true } } },
        orderBy: { createdAt: "desc" }
      });
      rows = liquidations.filter((liquidation) => req.user.role === "ADMINISTRADOR" || liquidation.member?.role !== "ADMINISTRADOR").map((liquidation) => [
        liquidation.member ? `${liquidation.member.firstName} ${liquidation.member.lastName}` : "—",
        liquidation.distributionDetails?.liquidationIncluded === false ? "Excluido" : "Incluido",
        Number(liquidation.savings),
        Number(liquidation.activityGain),
        Number(liquidation.loanGain),
        Number(liquidation.raffleGain),
        Number(liquidation.adminCommission),
        Number(req.user.role === "ADMINISTRADOR"
          ? liquidation.totalGain ?? Number(liquidation.activityGain) + Number(liquidation.loanGain) + Number(liquidation.raffleGain) + Number(liquidation.adminCommission)
          : Number(liquidation.activityGain) + Number(liquidation.loanGain) + Number(liquidation.raffleGain)),
        Number(liquidation.totalDiscountsApplied ?? liquidation.debtsDiscounted),
        liquidation.totalPendingPayable == null ? "No disponible" : Number(liquidation.totalPendingPayable),
        Number(liquidation.finalAmount)
      ]);
    } else {
      title = reportId === "balance" ? "Balance general" : reportId === "state" ? "Estado financiero" : "Ganancias por vigencia";
      columns = ["Concepto", "Valor"];
      columnFields = ["concept", "amount"];
      const where = vigenciaId ? { vigenciaId } : {};
      const memberWhere = baseMemberId ? { memberId: baseMemberId } : {};
      const [savings, loans, liquidations, activities] = await Promise.all([
        prisma.saving.aggregate({ where: { deletedAt: null, ...where, ...memberWhere, date: { lte: generatedAt } }, _sum: { amount: true } }),
        prisma.loan.aggregate({ where: { deletedAt: null, ...where, ...memberWhere }, _sum: { principal: true, balance: true, pendingInterest: true, generatedInterest: true } }),
        prisma.liquidation.aggregate({ where: {
          ...where, ...memberWhere,
          vigencia: { OR: [
            { status: "CERRADA" },
            { status: "LIQUIDADA", closedAt: { not: null } }
          ] },
          ...(req.user.role !== "ADMINISTRADOR" ? { roleSnapshot: { not: "ADMINISTRADOR" }, member: { role: { not: "ADMINISTRADOR" } } } : {})
        }, _sum: { finalAmount: true } }),
        reportId === "gains"
          ? prisma.activity.findMany({ where: { deletedAt: null, ...where }, include: { sales: true } })
          : Promise.resolve([])
      ]);
      rows = [
        ["Ahorros", Number(savings._sum.amount || 0), "savings"],
        ["Capital prestado", Number(loans._sum.principal || 0), "principal"],
        ["Capital pendiente", Number(loans._sum.balance || 0), "balance"],
        ["Intereses pendientes", Number(loans._sum.pendingInterest || 0), "pendingInterest"],
        ["Intereses generados", Number(loans._sum.generatedInterest || 0), "generatedInterest"],
        ...(reportId === "gains" ? [["Ganancia de actividades", roundMoney(activities.reduce((sum, activity) => sum + calculateActivityProfit(activity, activity.sales), 0)), "activityGain"]] : []),
        ["Liquidado", Number(liquidations._sum.finalAmount || 0), "finalAmount"]
      ];
    }

    const reportFieldPermissions = await prisma.roleFieldPermission.findMany({ where: { role: req.user.role } });
    const reportConfiguredByModule = reportFieldPermissions.reduce((grouped, permission) => {
      (grouped[permission.module] ||= {})[permission.field] = permission.visible;
      return grouped;
    }, {});
    const sourceFieldByReport = {
      portfolio: {
        borrowerName: ["prestamos", "borrowerName"], principal: ["prestamos", "principal"],
        balance: ["prestamos", "balance"], pendingInterest: ["prestamos", "pendingInterest"], status: ["prestamos", "status"]
      },
      personal: {
        savings: ["ahorros", "amount"], principal: ["prestamos", "principal"], balance: ["prestamos", "balance"],
        pendingInterest: ["prestamos", "pendingInterest"]
      },
      liquidation: {
        member: ["socios", "firstName"],
        savings: ["liquidaciones", "savings"], activityGain: ["liquidaciones", "activityGain"],
        loanGain: ["liquidaciones", "loanGain"], raffleGain: ["liquidaciones", "raffleGain"],
        adminCommission: ["liquidaciones", "adminCommission"], totalGain: ["liquidaciones", "totalGain"],
        totalDiscountsApplied: ["liquidaciones", "totalDiscountsApplied"],
        totalPendingPayable: ["liquidaciones", "totalPendingPayable"], finalAmount: ["liquidaciones", "finalAmount"]
      },
      balance: {
        savings: ["ahorros", "amount"], principal: ["prestamos", "principal"], balance: ["prestamos", "balance"],
        pendingInterest: ["prestamos", "pendingInterest"], generatedInterest: ["prestamos", "generatedInterest"],
        finalAmount: ["liquidaciones", "finalAmount"]
      },
      state: {
        savings: ["ahorros", "amount"], principal: ["prestamos", "principal"], balance: ["prestamos", "balance"],
        pendingInterest: ["prestamos", "pendingInterest"], generatedInterest: ["prestamos", "generatedInterest"],
        finalAmount: ["liquidaciones", "finalAmount"]
      },
      gains: {
        savings: ["ahorros", "amount"], principal: ["prestamos", "principal"], balance: ["prestamos", "balance"],
        pendingInterest: ["prestamos", "pendingInterest"], generatedInterest: ["prestamos", "generatedInterest"],
        activityGain: ["actividades", "gain"], finalAmount: ["liquidaciones", "finalAmount"]
      },
      "activity-financials": {
        activityName: ["actividades", "name"], activityDate: ["actividades", "date"],
        directIncome: ["actividades", "income"], salesIncome: ["actividades", "sales"],
        totalIncome: ["actividades", "income"], directCosts: ["actividades", "costs"],
        activityGain: ["actividades", "gain"], salesCosts: ["actividades", "sales"],
        salesGain: ["actividades", "sales"], totalCosts: ["actividades", "costs"]
      }
    };
    const isReportFieldVisible = (field) => {
      const reportConfigured = reportConfiguredByModule.reportes?.[field];
      if (reportConfigured === false || (req.user.role !== "ADMINISTRADOR" && adminOnlyFieldNames.has(field))) return false;
      if (reportId === "activity-financials" && ["participantsPending", "salesPending", "totalPending"].includes(field)) {
        return Object.hasOwn(filterActivityFinancialSummary(
          req.user.role,
          { [field]: 0 },
          reportConfiguredByModule.actividades || {}
        ), field);
      }
      const source = sourceFieldByReport[reportId]?.[field];
      if (!source) return true;
      const configured = reportConfiguredByModule[source[0]]?.[source[1]];
      return configured ?? defaultFieldVisibility(req.user.role, source[0], source[1]);
    };
    const visibleColumns = visibleReportColumns(req.user.role, columns, columnFields)
      .filter(({ index }) => ["concept", "amount"].includes(columnFields[index]) || isReportFieldVisible(columnFields[index]));
    const visibleIndexes = new Set(visibleColumns.map(({ index }) => index));
    columns = visibleColumns.map(({ column }) => column);
    if (["personal", "balance", "state", "gains"].includes(reportId)) {
      rows = rows
        .filter((row) => isReportFieldVisible(row[2]))
        .map(([label, amount]) => [label, amount]);
    } else {
      rows = rows.map((row) => row.filter((_, index) => visibleIndexes.has(index)));
    }

    if (format === "excel" || format === "xlsx") {
      const buffer = createReportWorkbook({ title, columns, rows, generatedAt: generatedAtText, generatedBy });
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${reportId}-${vigenciaId || "general"}.xlsx"`);
      return res.send(buffer);
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${reportId}-${vigenciaId || "general"}.pdf"`);
    const doc = new PDFDocument({ margin: 50 });
    doc.pipe(res);
    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const weights = columns.map((_, index) => index === 0 ? 2 : 1);
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const columnWidths = weights.map((weight) => width * weight / totalWeight);
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    const textForCell = (value) => typeof value === "number" ? formatCopAmount(value) : String(value ?? "");
    const drawHeader = () => {
      doc.font("Helvetica-Bold").fontSize(9);
      const height = Math.max(22, ...columns.map((column, index) => doc.heightOfString(column, { width: columnWidths[index] - 8 }))) + 8;
      const headerY = doc.y;
      doc.fillColor("#e6f0e8").rect(left, headerY, width, height).fill();
      let x = left;
      columns.forEach((column, index) => {
        doc.fillColor("#173d2a").text(column, x + 4, headerY + 4, { width: columnWidths[index] - 8, height: height - 8, align: "left" });
        x += columnWidths[index];
      });
      doc.y = headerY + height;
      doc.fillColor("#222222");
      return height;
    };
    doc.font("Helvetica-Bold").fontSize(16).fillColor("#173d2a").text("AHORRO NAVIDEÑO", { align: "center" });
    doc.moveDown(0.25);
    doc.font("Helvetica-Bold").fontSize(13).fillColor("#222222").text(title, { align: "center" });
    doc.moveDown();
    drawHeader();

    for (const row of rows) {
      const isTotal = String(row[0] ?? "").toLocaleLowerCase("es").includes("total");
      doc.font(isTotal ? "Helvetica-Bold" : "Helvetica").fontSize(8.5);
      const values = row.map(textForCell);
      const height = Math.max(18, ...values.map((value, index) => doc.heightOfString(value, { width: columnWidths[index] - 8 }))) + 6;
      if (doc.y + height > bottom()) {
        doc.addPage();
        drawHeader();
        doc.font(isTotal ? "Helvetica-Bold" : "Helvetica").fontSize(8.5);
      }
      const rowY = doc.y;
      let x = left;
      values.forEach((value, index) => {
        doc.fillColor("#222222").text(value, x + 4, rowY + 3, {
          width: columnWidths[index] - 8,
          height: height - 6,
          align: typeof row[index] === "number" ? "right" : "left"
        });
        x += columnWidths[index];
      });
      doc.moveTo(left, rowY + height).lineTo(left + width, rowY + height).strokeColor("#dddddd").stroke();
      doc.y = rowY + height;
    }

    const generationSectionHeight = 75;
    if (doc.y + generationSectionHeight > bottom()) doc.addPage();
    doc.moveDown();
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#173d2a").text("Información de Generación");
    doc.moveDown(0.35);
    doc.font("Helvetica").fontSize(9).fillColor("#222222")
      .text(`Fecha de generación: ${generatedAtText}`)
      .text(`Usuario que generó el reporte: ${generatedBy}`);
    doc.end();
  } catch (error) { next(error); }
});

app.get("/api/dashboard", requirePermission("dashboard", "ver"), async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    let vigenciaId = req.query.vigenciaId;
    if (req.user.role === "ADMINISTRADOR" && !vigenciaId) {
      const selectedVigencia = await prisma.vigencia.findFirst({
        where: { deletedAt: null, status: "ABIERTA" },
        orderBy: { year: "desc" },
        select: { id: true }
      }) || await prisma.vigencia.findFirst({
        where: { deletedAt: null }, orderBy: { year: "desc" }, select: { id: true }
      });
      vigenciaId = selectedVigencia?.id;
    }
    if (req.user.role === "SOCIO") {
      if (!req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
      const savingWhere = { memberId: req.memberId, deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}) };
      await accrueLoanInterest();
      const [savings, liquidation, member] = await Promise.all([
        prisma.saving.aggregate({ where: savingWhere, _sum: { amount: true } }),
        prisma.liquidation.findFirst({ where: { memberId: req.memberId, ...(vigenciaId ? { vigenciaId } : {}) }, orderBy: { createdAt: "desc" } }),
        prisma.member.findUnique({ where: { id: req.memberId }, select: { raffleNumber: true, vigenciaId: true, role: true } })
      ]);
      if (member?.role === "ADMINISTRADOR") return res.status(403).json({ error: "No tiene permiso para consultar información financiera de Administradores" });
      const raffleVigenciaId = vigenciaId || member?.vigenciaId;
      const raffleEntries = raffleVigenciaId
        ? await prisma.raffleMemberPayment.findMany({
          where: {
            memberId: req.memberId,
            raffleMonth: {
              program: { vigenciaId: raffleVigenciaId, vigencia: { deletedAt: null } }
            }
          },
          select: {
            id: true,
            amount: true,
            paidAt: true,
            discountedAmount: true,
            discountedAt: true,
            annulledAt: true,
            raffleMonth: { select: { month: true, drawAt: true, finalizedAt: true } }
          },
          orderBy: { raffleMonth: { drawAt: "asc" } }
        })
        : [];
      const personalDashboard = {
        scope: "SOCIO",
        totalAhorrado: savings._sum.amount || 0,
          ...Object.fromEntries(["totalPrestado", "carteraPendiente", "capitalRecuperado", "interesesGenerados", "interesesRecaudados", "interesesPendientes", "prestamosActivos", "prestamosFinalizados", "prestamosCancelados", "prestamosConDeuda", "totalCarteraPrestamos", "totalRecaudadoPrestamos", "sociosConDeudaVigente", "deudasPendientes", "deudasPorConcepto"].map((field) => [field, null])),
          numeroRifa: member?.raffleNumber || null,
        ...(member?.role === "ADMINISTRADOR" ? {} : {
          ...(liquidation ? { gananciasPropias: roundMoney(Number(liquidation.activityGain) + Number(liquidation.loanGain) + Number(liquidation.raffleGain)) } : {}),
          ...(liquidation ? { valorProyectadoLiquidacion: liquidation.finalAmount } : {})
        }),
        rifasPendientes: raffleEntries.map((entry) => ({
          id: entry.id,
          month: entry.raffleMonth.month,
          drawAt: entry.raffleMonth.drawAt,
          amount: entry.amount,
          paidAt: entry.paidAt,
          discountedAmount: entry.discountedAmount,
          discountedAt: entry.discountedAt,
          annulledAt: entry.annulledAt,
          status: entry.paidAt && entry.paidAt < entry.raffleMonth.drawAt
            ? "PAGADO"
            : Number(entry.discountedAmount) >= Number(entry.amount)
              ? "DESCONTADO"
              : Number(entry.discountedAmount) > 0
                ? "DESCUENTO PARCIAL"
                : "PENDIENTE",
          participates: Boolean(entry.paidAt && entry.paidAt < entry.raffleMonth.drawAt)
        }))
      };
      return res.json(await applyObjectFieldPermissions(req.user.role, "dashboard", personalDashboard));
    }
    await accrueLoanInterest();
    const memberWhere = vigenciaId ? { vigenciaId, status: "ACTIVO" } : { status: "ACTIVO" };
    const [savings, loans, activeMembers] = await Promise.all([
      prisma.saving.aggregate({ where: { deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}) }, _sum: { amount: true } }),
      prisma.loan.aggregate({ where: { deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}) }, _sum: { generatedInterest: true } }),
      prisma.member.count({ where: memberWhere })
    ]);
    const [activities, monthlyRaffleGains, legacyRaffleGains, legacyWinnerPrizes, closedAmounts] = await Promise.all([
      prisma.activity.findMany({
        where: { deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}) },
        include: { sales: true }
      }),
      prisma.raffleProgramDistribution.aggregate({
        where: { type: { in: ["SOCIO", "GANADOR"] }, raffleMonth: { finalizedAt: { not: null }, program: { ...(vigenciaId ? { vigenciaId } : {}), vigencia: { deletedAt: null } } } },
        _sum: { amount: true }
      }),
      prisma.raffleDistribution.aggregate({
        where: { type: { in: ["SOCIO", "GANADOR"] }, raffle: { deletedAt: null, ...(vigenciaId ? { vigenciaId } : {}) } },
        _sum: { amount: true }
      }),
      prisma.raffle.aggregate({
        where: { deletedAt: null, winnerId: { not: null }, collectedAmount: 0, distributions: { none: {} }, ...(vigenciaId ? { vigenciaId } : {}) },
        _sum: { prize: true }
      }),
      vigenciaId ? prisma.liquidation.aggregate({
        where: { vigenciaId, vigencia: { OR: [
          { status: "CERRADA" },
          { status: "LIQUIDADA", closedAt: { not: null } }
        ] } },
        _sum: { finalAmount: true }, _count: true
      }) : Promise.resolve(null)
    ]);
    const canonicalSettlement = req.user.role === "ADMINISTRADOR" && vigenciaId
      ? await loadSettlement(prisma, vigenciaId, { allowPending: true, allowClosed: true })
      : null;
    const financialSummary = canonicalSettlement?.financialSummary;
    const adminDashboard = {
      totalAhorrado: financialSummary?.totalAhorrado ?? savings._sum.amount ?? 0,
      totalPrestado: financialSummary?.totalPrestado ?? null,
      carteraPendiente: financialSummary?.carteraPendiente ?? null,
      capitalRecuperado: financialSummary?.capitalRecuperado ?? null,
      interesesGenerados: financialSummary?.interesesGenerados ?? null,
      interesesRecaudados: financialSummary?.interesesRecaudados ?? null,
      interesesPendientes: financialSummary?.interesesPendientes ?? null,
      prestamosActivos: financialSummary?.prestamosActivos ?? null,
      prestamosFinalizados: financialSummary?.prestamosFinalizados ?? null,
      prestamosCancelados: financialSummary?.prestamosCancelados ?? null,
      prestamosConDeuda: financialSummary?.prestamosConDeuda ?? null,
      totalCarteraPrestamos: financialSummary?.totalCarteraPrestamos ?? null,
      totalRecaudadoPrestamos: financialSummary?.totalRecaudadoPrestamos ?? null,
      sociosConDeudaVigente: financialSummary?.sociosConDeudaVigente ?? null,
      deudasPendientes: financialSummary?.deudasPendientes ?? null,
      deudasPorConcepto: financialSummary?.deudasPorConcepto ?? null,
      totalPendingPayable: financialSummary?.totalPendingPayable ?? null,
      totalDiscountsApplied: financialSummary?.totalDiscountsApplied ?? null,
      gananciasDistribuidas: financialSummary?.gananciasDistribuidas ?? null,
      sociosActivos: financialSummary?.sociosActivos ?? activeMembers,
      gananciasActividades: financialSummary?.gananciasActividades ?? roundMoney(activities.reduce((sum, activity) => sum + calculateActivityProfit(activity, activity.sales), 0)),
      gananciasPrestamos: financialSummary?.gananciasPrestamos ?? loans._sum.generatedInterest ?? 0,
      gananciasRifas: financialSummary?.gananciasRifas ?? roundMoney(Number(monthlyRaffleGains._sum.amount || 0) + Number(legacyRaffleGains._sum.amount || 0) + Number(legacyWinnerPrizes._sum.prize || 0)),
      comisionAdministrativa: financialSummary?.comisionAdministrativa ?? null,
      valorTotalEntregar: financialSummary?.valorTotalEntregar ?? (closedAmounts?._count ? closedAmounts._sum.finalAmount : null)
    };
    const visibleDashboard = await applyObjectFieldPermissions(req.user.role, "dashboard", adminDashboard);
    res.json({
      ...visibleDashboard,
      ...(req.user.role === "ADMINISTRADOR" && financialSummary
        ? { financialSummary, financialReconciliation: canonicalSettlement.financialReconciliation }
        : {})
    });
  } catch (error) { next(error); }
});

app.get("/api/liquidaciones", requirePermission("liquidaciones", "consultar"), async (req, res, next) => {
  try {
    if (req.user.role === "SOCIO" && !req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
    if (req.user.role === "SOCIO") {
      const member = await prisma.member.findUnique({ where: { id: req.memberId }, select: { role: true } });
      if (member?.role === "ADMINISTRADOR") return res.status(403).json({ error: "No tiene permiso para consultar información financiera de Administradores" });
    }
    const p = paginate(req.query);
    const where = req.user.role === "ADMINISTRADOR"
      ? {}
      : {
          vigencia: { OR: [
            { status: "CERRADA" },
            { status: "LIQUIDADA", closedAt: { not: null } }
          ] },
          roleSnapshot: { not: "ADMINISTRADOR" },
          member: { role: { not: "ADMINISTRADOR" } },
          ...(req.user.role === "SOCIO" ? { memberId: req.memberId } : {})
        };
    if (req.query.vigenciaId) where.vigenciaId = req.query.vigenciaId;
    if (req.query.search) where.member = {
      ...(where.member || {}),
      AND: [{ OR: [
        { firstName: { contains: req.query.search, mode: "insensitive" } },
        { lastName: { contains: req.query.search, mode: "insensitive" } },
        { document: { contains: req.query.search, mode: "insensitive" } }
      ] }]
    };
    const [items, total, aggregate] = await Promise.all([
      prisma.liquidation.findMany({ where, skip: p.skip, take: p.take, include: { member: { select: { id: true, firstName: true, lastName: true } }, vigencia: { select: { id: true, year: true, status: true } } }, orderBy: { createdAt: "desc" } }),
      prisma.liquidation.count({ where }),
      prisma.liquidation.aggregate({
        where,
        _count: { totalPendingPayable: true },
        _sum: {
          savings: true, activityGain: true, loanGain: true, raffleGain: true,
          adminCommission: true, raffleFeesDiscounted: true, debtsDiscounted: true,
          totalGain: true, totalDiscountsApplied: true, totalPendingPayable: true, finalAmount: true
        }
      })
    ]);
    const totals = await applyObjectFieldPermissions(req.user.role, "liquidaciones", {
      savings: aggregate._sum.savings || 0,
      activityGain: aggregate._sum.activityGain || 0,
      loanGain: aggregate._sum.loanGain || 0,
      raffleGain: aggregate._sum.raffleGain || 0,
      adminCommission: aggregate._sum.adminCommission || 0,
      raffleFeesDiscounted: aggregate._sum.raffleFeesDiscounted || 0,
      debtsDiscounted: aggregate._sum.debtsDiscounted || 0,
      totalGain: req.user.role === "ADMINISTRADOR"
        ? aggregate._sum.totalGain || 0
        : Number(aggregate._sum.activityGain || 0) + Number(aggregate._sum.loanGain || 0) + Number(aggregate._sum.raffleGain || 0),
      totalDiscountsApplied: aggregate._sum.totalDiscountsApplied || 0,
      totalPendingPayable: aggregate._count.totalPendingPayable === total
        ? aggregate._sum.totalPendingPayable || 0
        : null,
      finalAmount: aggregate._sum.finalAmount || 0
    });
    const enrichedItems = items.map((item) => ({
      ...item,
      totalGain: req.user.role === "ADMINISTRADOR"
        ? item.totalGain ?? Number(item.activityGain) + Number(item.loanGain) + Number(item.raffleGain) + Number(item.adminCommission)
        : Number(item.activityGain) + Number(item.loanGain) + Number(item.raffleGain),
      totalDiscountsApplied: item.totalDiscountsApplied ?? Number(item.debtsDiscounted)
    }));
    res.json({ items: await applyFieldPermissions(req.user.role, "liquidaciones", enrichedItems), totals, total, page: p.page, pageSize: p.pageSize });
  } catch (error) { next(error); }
});

app.get("/api/liquidaciones/:vigenciaId/configuracion", requirePermission("liquidaciones", "consultar"), requireAdmin, async (req, res, next) => {
  try {
    const vigencia = await prisma.vigencia.findFirst({ where: { id: req.params.vigenciaId, deletedAt: null } });
    if (!vigencia) return res.status(404).json({ error: "Vigencia no encontrada" });
    const liquidationCount = await prisma.liquidation.count({ where: { vigenciaId: vigencia.id } });
    res.json({
      vigencia: { id: vigencia.id, year: vigencia.year, status: vigencia.status },
      config: normalizeLiquidationConfig(vigencia.distributionConfig),
      editable: vigencia.status === "ABIERTA" && liquidationCount === 0,
      updatedAt: vigencia.updatedAt
    });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.put("/api/liquidaciones/:vigenciaId/configuracion", requirePermission("liquidaciones", "editar"), requireAdmin, async (req, res, next) => {
  try {
    if (!req.body || !Object.hasOwn(req.body, "config")) {
      return res.status(400).json({ error: "Envíe la configuración de liquidación que desea guardar." });
    }
    let config;
    try { config = normalizeLiquidationConfig(req.body?.config); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const result = await prisma.$transaction(async (tx) => {
      const vigencia = await tx.vigencia.findFirst({ where: { id: req.params.vigenciaId, deletedAt: null } });
      if (!vigencia) { const error = new Error("Vigencia no encontrada"); error.status = 404; throw error; }
      if (vigencia.status !== "ABIERTA") { const error = new Error("La configuración solo puede cambiarse mientras la vigencia está abierta."); error.status = 409; throw error; }
      if (await tx.liquidation.count({ where: { vigenciaId: vigencia.id } })) {
        const error = new Error("Reabra la liquidación pendiente antes de cambiar su configuración."); error.status = 409; throw error;
      }
      const previousConfig = normalizeLiquidationConfig(vigencia.distributionConfig);
      const updated = await tx.vigencia.updateMany({
        where: { id: vigencia.id, status: "ABIERTA", deletedAt: null },
        data: { distributionConfig: config }
      });
      if (updated.count !== 1) { const error = new Error("La vigencia cambió mientras se guardaba la configuración."); error.status = 409; throw error; }
      await audit(req, "UPDATE_LIQUIDATION_CONFIG", "vigencia", vigencia.id, {
        year: vigencia.year,
        previousConfig,
        config,
        updatedAt: new Date().toISOString()
      }, tx);
      return { id: vigencia.id, year: vigencia.year, status: vigencia.status, config };
    }, { isolationLevel: "Serializable" });
    res.json({ ...result, message: "Configuración de liquidación actualizada correctamente." });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

async function createLiquidationPreview(vigenciaId, calculatedById) {
  return prisma.$transaction(async (tx) => {
    const vigencia = await tx.vigencia.findFirst({ where: { id: vigenciaId, deletedAt: null } });
    if (!vigencia) {
      const error = new Error("Vigencia no encontrada");
      error.status = 404;
      throw error;
    }
    if (vigencia.status === "ABIERTA") await accrueLoanInterest(new Date(), tx, vigenciaId);
    return loadSettlement(tx, vigenciaId, { allowPending: true, calculatedById });
  }, { isolationLevel: "Serializable", timeout: 30000 });
}

app.get("/api/liquidaciones/:vigenciaId/preview", requirePermission("liquidaciones", "aprobar"), requireAdmin, async (req, res, next) => {
  try {
    const result = await createLiquidationPreview(req.params.vigenciaId, req.user.sub);
    const { loans, fees, ...preview } = result;
    res.json(preview);
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.post("/api/liquidaciones/:vigenciaId", requirePermission("liquidaciones", "aprobar"), requireAdmin, async (req, res, next) => {
  try {
    if (typeof req.body?.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(req.body.fingerprint)) {
      return res.status(400).json({ error: "Consulte una vista previa antes de confirmar la liquidaci?n" });
    }
    const result = await prisma.$transaction(async (tx) => {
      await accrueLoanInterest(new Date(), tx, req.params.vigenciaId);
      const current = await loadSettlement(tx, req.params.vigenciaId, { calculatedById: req.user.sub });
      if (current.fingerprint !== req.body.fingerprint) {
        const error = new Error("Los datos cambiaron. Actualice la vista previa antes de confirmar.");
        error.status = 409;
        throw error;
      }
      await saveProvisionalSettlement(tx, current, req.user.sub);
      await audit(req, "LIQUIDATE", "vigencia", req.params.vigenciaId, {
        memberCount: current.items.length,
        totalSavings: current.totalSavings,
        totalProfit: current.totalProfit,
        generatedAt: new Date().toISOString(),
        status: "LIQUIDADA",
        totalDiscountsApplied: roundMoney(current.items.reduce((sum, item) => sum + Number(item.totalDiscountsApplied), 0)),
        totalPendingPayable: roundMoney(current.items.reduce((sum, item) => sum + Number(item.totalPendingPayable), 0)),
        totalFinalAmount: roundMoney(current.items.reduce((sum, item) => sum + Number(item.finalAmount), 0)),
        distributionConfig: current.distributionConfig,
        distributionDetails: current.distributionDetails,
        members: current.items.map((item) => ({
          memberId: item.memberId,
          totalGain: item.totalGain,
          totalDiscountsApplied: item.totalDiscountsApplied,
          totalPendingPayable: item.totalPendingPayable,
          finalAmount: item.finalAmount
        }))
      }, tx);
      return current;
    }, { isolationLevel: "Serializable", timeout: 30000 });
    const { loans, fees, ...response } = result;
    res.status(201).json({ ...response, vigencia: { ...response.vigencia, status: "LIQUIDADA", closedAt: null } });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.get("/api/liquidaciones/:vigenciaId/preview/export", requirePermission("liquidaciones", "exportar"), requireAdmin, async (req, res, next) => {
  try {
    const format = String(req.query.format || "pdf").toLowerCase();
    if (!["pdf", "excel", "xlsx"].includes(format)) return res.status(400).json({ error: "Formato de archivo no válido" });
    const result = await createLiquidationPreview(req.params.vigenciaId, req.user.sub);
    const { loans, fees, ...preview } = result;
    const generatingUser = await prisma.user.findUnique({
      where: { id: req.user.sub },
      select: { firstName: true, lastName: true, username: true, email: true }
    });
    if (!generatingUser) return res.status(401).json({ error: "No fue posible identificar al usuario que genera el reporte" });
    const generatedAt = formatGenerationTimestamp(new Date());
    const generatedBy = [generatingUser.firstName, generatingUser.lastName].filter(Boolean).join(" ")
      || generatingUser.username || generatingUser.email;
    const financialColumns = [
      ["savings", "Ahorros"],
      ["activityGain", "Ganancia de actividades"],
      ["loanGain", "Ganancia de préstamos"],
      ["raffleGain", "Ganancia de rifas"],
      ["adminCommission", "Comisión administrativa"],
      ["totalGain", "Total ganancia"],
      ["raffleFeesDiscounted", "Cuotas de rifa descontadas"],
      ["loanDebtDiscounted", "Préstamos descontados"],
      ["activityDebtDiscounted", "Actividades descontadas"],
      ["salesDebtDiscounted", "Ventas descontadas"],
      ["otherDebtDiscounted", "Otros ajustes descontados"],
      ["totalDiscountsApplied", "Total descuentos aplicados"],
      ["outstandingRaffle", "Rifas pendientes"],
      ["outstandingLoan", "Préstamos pendientes"],
      ["outstandingActivity", "Actividades pendientes"],
      ["outstandingSales", "Ventas pendientes"],
      ["outstandingOther", "Otros pendientes"],
      ["totalPendingPayable", "Total pendiente por pagar"],
      ["finalAmount", "Valor neto a entregar"]
    ];
    const columns = ["Socio", "Participación en liquidación", ...financialColumns.map(([, label]) => label)];
    const rows = preview.items.map((item) => [
      `${item.member.firstName} ${item.member.lastName}`,
      item.liquidationIncluded === false ? "Excluido" : "Incluido",
      ...financialColumns.map(([key]) => Number(item[key]))
    ]);
    const totals = financialColumns.map((_, columnIndex) =>
      rows.reduce((sum, row) => sum + Number(row[columnIndex + 2] || 0), 0)
    );
    const rowsWithTotals = [...rows, ["Totales generales", "", ...totals]];
    if (format === "excel" || format === "xlsx") {
      const buffer = createReportWorkbook({
        title: `Vista previa de liquidación ${preview.vigencia.year}`,
        columns,
        rows: rowsWithTotals,
        generatedAt,
        generatedBy
      });
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="liquidacion-${preview.vigencia.year}-vista-previa.xlsx"`);
      return res.send(buffer);
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="liquidacion-${preview.vigencia.year}-vista-previa.pdf"`);
    const doc = new PDFDocument({ margin: 40, layout: "landscape", size: "A4" });
    doc.pipe(res);
    doc.fontSize(18).font("Helvetica-Bold").text("Vista previa de liquidación", { align: "center" });
    doc.moveDown(0.3).fontSize(11).font("Helvetica").text(`Vigencia ${preview.vigencia.year}`, { align: "center" });
    doc.moveDown();
    const drawValue = (label, value, bold = false) => {
      if (doc.y > doc.page.height - 65) doc.addPage();
      const y = doc.y;
      const left = doc.page.margins.left;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      doc.text(label, left, y, { width: 470 });
      doc.text(formatCopAmount(value), left + 480, y, { width: 115, align: "right" });
      doc.moveDown(0.8);
    };
    preview.items.forEach((item) => {
      if (doc.y > doc.page.height - 90) doc.addPage();
      doc.moveDown(0.5).font("Helvetica-Bold").fontSize(12).text(`${item.member.firstName} ${item.member.lastName}`);
      if (item.liquidationIncluded === false) doc.font("Helvetica").fontSize(9).fillColor("#a00000").text("Participación en liquidación: Excluido").fillColor("#222222");
      financialColumns.forEach(([key, label]) => drawValue(label, item[key], key.startsWith("total") || key === "finalAmount"));
    });
    if (doc.y > doc.page.height - 100) doc.addPage();
    doc.moveDown().font("Helvetica-Bold").fontSize(13).text("Totales generales");
    financialColumns.forEach(([, label], index) => drawValue(label, totals[index], true));
    doc.moveDown();
    doc.font("Helvetica-Bold").fontSize(11).text("Información de Generación");
    doc.font("Helvetica").fontSize(9).text(`Fecha de generación: ${generatedAt}`);
    doc.text(`Usuario que generó el reporte: ${generatedBy}`);
    doc.end();
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.post("/api/liquidaciones/:vigenciaId/reabrir", requirePermission("liquidaciones", "aprobar"), requireAdmin, async (req, res, next) => {
  try {
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500) return res.status(400).json({ error: "Indique un motivo de reapertura entre 5 y 500 caracteres." });
    const result = await prisma.$transaction(async (tx) => {
      const reopened = await reopenSettlement(tx, req.params.vigenciaId);
      await audit(req, "REOPEN_LIQUIDATION", "vigencia", req.params.vigenciaId, {
        reason,
        previousStatus: reopened.vigencia.status,
        newStatus: reopened.status,
        recordCount: reopened.recordCount,
        reopenedAt: new Date().toISOString()
      }, tx);
      return reopened;
    }, { isolationLevel: "Serializable", timeout: 30000 });
    res.json({ status: result.status, message: "Liquidación reabierta. Puede corregir los movimientos y calcularla nuevamente." });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.post("/api/liquidaciones/:vigenciaId/cerrar", requirePermission("liquidaciones", "aprobar"), requireAdmin, async (req, res, next) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const vigencia = await tx.vigencia.findFirst({ where: { id: req.params.vigenciaId, deletedAt: null } });
      if (!vigencia) {
        const error = new Error("Vigencia no encontrada");
        error.status = 404;
        throw error;
      }
      if (vigencia.status === "CERRADA" || (vigencia.status === "LIQUIDADA" && vigencia.closedAt)) {
        const error = new Error("La vigencia ya se encuentra cerrada.");
        error.status = 409;
        throw error;
      }
      if (vigencia.status !== "LIQUIDADA") {
        const error = new Error("No es posible cerrar la vigencia sin una liquidación pendiente de aprobación.");
        error.status = 409;
        throw error;
      }
      const saved = await tx.liquidation.findMany({ where: { vigenciaId: vigencia.id } });
      if (!saved.length) {
        const error = new Error("No existe una liquidación registrada para cerrar.");
        error.status = 409;
        throw error;
      }
      const current = await loadSettlement(tx, vigencia.id, { allowPending: true, calculatedById: req.user.sub });
      assertSettlementMatches(saved, current);
      await saveSettlement(tx, current, req.user.sub, { persistLiquidations: false });
      const totals = {
        memberCount: current.items.length,
        totalSavings: current.totalSavings,
        totalProfit: current.totalProfit,
        totalDiscountsApplied: roundMoney(current.items.reduce((sum, item) => sum + Number(item.totalDiscountsApplied), 0)),
        totalPendingPayable: roundMoney(current.items.reduce((sum, item) => sum + Number(item.totalPendingPayable), 0)),
        totalFinalAmount: roundMoney(current.items.reduce((sum, item) => sum + Number(item.finalAmount), 0))
      };
      await audit(req, "CLOSE_VIGENCIA", "vigencia", vigencia.id, {
        ...totals,
        closedAt: new Date().toISOString(),
        previousStatus: "LIQUIDADA",
        newStatus: "CERRADA"
      }, tx);
      return totals;
    }, { isolationLevel: "Serializable", timeout: 30000 });
    res.json({ status: "CERRADA", totals: result, message: "Vigencia cerrada correctamente." });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

app.get("/api/liquidaciones/:vigenciaId", requirePermission("liquidaciones", "consultar"), async (req, res, next) => {
  try {
    if (req.user.role === "SOCIO" && !req.memberId) return res.status(403).json({ error: "Usuario sin socio vinculado" });
    if (req.user.role === "SOCIO") {
      const member = await prisma.member.findUnique({ where: { id: req.memberId }, select: { role: true } });
      if (member?.role === "ADMINISTRADOR") return res.status(403).json({ error: "No tiene permiso para consultar información financiera de Administradores" });
    }
    const where = {
      vigenciaId: req.params.vigenciaId,
      ...(req.user.role !== "ADMINISTRADOR" ? {
        vigencia: { OR: [
          { status: "CERRADA" },
          { status: "LIQUIDADA", closedAt: { not: null } }
        ] },
        roleSnapshot: { not: "ADMINISTRADOR" },
        member: { role: { not: "ADMINISTRADOR" } },
        ...(req.user.role === "SOCIO" ? { memberId: req.memberId } : {})
      } : {})
    };
    const items = await prisma.liquidation.findMany({ where, include: { member: { select: { id: true, firstName: true, lastName: true } }, vigencia: { select: { id: true, year: true, status: true } } }, orderBy: { member: { lastName: "asc" } } });
    res.json({ items: await applyFieldPermissions(req.user.role, "liquidaciones", items) });
  } catch (error) { next(error); }
});

app.delete("/api/:resource/:id", requireResourcePermission("eliminar"), requireAdmin, async (req, res, next) => {
  try {
    const { resource, id } = req.params;
    const now = new Date();
    const deletedBy = req.user.sub;
    let item;
    switch (resource) {
      case "socios":
        item = await prisma.member.update({ where: { id }, data: { status: "ELIMINADO", deletedAt: now, deletedBy } });
        break;
      case "usuarios":
        if (id === deletedBy) return res.status(400).json({ error: "No puede eliminar su propia cuenta" });
        item = await prisma.$transaction(async (tx) => {
          const targetUser = await tx.user.findUnique({ where: { id }, select: { id: true, role: true } });
          if (!targetUser) { const error = new Error("Usuario no encontrado"); error.status = 404; throw error; }
          if (targetUser.role === "ADMINISTRADOR" && await userIsOnlyActiveRulesContact(id, tx)) {
            const error = new Error("Asigne otro contacto activo con rol Administrador antes de eliminar esta cuenta");
            error.status = 409;
            throw error;
          }
          return tx.user.update({ where: { id }, data: { status: "ELIMINADO", deletedAt: now, deletedBy } });
        }, { isolationLevel: "Serializable" });
        await prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } });
        break;
      case "ahorros":
      case "prestamos":
      case "rifas":
        item = await prisma.$transaction(async (tx) => {
          const model = { ahorros: tx.saving, prestamos: tx.loan, rifas: tx.raffle }[resource];
          const record = await model.findFirst({ where: { id, deletedAt: null }, include: { vigencia: true } });
          if (!record) { const error = new Error("Registro no encontrado"); error.status = 404; throw error; }
          if (record.vigencia.status !== "ABIERTA") {
            const error = new Error("No se puede eliminar un registro de una vigencia que no está abierta"); error.status = 409; throw error;
          }
          return model.update({ where: { id }, data: { deletedAt: now, deletedBy } });
        }, { isolationLevel: "Serializable" });
        break;
      case "actividades":
        item = await prisma.$transaction(async (tx) => {
          const activity = await tx.activity.findFirst({ where: { id, deletedAt: null }, include: { vigencia: true, sales: { select: { id: true }, take: 1 } } });
          if (!activity) { const error = new Error("Actividad no encontrada"); error.status = 404; throw error; }
          await assertActivityOpen(tx, activity);
          if (activity.sales.length) {
            const error = new Error("No se puede eliminar una actividad con ventas o de una vigencia cerrada"); error.status = 409; throw error;
          }
          return tx.activity.update({ where: { id }, data: { deletedAt: now, deletedBy } });
        }, { isolationLevel: "Serializable" });
        break;
      case "vigencias":
        item = await prisma.vigencia.update({ where: { id }, data: { deletedAt: now, deletedBy } });
        break;
      default:
        return res.status(404).json({ error: "Recurso no admite eliminación lógica" });
    }
    await audit(req, "SOFT_DELETE", resource, id, { deletedBy });
    res.json({ id: item.id, deletedAt: now });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.use((error, req, res, _next) => {
  console.error(error);
  if (error.type === "entity.too.large") {
    const message = req.originalUrl.startsWith("/api/reglas")
      ? "El documento PDF supera el límite de 15 MB"
      : "La solicitud supera el tamaño permitido";
    return res.status(413).json({ error: message });
  }
  if (error.type === "entity.parse.failed") return res.status(400).json({ error: "El cuerpo de la solicitud no es válido" });
  if (error.code === "P2034") return res.status(409).json({ error: "El registro cambió durante la operación; actualice la información e inténtelo nuevamente" });
  if (error.code === "P2021" || error.code === "P2022") {
    const missingSchemaItem = String(error.meta?.table || error.meta?.column || "");
    if (/valor_por_socio/i.test(missingSchemaItem)) {
      return res.status(503).json({
        error: "Falta la actualización de rifas por sorteo. Ejecute database/migracion_valor_rifa_por_sorteo.sql y regenere el cliente Prisma."
      });
    }
    if (/producto_actividad/i.test(missingSchemaItem)) {
      return res.status(503).json({
        error: "Falta el catálogo de productos. Ejecute database/migracion_catalogo_productos_actividad.sql y regenere el cliente Prisma."
      });
    }
    if (/venta_actividad|pago_venta_actividad/i.test(missingSchemaItem)) {
      return res.status(503).json({
        error: "La base de datos no tiene el esquema de ventas de actividades. Ejecute database/migracion_ventas_actividades.sql o aplique las migraciones Prisma y reinicie el backend."
      });
    }
    const missingCalendar = error.code === "P2021" || /programa_rifa|rifa_mensual|distribucion_rifa_mensual/i.test(missingSchemaItem);
    const migration = missingCalendar
      ? "database/migracion_rifa_por_socio_y_calendario.sql"
      : "database/migracion_control_cuotas_rifa.sql";
    return res.status(503).json({
      error: `La base de datos aún no tiene el esquema requerido para rifas mensuales. En pgAdmin 4 ejecute ${migration} y reinicie el backend.`
    });
  }
  const status = error.code?.startsWith("P") ? 400 : 500;
  res.status(status).json({ error: status === 400 ? "Datos inválidos o recurso relacionado no válido" : "Error interno del servidor" });
});

cron.schedule("0 2 * * *", () => {
  console.log(`[${new Date().toISOString()}] Revisión diaria de vigencias y préstamos`);
  accrueLoanInterest().catch((error) => console.error("No fue posible acumular los intereses mensuales:", error));
  updateRuleStatuses().catch((error) => console.error("No fue posible actualizar los estados de reglas:", error));
});

app.listen(port, () => console.log(`Ahorro Navideño API listening on http://localhost:${port}`));

const DAY_MS = 24 * 60 * 60 * 1000;
const contactTypes = new Set(["PRINCIPAL", "SECUNDARIO", "TEMPORAL"]);

function utcDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new RangeError("Fecha de vigencia no válida");
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function modificationWindow(startDate, now = new Date()) {
  const startsAt = utcDate(startDate);
  const today = utcDate(now);
  const deadlineAt = startsAt + (30 * DAY_MS);
  return {
    canModify: today < deadlineAt,
    deadline: new Date(deadlineAt - DAY_MS),
    daysRemaining: Math.max(0, Math.ceil((deadlineAt - today) / DAY_MS))
  };
}

export function rulesStatus({ publishedAt, startDate, year }, now = new Date()) {
  if (!publishedAt) return "BORRADOR";
  if (Number(year) < now.getUTCFullYear()) return "HISTORICA";
  const window = modificationWindow(startDate, now);
  if (!window.canModify) return "DEFINITIVA";
  return utcDate(now) < utcDate(startDate) ? "PUBLICADA" : "VIGENTE";
}

export function canPublishRules({ hasPdf, activeContactCount }) {
  return Boolean(hasPdf) && Number.isInteger(activeContactCount) && activeContactCount > 0;
}

export function validateRulesMetadata({ title, description }) {
  const cleanTitle = typeof title === "string" ? title.trim() : "";
  const cleanDescription = typeof description === "string" ? description.trim() : "";
  if (!cleanTitle || cleanTitle.length > 160) throw new RangeError("El título es obligatorio y no puede superar 160 caracteres");
  if (cleanDescription.length > 10000) throw new RangeError("La descripción no puede superar 10.000 caracteres");
  return { title: cleanTitle, description: cleanDescription };
}

export function validateConsultationContact(input) {
  const contactType = String(input.contactType || "");
  if (!contactTypes.has(contactType)) throw new RangeError("Seleccione un tipo de contacto válido");
  const fields = {
    jobTitle: ["el cargo", 120],
    phone: ["el teléfono", 40],
    city: ["la ciudad", 100],
    department: ["el departamento", 100],
    hours: ["el horario de atención", 160]
  };
  const contact = { contactType };
  for (const [field, [label, maxLength]] of Object.entries(fields)) {
    const value = typeof input[field] === "string" ? input[field].trim() : "";
    if (!value || value.length > maxLength) throw new RangeError(`Indique ${label} (máximo ${maxLength} caracteres)`);
    contact[field] = value;
  }
  const observations = typeof input.observations === "string" ? input.observations.trim() : "";
  if (observations.length > 2000) throw new RangeError("Las observaciones no pueden superar 2.000 caracteres");
  contact.observations = observations || null;
  return contact;
}

export function validatePdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) throw new RangeError("Adjunte un documento PDF válido");
  if (buffer.length > 15 * 1024 * 1024) throw new RangeError("El PDF no puede superar 15 MB");
  if (buffer.subarray(0, 5).toString("ascii") !== "%PDF-") throw new RangeError("El archivo no tiene una firma PDF válida");
  if (!buffer.includes(Buffer.from("%%EOF"))) throw new RangeError("El documento PDF está incompleto");
  return buffer;
}

export function normalizePdfFileName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  const safeName = name.replace(/[^\w .()-]/g, "_").slice(0, 180);
  if (!safeName || !safeName.toLocaleLowerCase("en-US").endsWith(".pdf")) {
    throw new RangeError("El nombre del documento debe terminar en .pdf");
  }
  return safeName;
}

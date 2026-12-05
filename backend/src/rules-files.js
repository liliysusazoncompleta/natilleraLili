import { readFile, unlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const defaultStorage = fileURLToPath(new URL("../storage/rules", import.meta.url));

export function rulesStorageDirectory(environment = process.env) {
  const configured = environment.RULES_STORAGE_DIR?.trim();
  return resolve(configured || defaultStorage);
}

export function resolveRulePdfPath(filePath, environment = process.env) {
  const directory = rulesStorageDirectory(environment);
  const candidate = resolve(directory, filePath);
  const relativePath = relative(directory, candidate);
  if (!relativePath || relativePath.startsWith(`..${sep}`) || relativePath === ".." || isAbsolute(relativePath)) {
    throw new RangeError("La ruta del documento no es válida");
  }
  if (dirname(candidate) !== directory || !/^[0-9a-f-]{36}\.pdf$/i.test(relativePath)) {
    throw new RangeError("La ruta del documento no es válida");
  }
  return candidate;
}

export async function removeRulePdf(filePath, environment = process.env) {
  await unlink(resolveRulePdfPath(filePath, environment));
}

export async function readRulePdf(filePath, environment = process.env) {
  return readFile(resolveRulePdfPath(filePath, environment));
}

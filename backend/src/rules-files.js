import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const defaultStorage = fileURLToPath(new URL("../storage/rules", import.meta.url));

export function rulesStorageDirectory(environment = process.env) {
  const configured = environment.RULES_STORAGE_DIR?.trim();
  return resolve(configured || defaultStorage);
}

export async function storeRulePdf(buffer, environment = process.env) {
  const directory = rulesStorageDirectory(environment);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const storageName = `${randomUUID()}.pdf`;
  const filePath = join(directory, storageName);
  await writeFile(filePath, buffer, { flag: "wx", mode: 0o600 });
  return {
    filePath,
    fileSize: buffer.length,
    checksum: createHash("sha256").update(buffer).digest("hex")
  };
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

import test from "node:test";
import assert from "node:assert/strict";
import { getAppContact } from "./app-contact.js";

test("app contact provides the requested defaults and a callable phone link", () => {
  assert.deepEqual(getAppContact({}), {
    ownerName: "Katherine Mosquera Valencia",
    phone: "(+57) 300 750 7597",
    location: "Medellín, Antioquia, Colombia",
    softwareStatus: "Programa registrado",
    tel: "+573007507597",
    telUrl: "tel:+573007507597"
  });
});

test("app contact values can be updated through environment parameters", () => {
  assert.deepEqual(getAppContact({
    APP_OWNER_NAME: "Nombre actualizado",
    APP_OWNER_PHONE: "+1 555 123 4567",
    APP_OWNER_LOCATION: "Bogotá",
    APP_OWNER_STATUS: "Registrado",
    APP_OWNER_TEL: "+15551234567"
  }), {
    ownerName: "Nombre actualizado",
    phone: "+1 555 123 4567",
    location: "Bogotá",
    softwareStatus: "Registrado",
    tel: "+15551234567",
    telUrl: "tel:+15551234567"
  });
});

test("app contact rejects invalid telephone link parameters", () => {
  assert.throws(() => getAppContact({ APP_OWNER_TEL: "javascript:alert(1)" }), /teléfono internacional/);
});

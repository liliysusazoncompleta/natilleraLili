const defaults = {
  ownerName: "Katherine Mosquera Valencia",
  phone: "(+57) 300 750 7597",
  location: "Medellín, Antioquia, Colombia",
  softwareStatus: "Programa registrado",
  tel: "+573007507597"
};

function telLink(value) {
  const normalized = value.replace(/[ ()-]/g, "");
  if (!/^\+\d{7,15}$/.test(normalized)) {
    throw new RangeError("APP_OWNER_TEL debe ser un teléfono internacional con + y entre 7 y 15 dígitos");
  }
  return `tel:${normalized}`;
}

export function getAppContact(environment = process.env) {
  const contact = {
    ownerName: environment.APP_OWNER_NAME?.trim() || defaults.ownerName,
    phone: environment.APP_OWNER_PHONE?.trim() || defaults.phone,
    location: environment.APP_OWNER_LOCATION?.trim() || defaults.location,
    softwareStatus: environment.APP_OWNER_STATUS?.trim() || defaults.softwareStatus,
    tel: environment.APP_OWNER_TEL?.trim() || defaults.tel
  };
  return { ...contact, telUrl: telLink(contact.tel) };
}

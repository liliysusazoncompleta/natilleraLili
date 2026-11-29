import { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, Divider, FormControl, Grid, InputLabel, MenuItem, Paper,
  Select, Stack, TextField, Typography
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import CallIcon from "@mui/icons-material/Call";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DownloadIcon from "@mui/icons-material/Download";
import EmailIcon from "@mui/icons-material/Email";
import PrintIcon from "@mui/icons-material/Print";
import SaveIcon from "@mui/icons-material/Save";
import { api } from "../api";
import { useAuthStore } from "../store";

const emptyContact = {
  userId: "", contactType: "PRINCIPAL", jobTitle: "", phone: "",
  city: "", department: "", hours: "", observations: ""
};

const statusLabels = {
  BORRADOR: "Borrador", PUBLICADA: "Publicada", VIGENTE: "Vigente",
  DEFINITIVA: "Definitiva", HISTORICA: "Histórica"
};

function apiError(error, fallback) {
  return error.response?.data?.error || fallback;
}

function dateLabel(value) {
  if (!value) return "No definida";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No definida";
  return new Intl.DateTimeFormat("es-CO", { dateStyle: "long", timeZone: "UTC" }).format(date);
}

function statusColor(status) {
  if (status === "VIGENTE") return "success";
  if (status === "DEFINITIVA" || status === "HISTORICA") return "default";
  if (status === "BORRADOR") return "warning";
  return "info";
}

function historyDetails(metadata) {
  if (!metadata) return [];
  const labels = {
    title: "Título", description: "Descripción", contactType: "Tipo de contacto",
    jobTitle: "Cargo", phone: "Teléfono", city: "Ciudad", department: "Departamento",
    hours: "Horario", observations: "Observaciones", active: "Estado",
    contentChanged: "Contenido de las reglas"
  };
  const details = [];
  const previous = metadata.previous || {};
  const current = metadata.current || {};
  for (const [field, label] of Object.entries(labels)) {
    if (!(field in current)) continue;
    const before = previous[field];
    const after = current[field];
    if (before === after) continue;
    const display = (value) => field === "active"
      ? (value ? "Activo" : "Inactivo")
      : field === "contentChanged"
        ? (value ? "Actualizado" : "Sin cambios")
      : field === "contactType"
        ? ({ PRINCIPAL: "Principal", SECUNDARIO: "Secundario", TEMPORAL: "Temporal" }[value] || value || "Sin dato")
        : (value || "Sin dato");
    details.push(`${label}: ${previous[field] === undefined ? "" : `${display(before)} → `}${display(after)}`);
  }
  if (metadata.version !== undefined) details.push(`Versión ${metadata.version}`);
  if (metadata.size !== undefined) details.push(`${Math.ceil(metadata.size / 1024)} KB`);
  return details;
}

export default function Rules() {
  const user = useAuthStore((state) => state.user);
  const isAdmin = user?.role === "ADMINISTRADOR";
  const [periods, setPeriods] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [period, setPeriod] = useState(null);
  const [administrators, setAdministrators] = useState([]);
  const [availableTerms, setAvailableTerms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeSeverity, setNoticeSeverity] = useState("success");
  const [refreshKey, setRefreshKey] = useState(0);
  const [newDialog, setNewDialog] = useState(false);
  const [metadataEditing, setMetadataEditing] = useState(false);
  const [metadata, setMetadata] = useState({ title: "", description: "", content: "" });
  const [newRule, setNewRule] = useState({
    vigenciaId: "", title: "", description: "", content: "", contact: { ...emptyContact }
  });
  const [contactDialog, setContactDialog] = useState(null);
  const [contactForm, setContactForm] = useState(emptyContact);
  const [history, setHistory] = useState([]);
  const [pdfUrl, setPdfUrl] = useState("");
  const [activeVersionId, setActiveVersionId] = useState("");
  const pdfFrame = useRef(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    Promise.all([
      api.get("/reglas"),
      isAdmin ? api.get("/reglas/vigencias-disponibles") : Promise.resolve({ data: { items: [] } }),
      isAdmin ? api.get("/reglas/administradores") : Promise.resolve({ data: { items: [] } })
    ]).then(([rulesResponse, termsResponse, adminsResponse]) => {
      if (!active) return;
      const items = rulesResponse.data.items || [];
      setPeriods(items);
      setAvailableTerms(termsResponse.data.items || []);
      setAdministrators(adminsResponse.data.items || []);
      setSelectedId((current) => items.some((item) => item.vigenciaId === current)
        ? current : items[0]?.vigenciaId || "");
    }).catch((loadError) => {
      if (active) setError(apiError(loadError, "No fue posible cargar las reglas."));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [isAdmin, refreshKey]);

  useEffect(() => {
    let active = true;
    setPeriod(null);
    setHistory([]);
    setPdfUrl("");
    setActiveVersionId("");
    if (!selectedId) return undefined;
    Promise.all([
      api.get(`/reglas/${selectedId}`),
      api.get(`/reglas/${selectedId}/historial`),
      isAdmin ? api.get(`/reglas/${selectedId}/contactos`) : Promise.resolve(null)
    ]).then(([ruleResponse, historyResponse, contactsResponse]) => {
      if (!active) return;
      const current = {
        ...ruleResponse.data,
        contacts: contactsResponse?.data.items || ruleResponse.data.contacts
      };
      setPeriod(current);
      setMetadata({ title: current.title, description: current.description || "", content: current.content || "" });
      setHistory(historyResponse.data.items || []);
      setActiveVersionId(current.currentVersion?.id || current.versions?.[current.versions.length - 1]?.id || "");
    }).catch((loadError) => {
      if (active) setError(apiError(loadError, "No fue posible consultar esta vigencia."));
    });
    return () => { active = false; };
  }, [isAdmin, selectedId, refreshKey]);

  useEffect(() => () => {
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  }, [pdfUrl]);

  function refresh() {
    setError("");
    setRefreshKey((key) => key + 1);
  }

  function showNotice(message, severity = "success") {
    setNotice(message);
    setNoticeSeverity(severity);
  }

  function updateContactField(field, value, create = false) {
    if (create) {
      setNewRule((current) => ({ ...current, contact: { ...current.contact, [field]: value } }));
    } else {
      setContactForm((current) => ({ ...current, [field]: value }));
    }
  }

  async function createRules(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post("/reglas", newRule);
      setNewDialog(false);
      setNewRule({ vigenciaId: "", title: "", description: "", content: "", contact: { ...emptyContact } });
      setSelectedId(data.vigenciaId);
      showNotice("Se creó el borrador de reglas y se asignó el contacto principal.");
      setRefreshKey((key) => key + 1);
    } catch (saveError) {
      setError(apiError(saveError, "No fue posible crear el borrador."));
    } finally {
      setBusy(false);
    }
  }

  async function saveMetadata() {
    setBusy(true);
    setError("");
    try {
      await api.patch(`/reglas/${selectedId}`, metadata);
      setMetadataEditing(false);
      showNotice("Se guardó el contenido de las reglas.");
      refresh();
    } catch (saveError) {
      setError(apiError(saveError, "No fue posible guardar los datos."));
    } finally {
      setBusy(false);
    }
  }

  async function saveVersion() {
    setBusy(true);
    setError("");
    try {
      await api.post(`/reglas/${selectedId}/versiones`);
      showNotice("Se guardó una nueva versión de las reglas.");
      refresh();
    } catch (saveError) {
      setError(apiError(saveError, "No fue posible guardar la versión."));
    } finally {
      setBusy(false);
    }
  }

  async function publishRules() {
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post(`/reglas/${selectedId}/publicar`);
      showNotice(data.alreadyPublished ? "Las reglas ya estaban publicadas para los socios." : "Las reglas quedaron publicadas.");
      refresh();
    } catch (publishError) {
      setError(apiError(publishError, "No fue posible publicar las reglas."));
    } finally {
      setBusy(false);
    }
  }

  async function deleteRules() {
    const confirmed = window.confirm(
      `¿Eliminar definitivamente las reglas de ${period.year} (“${period.title}”)? Esta acción eliminará todas las versiones, los contactos y el historial, y no se puede deshacer.`
    );
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      const { data } = await api.delete(`/reglas/${selectedId}`);
      setPdfUrl("");
      setSelectedId("");
      showNotice(data.message || "Se eliminaron las reglas, sus PDF, contactos e historial.", data.cleanupWarning ? "warning" : "success");
      refresh();
    } catch (deleteError) {
      setError(apiError(deleteError, "No fue posible eliminar las reglas."));
    } finally {
      setBusy(false);
    }
  }

  async function showPdf(versionId, download = false) {
    setError("");
    try {
      const { data } = await api.get(`/reglas/${selectedId}/versiones/${versionId}/pdf${download ? "?download=1" : ""}`, {
        responseType: "blob"
      });
      if (download) {
        const url = URL.createObjectURL(data);
        const link = document.createElement("a");
        link.href = url;
        link.download = period?.versions.find((item) => item.id === versionId)?.fileName || "reglas.pdf";
        link.click();
        URL.revokeObjectURL(url);
        return;
      }
      setPdfUrl(URL.createObjectURL(data));
      setActiveVersionId(versionId);
    } catch (pdfError) {
      setError(apiError(pdfError, "No fue posible abrir el PDF."));
    }
  }

  async function downloadWord(version) {
    setError("");
    try {
      const { data } = await api.get(`/reglas/${selectedId}/versiones/${version.id}/word`, { responseType: "blob" });
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = version.fileName.replace(/\.pdf$/i, ".docx");
      link.click();
      URL.revokeObjectURL(url);
    } catch (wordError) {
      setError(apiError(wordError, "No fue posible descargar el documento Word."));
    }
  }

  async function deleteVersion(version) {
    if (!window.confirm(`¿Eliminar la versión ${version.version} (${version.fileName})?`)) return;
    setBusy(true);
    setError("");
    try {
      await api.delete(`/reglas/${selectedId}/versiones/${version.id}`);
      showNotice("Se eliminó la versión seleccionada.");
      refresh();
    } catch (deleteError) {
      setError(apiError(deleteError, "No fue posible eliminar la versión."));
    } finally {
      setBusy(false);
    }
  }

  function openContactDialog(contact = null) {
    setContactDialog(contact || {});
    setContactForm(contact ? {
      userId: contact.userId, contactType: contact.contactType, jobTitle: contact.jobTitle,
      phone: contact.phone, city: contact.city, department: contact.department,
      hours: contact.hours, observations: contact.observations || "", active: contact.active
    } : { ...emptyContact });
  }

  async function saveContact(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (contactDialog?.id) {
        await api.patch(`/reglas/${selectedId}/contactos/${contactDialog.id}`, contactForm);
      } else {
        await api.post(`/reglas/${selectedId}/contactos`, contactForm);
      }
      setContactDialog(null);
      showNotice("Se guardó el contacto para consultas.");
      refresh();
    } catch (contactError) {
      setError(apiError(contactError, "No fue posible guardar el contacto."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleContact(contact) {
    setBusy(true);
    setError("");
    try {
      await api.patch(`/reglas/${selectedId}/contactos/${contact.id}`, { active: !contact.active });
      showNotice(contact.active ? "Se desactivó el contacto." : "Se activó el contacto.");
      refresh();
    } catch (contactError) {
      setError(apiError(contactError, "No fue posible actualizar el contacto."));
    } finally {
      setBusy(false);
    }
  }

  async function copyContact(contact) {
    const value = [
      contact.name, contact.jobTitle, contact.phone, contact.email,
      `${contact.city}, ${contact.department}`, `Horario: ${contact.hours}`
    ].join("\n");
    try {
      await navigator.clipboard.writeText(value);
      showNotice("Se copió la información de contacto.");
    } catch {
      setError("No fue posible copiar la información. Puede seleccionarla y copiarla manualmente.");
    }
  }

  const activeVersion = period?.versions.find((version) => version.id === activeVersionId);
  const currentContactCount = period?.contacts.filter((contact) => contact.active).length || 0;

  return (
    <Box>
      <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ sm: "center" }} spacing={2} sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1">Reglas</Typography>
          <Typography color="text.secondary">Reglamentos anuales, documentos oficiales y contactos para consultas.</Typography>
        </Box>
        {isAdmin && <Button variant="contained" startIcon={<AddIcon />} onClick={() => setNewDialog(true)} disabled={!availableTerms.length}>
          Crear reglas de una vigencia
        </Button>}
      </Stack>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError("")}>{error}</Alert>}
      {notice && <Alert severity={noticeSeverity} sx={{ mb: 2 }} onClose={() => setNotice("")}>{notice}</Alert>}
      {loading && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={20} /><Typography>Cargando reglas...</Typography></Stack>}
      {!loading && isAdmin && !periods.length && !availableTerms.length && (
        <Alert severity="info" sx={{ mb: 2 }}>No hay vigencias disponibles para crear reglas.</Alert>
      )}
      {!loading && periods.length > 0 && (
        <FormControl fullWidth sx={{ mb: 3 }}>
          <InputLabel id="rules-period-label">Vigencia</InputLabel>
          <Select labelId="rules-period-label" value={selectedId} label="Vigencia" onChange={(event) => {
            setNotice("");
            setSelectedId(event.target.value);
          }}>
            {periods.map((item) => <MenuItem key={item.vigenciaId} value={item.vigenciaId}>{item.year} · {item.title}</MenuItem>)}
          </Select>
        </FormControl>
      )}
      {!loading && !periods.length && !isAdmin && <Alert severity="info">Aún no hay reglas publicadas para consultar.</Alert>}
      {period && (
        <Stack spacing={2}>
          <Card variant="outlined">
            <CardContent>
              <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" spacing={2}>
                <Box sx={{ flex: 1 }}>
                  {metadataEditing ? (
                    <Stack spacing={2}>
                      <TextField label="Título de la vigencia" value={metadata.title} onChange={(event) => setMetadata({ ...metadata, title: event.target.value })} inputProps={{ maxLength: 160 }} />
                      <TextField label="Descripción general" value={metadata.description} onChange={(event) => setMetadata({ ...metadata, description: event.target.value })} multiline minRows={2} inputProps={{ maxLength: 10000 }} />
                      <TextField required label="Contenido de las reglas" value={metadata.content} onChange={(event) => setMetadata({ ...metadata, content: event.target.value })} multiline minRows={10} inputProps={{ maxLength: 100000 }} />
                    </Stack>
                  ) : (
                    <>
                      <Typography variant="h5" component="h2">{period.title} · {period.year}</Typography>
                      <Typography sx={{ mt: 1, whiteSpace: "pre-wrap" }}>{period.description || "Sin descripción general."}</Typography>
                      <Typography variant="subtitle1" fontWeight={700} sx={{ mt: 2 }}>Reglas</Typography>
                      <Typography sx={{ mt: 0.5, whiteSpace: "pre-wrap" }}>{period.content || "El contenido de estas reglas aún no está disponible."}</Typography>
                    </>
                  )}
                  <Stack direction="row" spacing={1} flexWrap="wrap" sx={{ mt: 2, gap: 1 }}>
                    <Chip color={statusColor(period.status)} label={statusLabels[period.status] || period.status} />
                    <Chip variant="outlined" label={`Publicación: ${dateLabel(period.publishedAt)}`} />
                    <Chip variant="outlined" label={`Inicio: ${dateLabel(period.startDate)}`} />
                    <Chip variant="outlined" label={`Límite de cambios: ${dateLabel(period.modificationDeadline)}`} />
                  </Stack>
                  {isAdmin && <Typography variant="body2" color={period.canModify ? "success.main" : "text.secondary"} sx={{ mt: 1 }}>
                    {period.canModify ? `Quedan ${period.daysRemaining} día(s) para modificar las reglas.` : "El período de modificación terminó; el documento oficial solo puede consultarse y descargarse."}
                  </Typography>}
                </Box>
                {isAdmin && (
                  <Stack direction={{ xs: "row", sm: "column" }} spacing={1} alignItems="flex-start">
                    {metadataEditing ? (
                      <>
                        <Button variant="contained" disabled={busy || !metadata.content.trim()} onClick={saveMetadata}>Guardar</Button>
                        <Button onClick={() => { setMetadataEditing(false); setMetadata({ title: period.title, description: period.description || "", content: period.content || "" }); }}>Cancelar</Button>
                      </>
                    ) : (
                      <>
                        {period.canModify && <Button onClick={() => setMetadataEditing(true)}>Editar reglas</Button>}
                        <Button color="error" onClick={deleteRules} disabled={busy}>Eliminar regla</Button>
                      </>
                    )}
                  </Stack>
                )}
              </Stack>
            </CardContent>
          </Card>

          <Grid container spacing={2}>
            <Grid size={{ xs: 12, lg: 7 }}>
              <Card variant="outlined">
                <CardContent>
                  <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
                    <Typography variant="h6" component="h2">Documento oficial</Typography>
                    {isAdmin && period.canModify && <Button startIcon={<SaveIcon />} onClick={saveVersion} disabled={busy || !period.content?.trim()}>Guardar versión</Button>}
                  </Stack>
                  {!period.versions.length && <Alert severity="info" sx={{ mt: 2 }}>Aún no hay versiones generadas. El PDF y el Word se crearán desde el contenido de las reglas.</Alert>}
                  {!!period.versions.length && (
                    <Stack spacing={1} sx={{ mt: 2 }}>
                      {period.versions.map((version) => (
                        <Paper key={version.id} variant="outlined" sx={{ p: 1.5 }}>
                          <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ sm: "center" }} spacing={1}>
                            <Box>
                              <Typography fontWeight={700}>Versión {version.version} · {version.fileName}</Typography>
                              <Typography variant="body2" color="text.secondary">
                                {version.status === "BORRADOR" ? "Borrador" : `Publicada: ${dateLabel(version.publishedAt)}`}
                                {version.fileSize ? ` · ${Math.ceil(version.fileSize / 1024)} KB` : " · Documento generado desde el contenido"}
                              </Typography>
                            </Box>
                            <Stack direction="row" flexWrap="wrap">
                              <Button size="small" onClick={() => showPdf(version.id)}>Ver PDF</Button>
                              <Button size="small" startIcon={<DownloadIcon />} onClick={() => showPdf(version.id, true)}>PDF</Button>
                              {!!version.content?.trim() && <Button size="small" startIcon={<DownloadIcon />} onClick={() => downloadWord(version)}>Word</Button>}
                              {isAdmin && period.canModify && (
                                <Button size="small" color="error" onClick={() => deleteVersion(version)}>Eliminar</Button>
                              )}
                            </Stack>
                          </Stack>
                        </Paper>
                      ))}
                    </Stack>
                  )}
                  {isAdmin && (
                    <Button variant="contained" sx={{ mt: 2 }} disabled={busy || (!period.content?.trim() && !period.versions.length) || !currentContactCount} onClick={publishRules}>
                      {period.publishedAt ? "Publicar / verificar publicación" : "Publicar reglas"}
                    </Button>
                  )}
                  {isAdmin && (!period.content?.trim() || !currentContactCount) && (
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                      La publicación requiere contenido de reglas y un contacto activo con rol Administrador. Al vencer el plazo de 30 días se publicará automáticamente cuando se cumplan ambos requisitos.
                    </Typography>
                  )}
                  {isAdmin && !period.publishedAt && period.content?.trim() && currentContactCount > 0 && (
                    <Alert severity="info" sx={{ mt: 1 }}>
                      Este borrador se publicará automáticamente al vencer el plazo de modificación. También puedes publicarlo manualmente.
                    </Alert>
                  )}
                  {isAdmin && period.content?.trim() && !currentContactCount && (
                    <Alert severity="warning" sx={{ mt: 1 }}>No se publicará automáticamente hasta asignar un contacto activo con rol Administrador.</Alert>
                  )}
                  {activeVersion && (
                    <Box sx={{ mt: 2 }}>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                        <Typography variant="subtitle2">Vista previa · versión {activeVersion.version}</Typography>
                        <Button size="small" startIcon={<PrintIcon />} onClick={() => pdfFrame.current?.contentWindow?.print()} disabled={!pdfUrl}>Imprimir</Button>
                      </Stack>
                      {pdfUrl && <Box component="iframe" ref={pdfFrame} title={`PDF de reglas, versión ${activeVersion.version}`} src={pdfUrl} sx={{ width: "100%", height: 560, border: 1, borderColor: "divider", borderRadius: 1 }} />}
                    </Box>
                  )}
                </CardContent>
              </Card>
            </Grid>
            <Grid size={{ xs: 12, lg: 5 }}>
              <Card variant="outlined">
                <CardContent>
                  <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1} sx={{ mb: 1 }}>
                    <Typography variant="h6" component="h2">¿Tiene dudas sobre estas reglas?</Typography>
                    {isAdmin && <Button size="small" startIcon={<AddIcon />} onClick={() => openContactDialog()}>Agregar</Button>}
                  </Stack>
                  {period.contacts.filter((contact) => isAdmin || contact.active).map((contact) => (
                    <Paper key={contact.id} variant="outlined" sx={{ p: 1.5, mb: 1.5 }}>
                      <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
                        <Box>
                          <Typography fontWeight={700}>{contact.name}</Typography>
                          <Typography variant="body2">{contact.jobTitle} · {contact.contactType.toLowerCase()}</Typography>
                        </Box>
                        {isAdmin && <Button size="small" onClick={() => openContactDialog(contact)}>Editar</Button>}
                      </Stack>
                      <Typography variant="body2" sx={{ mt: 1 }}>{contact.phone}</Typography>
                      <Typography variant="body2">{contact.email}</Typography>
                      <Typography variant="body2">{contact.city}, {contact.department}</Typography>
                      <Typography variant="body2">Horario: {contact.hours}</Typography>
                      {contact.observations && <Typography variant="body2" sx={{ mt: 0.5 }}>{contact.observations}</Typography>}
                      {!contact.active && isAdmin && <Chip size="small" label="Inactivo" sx={{ mt: 1 }} />}
                      <Stack direction="row" flexWrap="wrap" sx={{ mt: 1 }}>
                        <Button size="small" component="a" href={`tel:${contact.phone.replace(/[^\d+]/g, "")}`} startIcon={<CallIcon />}>Llamar</Button>
                        <Button size="small" component="a" href={`mailto:${contact.email}`} startIcon={<EmailIcon />}>Enviar correo</Button>
                        <Button size="small" onClick={() => copyContact(contact)} startIcon={<ContentCopyIcon />}>Copiar</Button>
                        {isAdmin && <Button size="small" color={contact.active ? "error" : "success"} onClick={() => toggleContact(contact)} disabled={busy}>
                          {contact.active ? "Desactivar" : "Activar"}
                        </Button>}
                      </Stack>
                    </Paper>
                  ))}
                  {!period.contacts.some((contact) => isAdmin || contact.active) && (
                    <Alert severity="warning">No hay contactos activos disponibles.</Alert>
                  )}
                </CardContent>
              </Card>
            </Grid>
          </Grid>

          <Card variant="outlined">
            <CardContent>
              <Typography variant="h6" component="h2" sx={{ mb: 1 }}>Historial de modificaciones</Typography>
              {!history.length && <Typography color="text.secondary">Aún no hay cambios registrados.</Typography>}
              <Stack divider={<Divider flexItem />} spacing={1}>
                {history.map((item) => (
                  <Box key={item.id} sx={{ py: 0.5 }}>
                    <Typography fontWeight={600}>{item.summary}</Typography>
                    <Typography variant="body2" color="text.secondary">{dateLabel(item.createdAt)} · {item.actorName}</Typography>
                    {historyDetails(item.metadata).map((detail) => (
                      <Typography key={detail} variant="body2" color="text.secondary">{detail}</Typography>
                    ))}
                    {item.metadata?.fileName && (
                      <Typography variant="body2" color="text.secondary">
                        {item.metadata.fileName}{item.metadata.checksum ? ` · SHA-256 ${item.metadata.checksum}` : ""}
                      </Typography>
                    )}
                  </Box>
                ))}
              </Stack>
            </CardContent>
          </Card>
        </Stack>
      )}

      <Dialog open={newDialog} onClose={() => setNewDialog(false)} fullWidth maxWidth="md">
        <Box component="form" onSubmit={createRules}>
          <DialogTitle>Crear reglas de una vigencia</DialogTitle>
          <DialogContent>
            <Stack spacing={2} sx={{ pt: 1 }}>
              <FormControl fullWidth required>
                <InputLabel id="new-rules-term-label">Vigencia</InputLabel>
                <Select labelId="new-rules-term-label" value={newRule.vigenciaId} label="Vigencia" onChange={(event) => setNewRule({ ...newRule, vigenciaId: event.target.value })}>
                  {availableTerms.map((term) => <MenuItem key={term.id} value={term.id}>{term.year} · inicio {dateLabel(term.startDate)}</MenuItem>)}
                </Select>
              </FormControl>
              <TextField required label="Título de la vigencia" value={newRule.title} onChange={(event) => setNewRule({ ...newRule, title: event.target.value })} inputProps={{ maxLength: 160 }} />
              <TextField label="Descripción general" value={newRule.description} onChange={(event) => setNewRule({ ...newRule, description: event.target.value })} multiline minRows={2} inputProps={{ maxLength: 10000 }} />
              <TextField required label="Contenido de las reglas" value={newRule.content} onChange={(event) => setNewRule({ ...newRule, content: event.target.value })} multiline minRows={10} inputProps={{ maxLength: 100000 }} />
              <Typography variant="subtitle1" fontWeight={700}>Contacto principal para consultas</Typography>
              <ContactFields
                form={newRule.contact}
                administrators={administrators}
                onChange={(field, value) => updateContactField(field, value, true)}
              />
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setNewDialog(false)}>Cancelar</Button>
            <Button type="submit" variant="contained" disabled={busy || !newRule.vigenciaId || !newRule.contact.userId || !newRule.content.trim()}>
              Crear borrador
            </Button>
          </DialogActions>
        </Box>
      </Dialog>

      <Dialog open={Boolean(contactDialog)} onClose={() => setContactDialog(null)} fullWidth maxWidth="md">
        <Box component="form" onSubmit={saveContact}>
          <DialogTitle>{contactDialog?.id ? "Editar contacto" : "Agregar contacto para consultas"}</DialogTitle>
          <DialogContent>
            <ContactFields form={contactForm} administrators={administrators} onChange={updateContactField} includeActive={Boolean(contactDialog?.id)} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setContactDialog(null)}>Cancelar</Button>
            <Button type="submit" variant="contained" disabled={busy}>Guardar contacto</Button>
          </DialogActions>
        </Box>
      </Dialog>
    </Box>
  );
}

function ContactFields({ form, administrators, onChange, includeActive = false }) {
  return (
    <Grid container spacing={2} sx={{ pt: 1 }}>
      <Grid size={{ xs: 12, sm: 6 }}>
        <FormControl fullWidth required>
          <InputLabel id="rules-contact-user-label">Administrador responsable</InputLabel>
          <Select labelId="rules-contact-user-label" value={form.userId || ""} label="Administrador responsable" onChange={(event) => onChange("userId", event.target.value)}>
            {administrators.map((administrator) => (
              <MenuItem key={administrator.id} value={administrator.id}>
                {`${administrator.firstName} ${administrator.lastName}`.trim()} · {administrator.email}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Grid>
      <Grid size={{ xs: 12, sm: 6 }}>
        <FormControl fullWidth required>
          <InputLabel id="rules-contact-type-label">Tipo de contacto</InputLabel>
          <Select labelId="rules-contact-type-label" value={form.contactType || "PRINCIPAL"} label="Tipo de contacto" onChange={(event) => onChange("contactType", event.target.value)}>
            <MenuItem value="PRINCIPAL">Principal</MenuItem>
            <MenuItem value="SECUNDARIO">Secundario</MenuItem>
            <MenuItem value="TEMPORAL">Temporal</MenuItem>
          </Select>
        </FormControl>
      </Grid>
      <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Cargo o rol" value={form.jobTitle || ""} onChange={(event) => onChange("jobTitle", event.target.value)} /></Grid>
      <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Número de teléfono" value={form.phone || ""} onChange={(event) => onChange("phone", event.target.value)} /></Grid>
      <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Ciudad" value={form.city || ""} onChange={(event) => onChange("city", event.target.value)} /></Grid>
      <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Departamento" value={form.department || ""} onChange={(event) => onChange("department", event.target.value)} /></Grid>
      <Grid size={{ xs: 12 }}><TextField fullWidth required label="Horario de atención" value={form.hours || ""} onChange={(event) => onChange("hours", event.target.value)} /></Grid>
      <Grid size={{ xs: 12 }}><TextField fullWidth label="Observaciones" value={form.observations || ""} onChange={(event) => onChange("observations", event.target.value)} multiline minRows={2} inputProps={{ maxLength: 2000 }} /></Grid>
      {includeActive && (
        <Grid size={{ xs: 12 }}>
          <FormControl fullWidth>
            <InputLabel id="rules-contact-active-label">Estado</InputLabel>
            <Select labelId="rules-contact-active-label" value={form.active ? "ACTIVO" : "INACTIVO"} label="Estado" onChange={(event) => onChange("active", event.target.value === "ACTIVO")}>
              <MenuItem value="ACTIVO">Activo</MenuItem>
              <MenuItem value="INACTIVO">Inactivo</MenuItem>
            </Select>
          </FormControl>
        </Grid>
      )}
    </Grid>
  );
}

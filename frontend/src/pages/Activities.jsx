import { useEffect, useMemo, useState } from "react";
import {
  Alert, Autocomplete, Box, Button, Card, Checkbox, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, MenuItem, Table, TableBody, TableCell, TableHead,
  TableRow, TextField, Typography, FormControlLabel, Tooltip, IconButton
} from "@mui/material";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import { api } from "../api";
import { useAuthStore } from "../store";
import { dateInputValue, formatDateValue, todayDateInputValue } from "../localization";
import FilterBar from "../components/FilterBar";
import ActivitySales from "../components/ActivitySales";

const currency = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 });
const financialAmount = (value) => value == null || !Number.isFinite(Number(value)) ? "—" : currency.format(Number(value));
const shownFinancialTotal = (items, field) => {
  if (items.some((item) => item.financialSummary?.[field] == null || !Number.isFinite(Number(item.financialSummary[field])))) return null;
  return items.reduce((total, item) => total + Math.round(Number(item.financialSummary[field]) * 100), 0) / 100;
};
const displayName = (member) => [member?.firstName, member?.lastName].filter(Boolean).join(" ") || "—";
const financialHelp = {
  income: "Ingreso directo registrado por el administrador para esta actividad, sin incluir las ventas. Actualmente es editable y no se calcula a partir de los participantes.",
  costs: "Gastos directos registrados por el administrador para esta actividad, sin incluir los costos de los productos vendidos. Actualmente se edita como un importe global.",
  activity: "Ganancia calculada automáticamente: ingresos registrados de la actividad menos sus gastos registrados, sin incluir ventas.",
  sales: "Ganancia calculada automáticamente: ingresos de ventas menos costos de los productos vendidos en esta actividad.",
  total: "Ganancia calculada automáticamente: ganancia de la actividad más ganancia de ventas. Puede ser negativa si los costos superan los ingresos.",
  pending: "Cuenta por cobrar calculada automáticamente: saldos pendientes de participantes más saldos pendientes de ventas. No se suma nuevamente a la ganancia."
};
function FinancialHeading({ label, help }) {
  return <>{label} <Tooltip title={help}><IconButton size="small" aria-label={`Ayuda: ${label}`}><HelpOutlineIcon fontSize="inherit" /></IconButton></Tooltip></>;
}
const emptyActivity = () => ({
  name: "", description: "", date: todayDateInputValue(),
  income: "0", costs: "0", participantCost: "0", vigenciaId: ""
});

export default function Activities() {
  const user = useAuthStore((state) => state.user);
  const isAdmin = user?.role === "ADMINISTRADOR";
  const [items, setItems] = useState([]);
  const [vigencias, setVigencias] = useState([]);
  const [members, setMembers] = useState([]);
  const [filters, setFilters] = useState({ search: "", vigenciaId: "", date: "" });
  const [form, setForm] = useState(emptyActivity);
  const [selectedActivityId, setSelectedActivityId] = useState("");
  const [participantIds, setParticipantIds] = useState([]);
  const [paymentTarget, setPaymentTarget] = useState(null);
  const [paymentForm, setPaymentForm] = useState({ amount: "", observations: "" });
  const [editingParticipantPayment, setEditingParticipantPayment] = useState(null);
  const [activityDialogOpen, setActivityDialogOpen] = useState(false);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeValidation, setCloseValidation] = useState(null);
  const [closeConfirmation, setCloseConfirmation] = useState(false);
  const [closeObservations, setCloseObservations] = useState("");
  const [reopenActivity, setReopenActivity] = useState(null);
  const [reopenReason, setReopenReason] = useState("");
  const [participantsDialogOpen, setParticipantsDialogOpen] = useState(false);
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  const [salesActivity, setSalesActivity] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selectedActivity = items.find((item) => item.id === selectedActivityId) || null;
  const selectedParticipants = useMemo(
    () => selectedActivity?.participants || [],
    [selectedActivity]
  );
  const currentTarget = selectedParticipants.find((item) => item.memberId === paymentTarget?.memberId) || paymentTarget;
  const canRegisterPayment = isAdmin && !selectedActivity?.closedAt && Number(currentTarget?.balance) > 0;
  const canEditParticipantPayments = isAdmin && !selectedActivity?.closedAt && selectedActivity?.vigencia?.status === "ABIERTA";
  const vigenciaOptions = useMemo(() => vigencias.map((item) => ({
    value: item.id,
    label: String(item.year)
  })), [vigencias]);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
      params.pageSize = 100;
      const { data } = await api.get("/actividades", { params });
      setItems(data.items || []);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible cargar las actividades");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(load, 250);
    return () => window.clearTimeout(timer);
  }, [JSON.stringify(filters)]);

  useEffect(() => {
    if (!isAdmin) return;
    api.get("/vigencias", { params: { pageSize: 100 } })
      .then(({ data }) => {
        const options = data.items || [];
        setVigencias(options);
        const openVigenciaId = options.find((item) => item.status === "ABIERTA")?.id || "";
        setForm((current) => ({ ...current, vigenciaId: current.vigenciaId || openVigenciaId }));
      })
      .catch((err) => setError(err.response?.data?.error || "No fue posible cargar las vigencias"));
  }, [isAdmin]);

  function openCreate() {
    setForm({
      ...emptyActivity(),
      vigenciaId: vigencias.find((item) => item.status === "ABIERTA")?.id || ""
    });
    setSelectedActivityId("");
    setActivityDialogOpen(true);
    setError("");
  }

  function openEdit(activity) {
    setForm({
      name: activity.name || "",
      description: activity.description || "",
      date: activity.date ? new Date(activity.date).toISOString().slice(0, 10) : "",
      income: String(activity.income ?? 0),
      costs: String(activity.costs ?? 0),
      participantCost: String(activity.participantCost ?? 0),
      vigenciaId: activity.vigenciaId
    });
    setSelectedActivityId(activity.id);
    setActivityDialogOpen(true);
    setError("");
  }

  async function saveActivity(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = {
        ...form,
        income: Number(form.income),
        costs: Number(form.costs),
        participantCost: Number(form.participantCost)
      };
      if (selectedActivityId) {
        delete payload.vigenciaId;
        await api.patch(`/actividades/${selectedActivityId}`, payload);
        setNotice("Actividad modificada correctamente.");
      } else {
        await api.post("/actividades", payload);
        setNotice("Actividad registrada correctamente.");
      }
      setActivityDialogOpen(false);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible guardar la actividad");
    } finally {
      setSaving(false);
    }
  }

  async function openParticipants(activity) {
    setSaving(true);
    setError("");
    try {
      const membersInVigencia = [];
      let page = 1;
      let total = 0;
      do {
        const { data } = await api.get("/socios", {
          params: { vigenciaId: activity.vigenciaId, status: "ACTIVO", page, pageSize: 100 }
        });
        membersInVigencia.push(...(data.items || []));
        total = data.total || 0;
        page += 1;
      } while (membersInVigencia.length < total);
      setMembers(membersInVigencia);
      setSelectedActivityId(activity.id);
      setParticipantIds(activity.participants.map((participant) => participant.memberId));
      setParticipantsDialogOpen(true);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible cargar los socios de la vigencia");
    } finally {
      setSaving(false);
    }
  }

  async function saveParticipants(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.put(`/actividades/${selectedActivityId}/participantes`, { memberIds: participantIds });
      setNotice("Participantes de la actividad actualizados.");
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible actualizar los participantes");
    } finally {
      setSaving(false);
    }
  }

  function openPayment(participant) {
    setPaymentTarget(participant);
    setEditingParticipantPayment(null);
    setPaymentForm({ amount: "", observations: "" });
    setPaymentDialogOpen(true);
  }

  function editParticipantPayment(participant, payment) {
    setPaymentTarget(participant);
    setEditingParticipantPayment(payment);
    setPaymentForm({
      amount: String(payment.amount),
      paidAt: dateInputValue(payment.paidAt, "America/Bogota"),
      observations: payment.observations || ""
    });
    setPaymentDialogOpen(true);
  }

  async function removeParticipantPayment(participant, payment) {
    if (!selectedActivity || !window.confirm(`¿Eliminar este abono de ${currency.format(Number(payment.amount))} de ${displayName(participant.member)}? El saldo pendiente aumentará.`)) return;
    setError("");
    setSaving(true);
    try {
      await api.delete(`/actividades/${selectedActivity.id}/participantes/${participant.memberId}/abonos/${payment.id}`);
      if (editingParticipantPayment?.id === payment.id) setEditingParticipantPayment(null);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible eliminar el abono");
    } finally {
      setSaving(false);
    }
  }

  async function savePayment(event) {
    event.preventDefault();
    if (!selectedActivity || !paymentTarget) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if (editingParticipantPayment) {
        await api.patch(
          `/actividades/${selectedActivity.id}/participantes/${paymentTarget.memberId}/abonos/${editingParticipantPayment.id}`,
          { amount: Number(paymentForm.amount), paidAt: paymentForm.paidAt, observations: paymentForm.observations }
        );
        setEditingParticipantPayment(null);
        setPaymentForm({ amount: "", observations: "" });
        setNotice(`Se modificó el abono de ${displayName(paymentTarget.member)}.`);
      } else {
        await api.post(
          `/actividades/${selectedActivity.id}/participantes/${paymentTarget.memberId}/abonos`,
          { amount: Number(paymentForm.amount), observations: paymentForm.observations }
        );
        setPaymentDialogOpen(false);
        setNotice(`Abono registrado para ${displayName(paymentTarget.member)}.`);
      }
      await load();
    } catch (err) {
      setError(err.response?.data?.error || (editingParticipantPayment ? "No fue posible modificar el abono" : "No fue posible registrar el abono"));
    } finally {
      setSaving(false);
    }
  }

  async function removeActivity(activity) {
    if (!window.confirm(`¿Eliminar la actividad "${activity.name}"?`)) return;
    setError("");
    try {
      await api.delete(`/actividades/${activity.id}`);
      setNotice("Actividad eliminada.");
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible eliminar la actividad");
    }
  }

  async function openActivityClosure(activity) {
    setSaving(true);
    setError("");
    setCloseConfirmation(false);
    setCloseObservations("");
    try {
      const { data } = await api.get(`/actividades/${activity.id}/cierre/validar`);
      setSelectedActivityId(activity.id);
      setCloseValidation(data);
      setCloseDialogOpen(true);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible validar el cierre de la actividad");
    } finally {
      setSaving(false);
    }
  }

  async function confirmActivityClosure() {
    if (!selectedActivity || !closeValidation?.canClose || !closeConfirmation) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.post(`/actividades/${selectedActivity.id}/cerrar`, {
        observations: closeObservations,
        confirmOperationalCompleteness: closeConfirmation
      });
      setCloseDialogOpen(false);
      setNotice(`Actividad "${selectedActivity.name}" cerrada y registrada en auditoría.`);
      await load();
    } catch (err) {
      if (err.response?.data?.closure) setCloseValidation(err.response.data.closure);
      setError(err.response?.data?.error || "No fue posible cerrar la actividad");
    } finally {
      setSaving(false);
    }
  }

  async function confirmActivityReopen(event) {
    event.preventDefault();
    if (!reopenActivity || reopenReason.trim().length < 5) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.post(`/actividades/${reopenActivity.id}/reabrir`, { reason: reopenReason.trim() });
      setNotice(`Actividad "${reopenActivity.name}" reabierta. La reapertura quedó registrada en auditoría.`);
      setReopenActivity(null);
      setReopenReason("");
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible reabrir la actividad");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Box>
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 3, gap: 2 }}>
        <Typography variant="h4">Actividades</Typography>
        {isAdmin && <Button variant="contained" onClick={openCreate}>Registrar actividad</Button>}
      </Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
      <FilterBar
        filters={[
          { name: "search", label: "Buscar actividad" },
          ...(isAdmin ? [{ name: "vigenciaId", label: "Vigencia", options: vigenciaOptions }] : []),
          { name: "date", label: "Fecha", type: "date" }
        ]}
        value={filters}
        onChange={(name, value) => setFilters((current) => ({ ...current, [name]: value }))}
        onClear={() => setFilters({ search: "", vigenciaId: "", date: "" })}
      />

      {loading ? <CircularProgress /> : (
        <Card sx={{ overflowX: "auto" }}>
          {items.length ? (
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>Nombre</TableCell>
                  <TableCell>Descripción</TableCell>
                  <TableCell>Fecha</TableCell>
                  <TableCell><FinancialHeading label="Ingresos actividad" help={financialHelp.income} /></TableCell>
                  <TableCell><FinancialHeading label="Gastos actividad" help={financialHelp.costs} /></TableCell>
                  {isAdmin && <TableCell><FinancialHeading label="Ganancia actividad" help={financialHelp.activity} /></TableCell>}
                  {isAdmin && <TableCell><FinancialHeading label="Ganancia ventas" help={financialHelp.sales} /></TableCell>}
                  {isAdmin && <TableCell><FinancialHeading label="Ganancia total" help={financialHelp.total} /></TableCell>}
                  {isAdmin && <TableCell><FinancialHeading label="Total adeudado" help={financialHelp.pending} /></TableCell>}
                  <TableCell>Estado</TableCell>
                  <TableCell>Valor por participante</TableCell>
                  <TableCell>Participantes</TableCell>
                  <TableCell>Acciones</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map((activity) => (
                  <TableRow key={activity.id}>
                    <TableCell>{activity.name}</TableCell>
                    <TableCell>{activity.description || "—"}</TableCell>
                    <TableCell>{formatDateValue(activity.date, { dateOnly: true })}</TableCell>
                    <TableCell>{activity.income !== undefined ? currency.format(Number(activity.income)) : "—"}</TableCell>
                    <TableCell>{activity.costs !== undefined ? currency.format(Number(activity.costs)) : "—"}</TableCell>
                    {isAdmin && <TableCell>{financialAmount(activity.financialSummary?.activityGain)}</TableCell>}
                    {isAdmin && <TableCell>{financialAmount(activity.financialSummary?.salesGain)}</TableCell>}
                    {isAdmin && <TableCell>{financialAmount(activity.financialSummary?.gain)}</TableCell>}
                    {isAdmin && <TableCell>
                      {financialAmount(activity.financialSummary?.totalPending)}
                      {activity.financialSummary?.participantsPending != null && activity.financialSummary?.salesPending != null && (
                        <Typography variant="caption" display="block" color="text.secondary">
                          Participantes: {financialAmount(activity.financialSummary.participantsPending)} · Ventas: {financialAmount(activity.financialSummary.salesPending)}
                        </Typography>
                      )}
                    </TableCell>}
                    <TableCell>{activity.closedAt ? "Cerrada" : "Abierta"}</TableCell>
                    <TableCell>{activity.participantCost !== undefined ? currency.format(Number(activity.participantCost)) : "—"}</TableCell>
                    <TableCell>{activity.participants?.length ?? 0}</TableCell>
                    <TableCell sx={{ minWidth: 250 }}>
                      <Button size="small" onClick={() => openParticipants(activity)}>
                        {isAdmin && !activity.closedAt ? "Registrar participantes" : "Ver participantes"}
                      </Button>
                      <Button size="small" onClick={() => setSalesActivity(activity)}>Ventas</Button>
                      {isAdmin && !activity.closedAt && (
                        <>
                          <Button size="small" onClick={() => openEdit(activity)}>Modificar</Button>
                          <Button size="small" color="error" onClick={() => removeActivity(activity)}>Eliminar</Button>
                          <Button size="small" color="warning" onClick={() => openActivityClosure(activity)}>Cerrar Actividad</Button>
                        </>
                      )}
                      {isAdmin && activity.closedAt && activity.vigencia?.status === "ABIERTA" && (
                        <Button size="small" color="warning" onClick={() => {
                          setError("");
                          setReopenReason("");
                          setReopenActivity(activity);
                        }}>Reabrir actividad</Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {isAdmin && <TableRow sx={{ "& td": { fontWeight: 700, borderTop: 2 } }}>
                  <TableCell colSpan={5}>Total de actividades mostradas</TableCell>
                  <TableCell>{financialAmount(shownFinancialTotal(items, "activityGain"))}</TableCell>
                  <TableCell>{financialAmount(shownFinancialTotal(items, "salesGain"))}</TableCell>
                  <TableCell>{financialAmount(shownFinancialTotal(items, "gain"))}</TableCell>
                  <TableCell>{financialAmount(shownFinancialTotal(items, "totalPending"))}</TableCell>
                  <TableCell colSpan={4} />
                </TableRow>}
              </TableBody>
            </Table>
          ) : <Typography sx={{ p: 3 }} color="text.secondary">No hay actividades disponibles.</Typography>}
        </Card>
      )}

      <Dialog open={activityDialogOpen} onClose={() => !saving && setActivityDialogOpen(false)} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={saveActivity}>
          <DialogTitle>{selectedActivityId ? "Modificar actividad" : "Registrar actividad"}</DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            <TextField required label="Nombre" value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />
            <TextField label="Descripción" value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} />
            <TextField required type="date" label="Fecha" value={form.date} InputLabelProps={{ shrink: true }} onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))} />
            <TextField required type="number" label="Ingresos de la actividad" helperText="Importe directo editable; no incluye ventas." inputProps={{ min: 0, step: "0.01" }} value={form.income} onChange={(event) => setForm((current) => ({ ...current, income: event.target.value }))} />
            <TextField required type="number" label="Gastos de la actividad" helperText="Importe global editable; no incluye costos de productos vendidos." inputProps={{ min: 0, step: "0.01" }} value={form.costs} onChange={(event) => setForm((current) => ({ ...current, costs: event.target.value }))} />
            <TextField required type="number" label="Valor que debe pagar cada participante" inputProps={{ min: 0, step: "0.01" }} value={form.participantCost} onChange={(event) => setForm((current) => ({ ...current, participantCost: event.target.value }))} />
            {!selectedActivityId && (
              <TextField
                required select label="Vigencia" value={form.vigenciaId}
                onChange={(event) => setForm((current) => ({ ...current, vigenciaId: event.target.value }))}
              >
                {vigencias.filter((item) => item.status === "ABIERTA").map((item) => (
                  <MenuItem key={item.id} value={item.id}>{item.year}</MenuItem>
                ))}
              </TextField>
            )}
            <Typography variant="caption" color="text.secondary">
              Las ganancias netas consolidadas, incluidas las ventas, se dividen por igual entre los participantes registrados. La deuda individual se controla aparte y no impide recibir ganancias.
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setActivityDialogOpen(false)} disabled={saving}>Cancelar</Button>
            <Button type="submit" variant="contained" disabled={saving}>{saving ? "Guardando..." : "Guardar"}</Button>
          </DialogActions>
        </Box>
      </Dialog>

      <Dialog open={participantsDialogOpen} onClose={() => !saving && setParticipantsDialogOpen(false)} fullWidth maxWidth="lg">
        <DialogTitle>Participantes: {selectedActivity?.name}</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
          {isAdmin && (
            <Box component="form" onSubmit={saveParticipants} sx={{ display: "flex", alignItems: "flex-start", gap: 2 }}>
              <Autocomplete
                multiple
                options={members}
                value={members.filter((member) => participantIds.includes(member.id))}
                onChange={(_event, selected) => setParticipantIds(selected.map((member) => member.id))}
                disabled={Boolean(selectedActivity?.closedAt)}
                getOptionLabel={displayName}
                isOptionEqualToValue={(option, value) => option.id === value.id}
                renderInput={(params) => <TextField {...params} label="Socios que participaron" placeholder="Seleccionar socios" />}
                sx={{ flex: 1 }}
              />
              {!selectedActivity?.closedAt && <Button type="submit" variant="contained" disabled={saving}>Guardar participantes</Button>}
            </Box>
          )}
          {selectedParticipants.length ? (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Socio</TableCell>
                  <TableCell>Ganancia asignada</TableCell>
                  <TableCell>Valor a pagar</TableCell>
                  <TableCell>Abonado</TableCell>
                  <TableCell>Saldo</TableCell>
                  <TableCell>Estado</TableCell>
                  <TableCell>Acciones</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {selectedParticipants.map((participant) => (
                  <TableRow key={participant.memberId}>
                    <TableCell>{displayName(participant.member)}</TableCell>
                    <TableCell>{currency.format(Number(participant.gain))}</TableCell>
                    <TableCell>{currency.format(Number(participant.amountDue))}</TableCell>
                    <TableCell>{currency.format(Number(participant.amountPaid))}</TableCell>
                    <TableCell>{currency.format(Number(participant.balance))}</TableCell>
                    <TableCell>{participant.paymentStatus}</TableCell>
                    <TableCell>
                        {isAdmin && !selectedActivity?.closedAt && participant.balance > 0 && (
                          <Button size="small" onClick={() => openPayment(participant)}>Registrar abono</Button>
                        )}
                        <Button size="small" onClick={() => openPayment(participant)}>
                          Ver abonos ({participant.payments?.length || 0})
                        </Button>
                      </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <Alert severity="info">
              {isAdmin ? "Agrega los socios que participaron y guarda la lista para calcular sus ganancias." : "Aún no estás registrado como participante de esta actividad."}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          {isAdmin && selectedActivity?.closedAt && selectedActivity.vigencia?.status === "ABIERTA" && (
            <Button color="warning" onClick={() => {
              setParticipantsDialogOpen(false);
              setError("");
              setReopenReason("");
              setReopenActivity(selectedActivity);
            }}>Reabrir actividad</Button>
          )}
          <Button onClick={() => setParticipantsDialogOpen(false)}>Cerrar</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={paymentDialogOpen} onClose={() => !saving && setPaymentDialogOpen(false)} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={savePayment}>
          <DialogTitle>
            {editingParticipantPayment ? "Modificar abono de" : canRegisterPayment ? "Registrar abono de" : "Abonos de"} {displayName(currentTarget?.member)}
          </DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            <Alert severity="info">
              Valor a pagar: {currency.format(Number(currentTarget?.amountDue || 0))} · Abonado: {currency.format(Number(currentTarget?.amountPaid || 0))} · Saldo pendiente: {currency.format(Number(currentTarget?.balance || 0))}.
            </Alert>
            {canRegisterPayment && !editingParticipantPayment && (
              <>
                <TextField
                  required type="number" label="Valor del abono"
                  inputProps={{ min: 0.01, max: currentTarget?.balance, step: "0.01" }}
                  value={paymentForm.amount}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, amount: event.target.value }))}
                />
                <TextField
                  label="Observaciones" value={paymentForm.observations}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, observations: event.target.value }))}
                />
              </>
            )}
            <Typography variant="subtitle2">Historial de abonos y observaciones</Typography>
            {currentTarget?.payments?.length ? (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Fecha</TableCell>
                    <TableCell>Valor</TableCell>
                    <TableCell>Observaciones</TableCell>
                    <TableCell>Registró</TableCell>
                    {canEditParticipantPayments && <TableCell>Acciones</TableCell>}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {currentTarget.payments.map((payment) => (
                    <TableRow key={payment.id}>
                      <TableCell>{formatDateValue(payment.paidAt, { timeZone: "America/Bogota" })}</TableCell>
                      <TableCell>{currency.format(Number(payment.amount))}</TableCell>
                      <TableCell>{payment.observations || "—"}</TableCell>
                      <TableCell>{displayName(payment.recordedBy)}</TableCell>
                      {canEditParticipantPayments && (
                        <TableCell>
                          <Button size="small" onClick={() => editParticipantPayment(currentTarget, payment)}>Editar</Button>
                          <Button size="small" color="error" disabled={saving} onClick={() => removeParticipantPayment(currentTarget, payment)}>Eliminar</Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <Typography variant="body2" color="text.secondary">Aún no hay abonos registrados.</Typography>
            )}
            {editingParticipantPayment && canEditParticipantPayments && (
              <>
                <TextField
                  required type="number" label="Valor del abono"
                  inputProps={{ min: 0.01, max: Number(currentTarget?.balance || 0) + Number(editingParticipantPayment.amount), step: "0.01" }}
                  value={paymentForm.amount}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, amount: event.target.value }))}
                />
                <TextField
                  required type="date" label="Fecha del abono" InputLabelProps={{ shrink: true }}
                  value={paymentForm.paidAt}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, paidAt: event.target.value }))}
                />
                <TextField
                  label="Observaciones" value={paymentForm.observations}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, observations: event.target.value }))}
                />
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => { setPaymentDialogOpen(false); setEditingParticipantPayment(null); }} disabled={saving}>{canRegisterPayment || editingParticipantPayment ? "Cancelar" : "Cerrar"}</Button>
            {(canRegisterPayment && !editingParticipantPayment || editingParticipantPayment && canEditParticipantPayments) && (
              <Button type="submit" variant="contained" disabled={saving}>{saving ? "Guardando..." : editingParticipantPayment ? "Guardar cambios" : "Registrar abono"}</Button>
            )}
          </DialogActions>
        </Box>
      </Dialog>
      <Dialog open={closeDialogOpen} onClose={() => !saving && setCloseDialogOpen(false)} fullWidth maxWidth="md">
        <DialogTitle>Cerrar Actividad: {closeValidation?.activityName}</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
          {error && <Alert severity="error">{error}</Alert>}
          <Alert severity="warning">
            ¿Está seguro de cerrar esta actividad? Una vez cerrada no se podrán modificar participantes, pagos, ventas, gastos ni distribuciones. La actividad quedará disponible para consulta histórica.
          </Alert>
          {closeValidation && <>
            {closeValidation.canClose
              ? <Alert severity="success">Las ganancias asignadas coinciden con la ganancia consolidada.</Alert>
              : <Alert severity="error">{closeValidation.blockers.join(" ")}</Alert>}
            <Typography>Fecha: <strong>{formatDateValue(closeValidation.activityDate, { dateOnly: true })}</strong> · Estado: <strong>Abierta</strong></Typography>
            <Typography>Participantes: <strong>{closeValidation.participantCount}</strong></Typography>
            <Typography>
              Ingresos actividad: <strong>{currency.format(Number(closeValidation.financialSummary.directIncome))}</strong> ·
              Gastos actividad: <strong>{currency.format(Number(closeValidation.financialSummary.directCosts))}</strong> ·
              <FinancialHeading label="Ganancia actividad" help={financialHelp.activity} />: <strong>{currency.format(Number(closeValidation.financialSummary.activityGain))}</strong>
            </Typography>
            <Typography>
              Ingresos ventas: <strong>{currency.format(Number(closeValidation.financialSummary.salesIncome))}</strong> ·
              Costos ventas: <strong>{currency.format(Number(closeValidation.financialSummary.salesCosts))}</strong> ·
              <FinancialHeading label="Ganancia ventas" help={financialHelp.sales} />: <strong>{currency.format(Number(closeValidation.financialSummary.salesGain))}</strong>
            </Typography>
            <Typography>
              <FinancialHeading label="Ganancia total consolidada" help={financialHelp.total} />: <strong>{currency.format(Number(closeValidation.financialSummary.gain))}</strong> ·
              Ganancia asignada: <strong>{currency.format(Number(closeValidation.assignedGain))}</strong>
            </Typography>
            <Typography>
              Adeudado participantes: <strong>{financialAmount(closeValidation.receivables?.participantsPending)}</strong> ·
              Adeudado ventas: <strong>{financialAmount(closeValidation.receivables?.salesPending)}</strong> ·
              <FinancialHeading label="Total adeudado" help={financialHelp.pending} />: <strong>{financialAmount(closeValidation.receivables?.totalPending)}</strong>
            </Typography>
            {(closeValidation.pendingParticipants.length > 0 || closeValidation.pendingSales.length > 0) && (
              <Alert severity="warning">Los saldos pendientes permanecerán registrados como cuentas por cobrar y se considerarán en la liquidación. Cerrar la actividad no elimina ni modifica las obligaciones.</Alert>
            )}
            {closeValidation.pendingParticipants.length > 0 && (
              <Alert severity="warning">Saldos de participantes pendientes: {closeValidation.pendingParticipants.map((item) => `${item.name}: ${currency.format(item.balance)}`).join(" · ")}</Alert>
            )}
            {closeValidation.pendingSales.length > 0 && (
              <Alert severity="warning">Saldos de ventas pendientes: {closeValidation.pendingSales.map((item) => `${item.product}: ${currency.format(item.balance)}`).join(" · ")}</Alert>
            )}
          </>}
          <FormControlLabel
            control={<Checkbox checked={closeConfirmation} onChange={(event) => setCloseConfirmation(event.target.checked)} />}
            label="Confirmo que todos los ingresos, gastos, ventas y movimientos de esta actividad están registrados."
          />
          <TextField
            label="Observaciones del cierre" multiline minRows={2} inputProps={{ maxLength: 2000 }}
            value={closeObservations} onChange={(event) => setCloseObservations(event.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCloseDialogOpen(false)} disabled={saving}>Cancelar</Button>
          <Button variant="contained" color="warning" onClick={confirmActivityClosure}
            disabled={saving || !closeValidation?.canClose || !closeConfirmation}>
            {saving ? "Cerrando..." : "Confirmar cierre"}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={Boolean(reopenActivity)} onClose={() => !saving && setReopenActivity(null)} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={confirmActivityReopen}>
          <DialogTitle>Reabrir actividad: {reopenActivity?.name}</DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            {error && <Alert severity="error">{error}</Alert>}
            <Alert severity="warning">La actividad podrá modificarse nuevamente. La reapertura quedará registrada en auditoría.</Alert>
            <TextField required multiline minRows={2} label="Motivo de reapertura" value={reopenReason}
              inputProps={{ minLength: 5, maxLength: 500 }} onChange={(event) => setReopenReason(event.target.value)} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setReopenActivity(null)} disabled={saving}>Cancelar</Button>
            <Button type="submit" variant="contained" color="warning" disabled={saving || reopenReason.trim().length < 5}>
              {saving ? "Reabriendo..." : "Confirmar reapertura"}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>
      {salesActivity && <ActivitySales activity={salesActivity} isAdmin={isAdmin} onClose={() => setSalesActivity(null)} onChanged={load} />}
    </Box>
  );
}

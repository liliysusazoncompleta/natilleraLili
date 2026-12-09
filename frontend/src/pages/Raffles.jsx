import { useEffect, useMemo, useState } from "react";
import {
  Alert, Box, Button, Card, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Chip, MenuItem, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography
} from "@mui/material";
import { api } from "../api";
import { useAuthStore } from "../store";
import FilterBar from "../components/FilterBar";

const currency = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 });
const displayName = (person) => [person?.firstName, person?.lastName].filter(Boolean).join(" ") || "—";
const comparisonMethodLabel = (method) => ({
  FIRST_2: "Primeras 2 cifras",
  LAST_2: "Últimas 2 cifras",
  FIRST_3: "Primeras 3 cifras",
  LAST_3: "Últimas 3 cifras"
})[method] || "";
const monthNames = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

function initialDrawDates() {
  return Array.from({ length: 12 }, (_, month) => ({ month: month + 1, date: "" }));
}

function toBogotaISOString(value) {
  if (!value) return null;
  const date = new Date(`${value}:00-05:00`);
  if (!Number.isFinite(date.getTime())) throw new RangeError("Ingrese una fecha y hora válida");
  return date.toISOString();
}

function toBogotaInput(value) {
  return new Date(value).toLocaleString("sv-SE", { timeZone: "America/Bogota" }).replace(" ", "T").slice(0, 16);
}

export default function Raffles() {
  const user = useAuthStore((state) => state.user);
  const isAdmin = user?.role === "ADMINISTRADOR";
  const [items, setItems] = useState([]);
  const [vigencias, setVigencias] = useState([]);
  const [filters, setFilters] = useState({ vigenciaId: "" });
  const [selectedMonthId, setSelectedMonthId] = useState("");
  const [drawDates, setDrawDates] = useState(initialDrawDates);
  const [monthlyAmount, setMonthlyAmount] = useState("");
  const [winningNumber, setWinningNumber] = useState("");
  const [comparisonMethod, setComparisonMethod] = useState("LAST_2");
  const [tieBreakMode, setTieBreakMode] = useState("");
  const [manualWinnerMemberId, setManualWinnerMemberId] = useState("");
  const [drawPreview, setDrawPreview] = useState(null);
  const [liquidationDecisions, setLiquidationDecisions] = useState({});
  const [closingObservations, setClosingObservations] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionComments, setCorrectionComments] = useState("");
  const [drawDate, setDrawDate] = useState("");
  const [reopenOpen, setReopenOpen] = useState(false);
  const [paymentEntry, setPaymentEntry] = useState(null);
  const [paymentDate, setPaymentDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [setupOpen, setSetupOpen] = useState(false);
  const [drawOpen, setDrawOpen] = useState(false);
  const [editDrawDateOpen, setEditDrawDateOpen] = useState(false);

  const paymentDateIsEdit = Boolean(paymentEntry?.paidAt);
  const selectedMonth = items.find((item) => item.id === selectedMonthId) || null;
  const availableMonths = useMemo(
    () => items.filter((item) => !filters.vigenciaId || item.vigenciaId === filters.vigenciaId),
    [items, filters.vigenciaId]
  );
  const selectedVigenciaId = filters.vigenciaId || vigencias.find((item) => item.status === "ABIERTA")?.id || "";
  const selectedVigencia = vigencias.find((item) => item.id === selectedVigenciaId);
  const configuredProgram = items.some((item) => item.vigenciaId === selectedVigenciaId);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const params = filters.vigenciaId ? { vigenciaId: filters.vigenciaId } : {};
      const { data } = await api.get("/rifas-mensuales", { params });
      setItems(data.items || []);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible cargar el calendario de rifas");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [filters.vigenciaId]);

  useEffect(() => {
    if (!isAdmin) return;
    api.get("/vigencias", { params: { pageSize: 100 } })
      .then(({ data }) => {
        const options = data.items || [];
        setVigencias(options);
        setFilters((current) => current.vigenciaId
          ? current
          : { ...current, vigenciaId: options.find((item) => item.status === "ABIERTA")?.id || options[0]?.id || "" });
      })
      .catch((err) => setError(err.response?.data?.error || "No fue posible cargar las vigencias"));
  }, [isAdmin]);

  useEffect(() => {
    if (!availableMonths.length) {
      setSelectedMonthId("");
    } else if (!availableMonths.some((item) => item.id === selectedMonthId)) {
      setSelectedMonthId(availableMonths[0].id);
    }
  }, [availableMonths, selectedMonthId]);

  function openSetup() {
    const configuredMonths = items.filter((item) => item.vigenciaId === selectedVigenciaId);
    setMonthlyAmount(configuredMonths.length ? String(configuredMonths[0].programMonthlyAmount) : "");
    setDrawDates(initialDrawDates().map((entry) => {
      const month = configuredMonths.find((item) => item.month === entry.month);
      return month ? { ...entry, date: toBogotaInput(month.drawAt), finalizedAt: month.finalizedAt } : entry;
    }));
    setSetupOpen(true);
    setError("");
  }

  async function saveSetup(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = {
        vigenciaId: selectedVigenciaId,
        monthlyAmount,
        drawDates: drawDates.map((item) => {
          const existing = availableMonths.find((month) => month.month === item.month);
          return existing && item.date === toBogotaInput(existing.drawAt)
            ? existing.drawAt
            : toBogotaISOString(item.date);
        })
      };
      const { data } = configuredProgram
        ? await api.patch("/rifas-mensuales/configuracion", payload)
        : await api.post("/rifas-mensuales/configuracion", payload);
      setSetupOpen(false);
      setNotice(configuredProgram
        ? `Configuración actualizada. Sorteos nuevos: ${data.added}; fechas modificadas: ${data.changed}. Las cuotas existentes conservan su valor.`
        : `Configuración creada: ${currency.format(Number(data.monthlyAmount))} por socio. Se programaron ${data.months.length} sorteos y se generaron sus cuotas.`);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || err.message || "No fue posible configurar las rifas");
    } finally {
      setSaving(false);
    }
  }

  function openPaymentDate(entry) {
    setPaymentEntry(entry);
    setPaymentDate(entry.paidAt ? toBogotaInput(entry.paidAt) : toBogotaInput(new Date()));
    setError("");
  }

  async function savePayment(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const paidAt = toBogotaISOString(paymentDate);
      if (paymentDateIsEdit) {
        await api.patch(`/rifas-mensuales/${selectedMonth.id}/pagos/${paymentEntry.memberId}/fecha`, { paidAt });
        setNotice(`Fecha de pago de ${displayName(paymentEntry.member)} actualizada.`);
      } else {
        await api.post(`/rifas-mensuales/${selectedMonth.id}/pagos/${paymentEntry.memberId}`, { paidAt });
        setNotice(`Pago de ${displayName(paymentEntry.member)} registrado por ${currency.format(Number(paymentEntry.amount))}.`);
      }
      setPaymentEntry(null);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || err.message || "No fue posible guardar la fecha de pago");
    } finally {
      setSaving(false);
    }
  }

  async function annulPayment(entry) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.patch(`/rifas-mensuales/${selectedMonth.id}/pagos/${entry.memberId}/anular`);
      setNotice(`Pago de ${displayName(entry.member)} anulado. La cuota volvió a quedar pendiente.`);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible anular el pago");
    } finally {
      setSaving(false);
    }
  }

  async function requestDrawPreview(options = {}) {
    setSaving(true);
    setError("");
    try {
      const { data } = await api.post(`/rifas-mensuales/${selectedMonth.id}/prevalidar`, {
        winningNumber: winningNumber.trim(),
        comparisonMethod,
        tieBreakMode: options.tieBreakMode ?? tieBreakMode,
        manualWinnerMemberId: options.manualWinnerMemberId ?? manualWinnerMemberId
      });
      setDrawPreview(data);
      setLiquidationDecisions((current) => Object.fromEntries((data.latePayments || []).map((payment) => [
        payment.memberId,
        payment.liquidationIncluded == null
          ? current[payment.memberId] ?? ""
          : payment.liquidationIncluded ? "INCLUIR" : "EXCLUIR"
      ])));
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible prevalidar el sorteo");
    } finally {
      setSaving(false);
    }
  }

  async function closeDraw(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const { data } = await api.post(`/rifas-mensuales/${selectedMonth.id}/sortear`, {
        winningNumber: winningNumber.trim(),
        comparisonMethod,
        tieBreakMode,
        manualWinnerMemberId,
        liquidationDecisions: Object.fromEntries(Object.entries(liquidationDecisions)
          .filter(([, decision]) => decision === "INCLUIR" || decision === "EXCLUIR")
          .map(([memberId, decision]) => [memberId, decision === "INCLUIR"])),
        closingObservations,
        previewToken: drawPreview?.previewToken,
        correctionReason: selectedMonth.correctionReason || null,
        correctionComments: selectedMonth.correctionComments || null
      });
      setDrawOpen(false);
      setDrawPreview(null);
      setNotice(data.winnerCount > 1
        ? `Sorteo cerrado con ${data.winnerCount} ganadores. El premio neto se dividió en partes iguales.`
        : data.winnerCount === 1
          ? `Sorteo cerrado. Ganador: ${displayName(data.winner)}. Premio asignado: ${currency.format(Number(data.prize))}.`
          : `Sorteo cerrado sin coincidencias. Se asignó la comisión configurada y se distribuyó el resto entre los socios incluidos en el reparto.`);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible cerrar el sorteo");
    } finally {
      setSaving(false);
    }
  }

  async function reopenDraw(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.post(`/rifas-mensuales/${selectedMonth.id}/reabrir`, {
        reason: correctionReason,
        comments: correctionComments
      });
      setReopenOpen(false);
      setNotice("Sorteo reabierto. Puede corregir pagos y prevalidar un nuevo resultado.");
      await load();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible reabrir el sorteo");
    } finally {
      setSaving(false);
    }
  }

  async function updateDrawDate(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.patch(`/rifas-mensuales/${selectedMonth.id}/fecha`, {
        drawAt: toBogotaISOString(drawDate)
      });
      setDrawDate("");
      setNotice("Fecha del sorteo actualizada.");
      await load();
    } catch (err) {
      setError(err.response?.data?.error || err.message || "No fue posible modificar la fecha del sorteo");
    } finally {
      setSaving(false);
    }
  }

  const canCloseDraw = selectedMonth && !selectedMonth.finalizedAt && selectedVigencia?.status === "ABIERTA" && new Date() >= new Date(selectedMonth.drawAt);
  const missingLateLiquidationDecision = Boolean(drawPreview?.latePayments?.some((payment) =>
    payment.liquidationIncluded == null && !["INCLUIR", "EXCLUIR"].includes(liquidationDecisions[payment.memberId])
  ));
  const ownEntry = selectedMonth?.entries?.[0];

  return (
    <Box>
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 3, gap: 2, flexWrap: "wrap" }}>
        <Typography variant="h4">Rifas mensuales</Typography>
        {isAdmin && selectedVigencia?.status === "ABIERTA" && (
          <Button variant="contained" onClick={openSetup}>Configurar valor y calendario</Button>
        )}
      </Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
      <FilterBar
        filters={isAdmin ? [{
          name: "vigenciaId",
          label: "Vigencia",
          options: vigencias.map((item) => ({ value: item.id, label: String(item.year) }))
        }] : []}
        value={filters}
        onChange={(name, value) => setFilters((current) => ({ ...current, [name]: value }))}
        onClear={() => setFilters({ vigenciaId: "" })}
      />

      {loading ? <CircularProgress /> : !items.length ? (
        <Card sx={{ p: 3 }}>
          <Typography color="text.secondary">
            {isAdmin
              ? "Esta vigencia aún no tiene rifas mensuales configuradas."
              : "Todavía no hay un calendario de rifas para consultar."}
          </Typography>
        </Card>
      ) : (
        <>
          <TextField
            select label="Mes del sorteo" value={selectedMonthId}
            onChange={(event) => setSelectedMonthId(event.target.value)}
            sx={{ minWidth: 300, mb: 2 }}
          >
            {availableMonths.map((item) => (
              <MenuItem key={item.id} value={item.id}>
                {monthNames[item.month - 1]} · {item.vigencia.year} · {new Date(item.drawAt).toLocaleString("es-CO")}
              </MenuItem>
            ))}
          </TextField>

          {isAdmin && selectedMonth && (
            <Card sx={{ p: 2, mb: 2, display: "flex", gap: 3, flexWrap: "wrap" }}>
              <Typography>Vigencia: <strong>{selectedMonth.vigencia.year}</strong></Typography>
              <Typography>Valor mensual por socio: <strong>{selectedMonth.monthlyAmount != null && Number.isFinite(Number(selectedMonth.monthlyAmount)) ? currency.format(Number(selectedMonth.monthlyAmount)) : "No disponible"}</strong></Typography>
              <Typography>Fecha y hora del sorteo: <strong>{new Date(selectedMonth.drawAt).toLocaleString("es-CO")}</strong></Typography>
              <Typography>Recaudado a tiempo{!selectedMonth.finalizedAt ? " (actual)" : ""}: <strong>{currency.format(Number(selectedMonth.finalizedAt ? selectedMonth.collectedAmount : selectedMonth.projection.collectedAmount))}</strong></Typography>
              <Typography>Estado: <strong>{selectedMonth.finalizedAt ? "Sorteo cerrado" : "Sorteo abierto"}</strong></Typography>
              {!selectedMonth.finalizedAt && selectedVigencia?.status === "ABIERTA" && (
                <Button
                  variant="outlined"
                  onClick={() => {
                    setDrawDate(new Date(selectedMonth.drawAt).toLocaleString("sv-SE", { timeZone: "America/Bogota" }).replace(" ", "T").slice(0, 16));
                    setError("");
                    setEditDrawDateOpen(true);
                  }}
                >
                  Modificar fecha
                </Button>
              )}
              {selectedMonth.finalizedAt && (
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                  <Typography>
                    Resultado: <strong>{selectedMonth.winnerCount > 1
                      ? `${selectedMonth.winnerCount} ganadores`
                      : selectedMonth.winner
                        ? `${displayName(selectedMonth.winner)}${selectedMonth.winner.raffleNumber ? ` · Número ${selectedMonth.winner.raffleNumber}` : ""} · Premio ${currency.format(Number(selectedMonth.prize))}`
                        : "Sorteo cerrado sin ganador"}</strong>
                  </Typography>
                  {selectedMonth.winningNumber && <Chip size="small" color="info" variant="outlined" label={`Número oficial: ${selectedMonth.winningNumber} · ${comparisonMethodLabel(selectedMonth.comparisonMethod)}`} />}
                  {selectedMonth.winners?.map((winner) => (
                    <Chip key={winner.id} size="small" color="success" label={`${displayName(winner.member)} · ${currency.format(Number(winner.amount))}`} />
                  ))}
                </Box>
              )}
              {canCloseDraw && (
                <Button variant="contained" onClick={() => {
                  setWinningNumber("");
                  setComparisonMethod("LAST_2");
                  setTieBreakMode("");
                  setManualWinnerMemberId("");
                  setDrawPreview(null);
                  setLiquidationDecisions({});
                  setClosingObservations("");
                  setDrawOpen(true);
                }}>Cerrar sorteo</Button>
              )}
              {isAdmin && selectedMonth.finalizedAt && selectedVigencia?.status === "ABIERTA" && (
                <Button variant="outlined" color="warning" onClick={() => {
                  setCorrectionReason("");
                  setCorrectionComments("");
                  setError("");
                  setReopenOpen(true);
                }}>Reabrir sorteo</Button>
              )}
            </Card>
          )}
          {isAdmin && selectedVigencia?.status !== "ABIERTA" && (
            <Alert severity="info" sx={{ mb: 2 }}>No es posible modificar sorteos porque la vigencia se encuentra cerrada.</Alert>
          )}

          {isAdmin && selectedMonth && (
            <Card sx={{ p: 2, mb: 2, display: "grid", gap: 1 }}>
              <Typography variant="h6">{selectedMonth.finalizedAt ? "Distribución registrada" : "Distribución estimada con los pagos actuales"}</Typography>
              {!selectedMonth.finalizedAt ? (
                <>
                  <Typography>Si hay ganador: administradores ({selectedMonth.vigencia.raffleCommissionPercent}%): <strong>{currency.format(Number(selectedMonth.projection.adminCommission))}</strong> · Premio neto{selectedMonth.vigencia.allowMultipleRaffleWinners ? " entre ganadores" : ""}: <strong>{currency.format(Number(selectedMonth.projection.winnerAmount))}</strong></Typography>
                  <Typography>Si no hay ganador: administradores ({selectedMonth.vigencia.raffleCommissionPercent}%): <strong>{currency.format(Number(selectedMonth.projection.adminCommission))}</strong> · Para repartir entre {selectedMonth.projection.eligibleCount} participantes al día: <strong>{currency.format(Number(selectedMonth.projection.noWinnerAmount))}</strong></Typography>
                  {selectedMonth.projection?.noWinnerShares?.length > 0 && (
                    <Typography variant="body2">Reparto estimado: {selectedMonth.projection.noWinnerShares.map((share) => {
                      const member = selectedMonth.entries.find((entry) => entry.memberId === share.memberId)?.member;
                      return `${displayName(member)}: ${currency.format(Number(share.amount))}`;
                    }).join(" · ")}</Typography>
                  )}
                  <Typography variant="caption" color="text.secondary">La distribución definitiva depende de los pagos y la elegibilidad al cerrar el sorteo.</Typography>
                </>
              ) : (
                <>
                  <Typography>Para administradores: <strong>{currency.format(Number(selectedMonth.adminCommission))}</strong></Typography>
                  <Typography>{selectedMonth.winnerCount > 1 ? `Para ${selectedMonth.winnerCount} ganadores (dividido en partes iguales)` : selectedMonth.winner ? "Para el ganador" : "Repartido entre participantes"}: <strong>{currency.format(selectedMonth.distributions.filter((item) => ["GANADOR", "SOCIO"].includes(item.type)).reduce((sum, item) => sum + Number(item.amount), 0))}</strong></Typography>
                  {selectedMonth.distributions.map((item) => (
                    <Typography variant="body2" key={item.id}>{item.type === "ADMINISTRADOR" ? "Administrador" : item.type === "GANADOR" ? "Ganador" : "Socio"} · {displayName(item.user || item.member)}: {currency.format(Number(item.amount))}</Typography>
                  ))}
                </>
              )}
            </Card>
          )}

          {isAdmin && selectedMonth ? (
            <Card sx={{ overflowX: "auto" }}>
              <Table>
                <TableHead><TableRow>
                  <TableCell>Socio</TableCell>
                  <TableCell>Valor del mes</TableCell>
                  <TableCell>Pago</TableCell>
                  <TableCell>Fecha de pago</TableCell>
                  <TableCell>Participa</TableCell>
                  {isAdmin && <TableCell>Liquidación anual</TableCell>}
                  <TableCell>Acciones</TableCell>
                </TableRow></TableHead>
                <TableBody>
                  {selectedMonth.entries.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>{displayName(entry.member)}</TableCell>
                      <TableCell>{currency.format(Number(entry.amount))}</TableCell>
                      <TableCell>
                        {entry.status}
                        {entry.daysLate > 0 && <Typography variant="caption" display="block" color="error">{entry.daysLate} día(s) de retraso</Typography>}
                        {Number(entry.discountedAmount) > 0 && (
                          <Typography variant="caption" display="block" color="text.secondary">
                            Descontado: {currency.format(Number(entry.discountedAmount))}
                            {Number(entry.discountedAmount) < Number(entry.amount) &&
                              ` · Pendiente: ${currency.format(Number(entry.amount) - Number(entry.discountedAmount))}`}
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>{entry.paidAt ? new Date(entry.paidAt).toLocaleString("es-CO") : "—"}</TableCell>
                      <TableCell>{entry.eligible ? "Sí" : "No"}</TableCell>
                      {isAdmin && <TableCell>{entry.status === "PAGO FUERA DE PLAZO"
                        ? entry.liquidationIncluded == null ? "Pendiente de decisión" : entry.liquidationIncluded ? "Incluido" : "Excluido"
                        : "—"}</TableCell>}
                      <TableCell>
                        {entry.paidAt && !selectedMonth.finalizedAt && selectedVigencia?.status === "ABIERTA" && (
                          <Button size="small" disabled={saving} onClick={() => openPaymentDate(entry)}>Modificar fecha</Button>
                        )}
                        {entry.paidAt && !selectedMonth.finalizedAt && selectedVigencia?.status === "ABIERTA" && (
                          <Button size="small" color="error" disabled={saving} onClick={() => annulPayment(entry)}>Anular pago</Button>
                        )}
                        {!entry.paidAt && ["PENDIENTE", "DESCUENTO PARCIAL"].includes(entry.status) &&
                          !selectedMonth.finalizedAt && selectedVigencia?.status === "ABIERTA" && (
                          <Button size="small" disabled={saving} onClick={() => openPaymentDate(entry)}>Registrar pago</Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          ) : !isAdmin && ownEntry ? (
            <Card sx={{ p: 2, display: "grid", gap: 1 }}>
              <Typography variant="h6">{monthNames[selectedMonth.month - 1]} · Vigencia {selectedMonth.vigencia.year}</Typography>
              <Typography>Valor de la cuota: <strong>{currency.format(Number(ownEntry.amount))}</strong></Typography>
              <Typography>Fecha y hora del sorteo: <strong>{new Date(selectedMonth.drawAt).toLocaleString("es-CO")}</strong></Typography>
              <Typography>Estado de mi pago: <strong>{ownEntry.status}</strong></Typography>
              <Typography>Participación en el sorteo: <strong>{ownEntry.eligible ? "Sí" : "No"}</strong></Typography>
              {Number(ownEntry.discountedAmount) > 0 && (
                <Typography>
                  Descontado de la liquidación: <strong>{currency.format(Number(ownEntry.discountedAmount))}</strong>
                  {Number(ownEntry.discountedAmount) < Number(ownEntry.amount) &&
                    ` · Pendiente: ${currency.format(Number(ownEntry.amount) - Number(ownEntry.discountedAmount))}`}
                </Typography>
              )}
              {selectedMonth.finalizedAt && (
                <Typography>
                  Resultado: <strong>{
                    selectedMonth.winners?.some((winner) => winner.memberId === ownEntry.memberId) ||
                    selectedMonth.winnerMemberId === ownEntry.memberId
                      ? "Ganaste"
                      : selectedMonth.hasWinner
                        ? selectedMonth.winningNumber ? `Número sorteado ${selectedMonth.winningNumber}` : "Sorteo cerrado"
                        : "Sin ganador"
                  }</strong>
                </Typography>
              )}
              {selectedMonth.finalizedAt && !selectedMonth.hasWinner && selectedMonth.winningNumber && (
                <Chip
                  size="small"
                  color="info"
                  variant="outlined"
                  label={`Número sorteado: ${selectedMonth.winningNumber} · Sin ganador`}
                  sx={{ justifySelf: "start" }}
                />
              )}
              {ownEntry.paidAt && <Typography>Fecha de pago registrada: {new Date(ownEntry.paidAt).toLocaleString("es-CO")}</Typography>}
              {selectedMonth.distributions?.length > 0 && (
                <Typography>
                  Valor asignado a mi cuenta: <strong>{currency.format(selectedMonth.distributions.reduce((sum, item) => sum + Number(item.amount), 0))}</strong>
                </Typography>
              )}
            </Card>
          ) : (
            <Card sx={{ p: 3 }}><Typography color="text.secondary">No existe un registro de cuota para este mes.</Typography></Card>
          )}
        </>
      )}

      <Dialog open={setupOpen} onClose={() => !saving && setSetupOpen(false)} fullWidth maxWidth="md">
        <Box component="form" onSubmit={saveSetup}>
          <DialogTitle>{configuredProgram ? "Modificar configuración de rifas" : "Configurar rifas de la vigencia"}</DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            {error && <Alert severity="error">{error}</Alert>}
            <Alert severity="info">
              {configuredProgram
                ? "El nuevo valor solo aplica a sorteos nuevos. Las cuotas ya creadas conservan su valor. Puede agregar o cambiar fechas futuras; no se eliminan sorteos existentes ni se modifican sorteos cerrados."
                : "El valor se cobra por socio únicamente en los meses con sorteo. Deje en blanco los meses sin rifa; solo se crearán sorteos y cuotas para las fechas indicadas. Registre el pago antes de la fecha y hora del sorteo para que el socio participe."}
            </Alert>
            <TextField
              required type="number" label="Valor mensual por socio" value={monthlyAmount}
              onChange={(event) => setMonthlyAmount(event.target.value)}
              inputProps={{ min: 0.01, step: "0.01" }}
            />
            <Typography variant="subtitle1">Fechas y horas de los sorteos (opcionales por mes)</Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
              {drawDates.map((item) => (
                <TextField
                  key={item.month}
                  type="datetime-local"
                  label={monthNames[item.month - 1]}
                  value={item.date}
                  disabled={Boolean(item.finalizedAt)}
                  inputProps={{
                    min: selectedVigencia ? `${selectedVigencia.year}-01-01T00:00` : undefined,
                    max: selectedVigencia ? `${selectedVigencia.year}-12-31T23:59` : undefined
                  }}
                  onChange={(event) => setDrawDates((current) => current.map((entry) =>
                    entry.month === item.month ? { ...entry, date: event.target.value } : entry
                  ))}
                  InputLabelProps={{ shrink: true }}
                />
              ))}
            </Box>
            <Typography variant="caption" color="text.secondary">
              Las fechas pueden ser cualquier día del año {selectedVigencia?.year}; no es obligatorio que coincidan con el mes indicado.
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setSetupOpen(false)} disabled={saving}>Cancelar</Button>
            <Button type="submit" variant="contained" disabled={saving}>{saving ? "Guardando..." : configuredProgram ? "Guardar configuración" : "Crear calendario y cuotas"}</Button>
          </DialogActions>
        </Box>
      </Dialog>

      <Dialog open={drawOpen} onClose={() => !saving && setDrawOpen(false)} fullWidth maxWidth="lg">
        <Box component="form" onSubmit={closeDraw}>
          <DialogTitle>Resultado del sorteo</DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            {error && <Alert severity="error">{error}</Alert>}
            <Alert severity="info">
              Participan los socios activos que pagaron en o antes de la fecha y hora límite. Los pagos posteriores no participan, pero continúan registrados como ingresos de la natillera.
            </Alert>
            <TextField
              required
              label="Número ganador oficial"
              value={winningNumber}
              disabled={Boolean(drawPreview)}
              onChange={(event) => setWinningNumber(event.target.value.replace(/\D/g, "").slice(0, 20))}
              inputProps={{ maxLength: 20 }}
              helperText="Ingrese el número oficial del sorteo."
            />
            <TextField select required label="Método de comparación" value={comparisonMethod} disabled={Boolean(drawPreview)} onChange={(event) => setComparisonMethod(event.target.value)}>
              <MenuItem value="FIRST_2">Primeras 2 cifras</MenuItem>
              <MenuItem value="LAST_2">Últimas 2 cifras</MenuItem>
              <MenuItem value="FIRST_3">Primeras 3 cifras</MenuItem>
              <MenuItem value="LAST_3">Últimas 3 cifras</MenuItem>
            </TextField>
            {drawPreview && (
              <>
                <Typography variant="h6">Prevalidación</Typography>
                <Typography>Número ganador ingresado: <strong>{drawPreview.winningNumber}</strong></Typography>
                <Typography>Método de validación: <strong>{drawPreview.comparisonLabel}</strong></Typography>
                <Typography>Coincidencias elegibles encontradas: <strong>{drawPreview.matches.length}</strong></Typography>
                <Typography>
                  Regla aplicada: <strong>{
                    drawPreview.selectionRule === "MULTIPLE_WINNERS" ? "Múltiples ganadores permitidos" :
                      drawPreview.selectionRule === "MOST_EXACT_THEN_OLDEST" ? "Ganador único por coincidencia más exacta y antigüedad de registro" :
                        drawPreview.selectionRule === "MANUAL_TIE_BREAK" ? "Desempate manual auditado" :
                          drawPreview.selectionRule === "RANDOM_TIE_BREAK" ? "Desempate aleatorio auditado" :
                            drawPreview.selectionRule === "NO_WINNER" ? "Sin coincidencias elegibles" :
                              "Desempate pendiente"
                  }</strong>
                </Typography>
                {drawPreview.matches.length > 0 ? drawPreview.matches.map((entry) => (
                  <Typography key={entry.memberId} variant="body2">
                    {displayName(entry.member)} · {entry.member.raffleNumber} · {entry.matchingPositions} cifras exactas por posición
                    {entry.member.raffleNumberRegisteredAt && ` · Número registrado ${new Date(entry.member.raffleNumberRegisteredAt).toLocaleString("es-CO")}`}
                  </Typography>
                )) : <Alert severity="warning">No hay coincidencias elegibles; el resto se distribuirá entre los participantes que pagaron a tiempo.</Alert>}
                {drawPreview.latePayments?.length > 0 && <>
                  <Alert severity="warning">
                    Se encontraron socios con pagos realizados fuera del plazo establecido. No participarán en este sorteo; sus pagos ya registrados continúan siendo ingresos de la natillera. Indique si cada socio se incluye en la liquidación anual de esta vigencia.
                  </Alert>
                  <Box sx={{ overflowX: "auto" }}>
                    <Table size="small">
                      <TableHead><TableRow>
                        <TableCell>Socio</TableCell><TableCell>Valor pagado</TableCell><TableCell>Fecha límite</TableCell>
                        <TableCell>Fecha real</TableCell><TableCell>Días de retraso</TableCell><TableCell>Sorteo</TableCell><TableCell>Liquidación</TableCell>
                      </TableRow></TableHead>
                      <TableBody>{drawPreview.latePayments.map((payment) => (
                        <TableRow key={payment.id}>
                          <TableCell>{displayName(payment.member)}</TableCell>
                          <TableCell>{currency.format(Number(payment.amount))}</TableCell>
                          <TableCell>{new Date(payment.deadline).toLocaleString("es-CO")}</TableCell>
                          <TableCell>{new Date(payment.paidAt).toLocaleString("es-CO")}</TableCell>
                          <TableCell>{payment.daysLate}</TableCell>
                          <TableCell>No participa</TableCell>
                          <TableCell>
                            <TextField select size="small" label="Incluir en liquidación" value={liquidationDecisions[payment.memberId] ?? ""}
                              disabled={payment.liquidationIncluded != null}
                              onChange={(event) => setLiquidationDecisions((current) => ({ ...current, [payment.memberId]: event.target.value }))}>
                              <MenuItem value="INCLUIR">Incluir</MenuItem>
                              <MenuItem value="EXCLUIR">Excluir</MenuItem>
                            </TextField>
                            {payment.liquidationIncluded != null && <Typography variant="caption" display="block">Decisión anual ya auditada</Typography>}
                          </TableCell>
                        </TableRow>
                      ))}</TableBody>
                    </Table>
                  </Box>
                  <TextField multiline minRows={2} label="Observaciones del cierre (opcional)" inputProps={{ maxLength: 2000 }}
                    value={closingObservations} onChange={(event) => setClosingObservations(event.target.value)} />
                </>}
                {drawPreview.tieCandidates.length > 1 && (
                  <>
                    <Alert severity="warning">Persiste un empate después de comparar exactitud y antigüedad. Seleccione un desempate; la decisión quedará auditada.</Alert>
                    <TextField select label="Desempate excepcional" value={tieBreakMode} onChange={(event) => {
                      const mode = event.target.value;
                      setTieBreakMode(mode);
                      setManualWinnerMemberId("");
                      requestDrawPreview({ tieBreakMode: mode, manualWinnerMemberId: "" });
                    }}>
                      <MenuItem value="MANUAL">Seleccionar manualmente</MenuItem>
                      <MenuItem value="RANDOM">Sorteo automático entre empatados</MenuItem>
                    </TextField>
                    {tieBreakMode === "MANUAL" && (
                      <TextField select label="Ganador manual" value={manualWinnerMemberId} onChange={(event) => {
                        const memberId = event.target.value;
                        setManualWinnerMemberId(memberId);
                        requestDrawPreview({ tieBreakMode, manualWinnerMemberId: memberId });
                      }}>
                        {drawPreview.tieCandidates.map((entry) => (
                          <MenuItem key={entry.memberId} value={entry.memberId}>{displayName(entry.member)} · {entry.member.raffleNumber}</MenuItem>
                        ))}
                      </TextField>
                    )}
                  </>
                )}
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => { setDrawOpen(false); setDrawPreview(null); }} disabled={saving}>Cancelar</Button>
            {drawPreview ? (
              <>
                <Button onClick={() => {
                  setDrawPreview(null);
                  setTieBreakMode("");
                  setManualWinnerMemberId("");
                }} disabled={saving}>Modificar datos</Button>
                <Button type="submit" variant="contained" disabled={saving || drawPreview.selectionRule === "TIE_REQUIRES_DECISION" || missingLateLiquidationDecision}>
                  {saving ? "Guardando..." : "Confirmar y cerrar sorteo"}
                </Button>
              </>
            ) : (
              <Button type="button" variant="contained" disabled={saving || !winningNumber} onClick={() => requestDrawPreview()}>
                {saving ? "Consultando..." : "Previsualizar coincidencias"}
              </Button>
            )}
          </DialogActions>
        </Box>
      </Dialog>

      <Dialog open={reopenOpen} onClose={() => !saving && setReopenOpen(false)} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={reopenDraw}>
          <DialogTitle>Reabrir sorteo cerrado</DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            {error && <Alert severity="error">{error}</Alert>}
            <Alert severity="warning">La distribución vigente se retirará y se recalculará al cerrar nuevamente. El resultado previo quedará preservado en la auditoría.</Alert>
            <TextField required label="Motivo de corrección" value={correctionReason} inputProps={{ minLength: 5, maxLength: 500 }} onChange={(event) => setCorrectionReason(event.target.value)} />
            <TextField multiline minRows={3} label="Comentarios del administrador (opcional)" value={correctionComments} inputProps={{ maxLength: 2000 }} onChange={(event) => setCorrectionComments(event.target.value)} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setReopenOpen(false)} disabled={saving}>Cancelar</Button>
            <Button type="submit" variant="contained" color="warning" disabled={saving || correctionReason.trim().length < 5}>
              {saving ? "Reabriendo..." : "Reabrir sorteo"}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>

      <Dialog open={Boolean(paymentEntry)} onClose={() => !saving && setPaymentEntry(null)} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={savePayment}>
          <DialogTitle>{paymentDateIsEdit ? "Modificar fecha de pago" : "Registrar pago"}</DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            {error && <Alert severity="error">{error}</Alert>}
            <Alert severity="info">
              Indique la fecha real del pago. Si es posterior a la fecha del sorteo, el socio quedará pagado, pero no participará en ese sorteo.
            </Alert>
            <TextField
              required type="datetime-local" label="Fecha y hora del pago" value={paymentDate}
              onChange={(event) => setPaymentDate(event.target.value)}
              inputProps={{ max: toBogotaInput(new Date()) }}
              InputLabelProps={{ shrink: true }}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setPaymentEntry(null)} disabled={saving}>Cancelar</Button>
            <Button type="submit" variant="contained" disabled={saving || !paymentDate}>
              {saving ? "Guardando..." : paymentDateIsEdit ? "Guardar fecha" : "Registrar pago"}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>

      <Dialog open={editDrawDateOpen} onClose={() => !saving && setEditDrawDateOpen(false)} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={updateDrawDate}>
          <DialogTitle>Modificar fecha del sorteo</DialogTitle>
          <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
            <Alert severity="info">
              La nueva fecha debe ser futura y estar dentro del año {selectedMonth?.vigencia.year}. Los pagos registrados después de la nueva fecha no participarán.
            </Alert>
            <TextField
              required
              type="datetime-local"
              label="Nueva fecha y hora"
              value={drawDate}
              inputProps={{
                min: selectedMonth ? `${selectedMonth.vigencia.year}-01-01T00:00` : undefined,
                max: selectedMonth ? `${selectedMonth.vigencia.year}-12-31T23:59` : undefined
              }}
              onChange={(event) => setDrawDate(event.target.value)}
              InputLabelProps={{ shrink: true }}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setEditDrawDateOpen(false)} disabled={saving}>Cancelar</Button>
            <Button type="submit" variant="contained" disabled={saving}>{saving ? "Guardando..." : "Guardar fecha"}</Button>
          </DialogActions>
        </Box>
      </Dialog>
    </Box>
  );
}

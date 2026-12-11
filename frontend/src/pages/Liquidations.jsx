import { useEffect, useState } from "react";
import {
  Alert, Box, Button, Card, CardContent, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TextField, Typography
} from "@mui/material";
import { api } from "../api";
import { useAuthStore } from "../store";

const pesos = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });
const money = (value) => `$ ${pesos.format(Math.round(Number(value) || 0))}`;
const conceptLabels = {
  savings: "Ganancias por ahorros",
  loans: "Ganancias por préstamos",
  raffles: "Ganancias por rifas",
  activities: "Ganancias por actividades"
};
const methodLabels = {
  PROPORTIONAL_SAVINGS: "Proporcional al ahorro acumulado",
  EQUAL_PARTS: "Partes iguales",
  NO_DISTRIBUTION: "No aplica distribución (conservar valores)",
  AVERAGE_MONTHLY_BALANCE: "Según saldo promedio mensual",
  MIXED: "Mixta: solidaria y proporcional",
  PERMANENCE_POINTS: "Puntos de permanencia",
  TIME_WEIGHTED_SAVINGS: "Ahorro ponderado por tiempo",
  HYBRID: "Híbrida: ahorro y cumplimiento",
  RECORDED_DISTRIBUTIONS: "Conservar liquidación de las distribuciones cerradas"
};
const methodHelp = {
  PROPORTIONAL_SAVINGS: {
    definition: "Distribuye la bolsa según el ahorro acumulado de cada socio.",
    objective: "Reconocer el aporte de capital de cada socio.",
    formula: "Ahorro individual / ahorro total x ganancia del concepto.",
    example: "Con $1.000.000 de ganancia y participaciones de 1/3 y 2/3, se asignan $333.333 y $666.667.",
    advantages: "Simple, verificable y consistente con la participación de capital."
  },
  EQUAL_PARTS: {
    definition: "Divide la bolsa en partes iguales entre los socios elegibles para el concepto.",
    objective: "Dar la misma participación a cada socio elegible, sin ponderar sus ahorros.",
    formula: "Ganancia del concepto / número de socios elegibles.",
    example: "Con $900.000 y tres socios elegibles, cada uno recibe $300.000.",
    advantages: "Es fácil de explicar y cada socio elegible recibe una parte idéntica."
  },
  NO_DISTRIBUTION: {
    definition: "No vuelve a repartir el concepto; conserva los importes ya asignados por el sistema.",
    objective: "Evitar recalcular una asignación existente.",
    formula: "Actividades conserva lo asignado a participantes; préstamos conserva el reparto base proporcional al ahorro; rifas mantiene las distribuciones cerradas.",
    example: "Si el concepto ya tiene valores asignados, esos valores se mantienen sin una nueva ponderación.",
    advantages: "No altera importes existentes ni inventa ganancias nuevas."
  },
  AVERAGE_MONTHLY_BALANCE: {
    definition: "Pondera el saldo acumulado día a día durante la vigencia.",
    objective: "Favorecer los ahorros mantenidos por más tiempo.",
    formula: "Promedio de saldos diarios del período; la ganancia se asigna según ese promedio.",
    example: "Si el saldo promedio de un socio duplica al de otro, recibe el doble de la bolsa proporcional.",
    advantages: "Considera tanto el monto como el tiempo que permaneció disponible."
  },
  MIXED: {
    definition: "Combina un componente solidario igualitario y otro proporcional al ahorro.",
    objective: "Balancear participación común y aporte individual.",
    formula: "Porcentaje solidario / socios elegibles + porcentaje proporcional / ahorro.",
    example: "40% se divide por igual y 60% se asigna según ahorro.",
    advantages: "Da una base común sin eliminar el reconocimiento al ahorro."
  },
  PERMANENCE_POINTS: {
    definition: "Asigna puntos combinando antigüedad, períodos con aportes y participación en actividades.",
    objective: "Reconocer la permanencia y participación observable durante la vigencia.",
    formula: "Puntos = antigüedad x peso + períodos con aporte x peso + participación en actividades x peso.",
    example: "Con pesos 40/40/20, cada puntaje normalizado contribuye según su ponderación.",
    advantages: "Hace visibles los criterios y sus pesos antes de liquidar."
  },
  TIME_WEIGHTED_SAVINGS: {
    definition: "Pondera cada aporte por los días que permaneció en la vigencia.",
    objective: "Reconocer el capital aportado y su permanencia.",
    formula: "Suma de cada aporte x días de permanencia; reparto proporcional a ese total.",
    example: "Un aporte de $100.000 que permanece el doble de tiempo obtiene el doble de peso.",
    advantages: "Combina de forma directa valor y permanencia de cada aporte."
  },
  HYBRID: {
    definition: "Combina la participación según ahorro con la regularidad de aportes por período.",
    objective: "Reconocer capital y continuidad de aportes.",
    formula: "Porcentaje de ahorro + porcentaje de períodos de recaudo con al menos un aporte.",
    example: "80% se distribuye por ahorro y 20% por cumplimiento de períodos.",
    advantages: "Usa dos criterios cuantificables y permite ajustar sus pesos."
  },
  RECORDED_DISTRIBUTIONS: {
    definition: "Conserva las distribuciones ya guardadas al cerrar cada sorteo.",
    objective: "Mantener los premios y comisiones históricos sin recalcularlos.",
    formula: "Se suma el valor ya registrado para cada destinatario.",
    example: "Un premio cerrado permanece asignado al ganador registrado.",
    advantages: "Preserva la liquidación auditada de cada sorteo cerrado."
  }
};
const liquidationConcepts = ["savings", "loans", "raffles", "activities"];
const methodOptions = Object.entries(methodLabels).filter(([method]) => method !== "RECORDED_DISTRIBUTIONS");
const percentagesTotal100 = (values) => values.every((value) => Number.isFinite(Number(value)))
  && values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0) === 10_000;
const previewGroups = [
  { label: "Indicadores de distribución", columns: [
    ["averageMonthlyBalance", "Saldo promedio mensual"], ["seniorityPoints", "Puntos de antigüedad"],
    ["contributionPoints", "Cumplimiento de aportes"], ["participationPoints", "Participación en actividades"],
    ["savingsParticipationPercent", "% de ganancias de ahorros"], ["loanParticipationPercent", "% de ganancias de préstamos"], ["activityParticipationPercent", "% de ganancias de actividades"],
    ["raffleParticipationPercent", "% de distribuciones de rifas"]
  ] },
  { label: "Ganancias y ahorros", columns: [
    ["savings", "Ahorros"], ["activityGain", "Ganancia de actividades"], ["loanGain", "Ganancia de préstamos"],
    ["raffleGain", "Ganancia de rifas"], ["adminCommission", "Comisión administrativa"], ["totalGain", "Total ganancia"]
  ] },
  { label: "Descuentos aplicados", columns: [
    ["raffleFeesDiscounted", "Cuotas de rifa descontadas"], ["loanDebtDiscounted", "Préstamos descontados"],
    ["activityDebtDiscounted", "Actividades descontadas"], ["salesDebtDiscounted", "Ventas descontadas"],
    ["otherDebtDiscounted", "Otros ajustes descontados"],
    ["totalDiscountsApplied", "Total descuentos aplicados"]
  ] },
  { label: "Pendientes por pagar", columns: [
    ["outstandingRaffle", "Rifas pendientes"], ["outstandingLoan", "Préstamos pendientes"],
    ["outstandingActivity", "Actividades pendientes"], ["outstandingSales", "Ventas pendientes"],
    ["outstandingOther", "Otros pendientes"],
    ["totalPendingPayable", "Total pendiente por pagar"]
  ] },
  { label: "Neto a entregar", columns: [["finalAmount", "Valor a entregar"]] }
];
const previewColumns = previewGroups.flatMap((group) => group.columns);

const historyGroups = [
  { label: "Ganancias y ahorros", columns: [
    ["savings", "Ahorros"], ["activityGain", "Ganancia de actividades"], ["loanGain", "Ganancia de préstamos"],
    ["raffleGain", "Ganancia de rifas"], ["adminCommission", "Comisión administrativa"], ["totalGain", "Total ganancia"]
  ] },
  { label: "Descuentos aplicados", columns: [
    ["debtsDiscounted", "Total descuentos aplicados"]
  ] },
  { label: "Pendientes por pagar", columns: [["totalPendingPayable", "Total pendiente por pagar"]] },
  { label: "Neto a entregar", columns: [["finalAmount", "Valor neto final a entregar"]] }
];

export default function Liquidations() {
  const isAdmin = useAuthStore((state) => state.user?.role === "ADMINISTRADOR");
  const [vigencias, setVigencias] = useState([]);
  const [vigenciaId, setVigenciaId] = useState("");
  const [preview, setPreview] = useState(null);
  const [history, setHistory] = useState({ items: [], total: 0 });
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [reopenConfirm, setReopenConfirm] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [liquidationConfig, setLiquidationConfig] = useState({ version: 1, concepts: {} });
  const [savedLiquidationConfig, setSavedLiquidationConfig] = useState({ version: 1, concepts: {} });
  const [configEditable, setConfigEditable] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [configLoading, setConfigLoading] = useState(false);
  const [configSaving, setConfigSaving] = useState(false);
  const [downloading, setDownloading] = useState("");
  const [refresh, setRefresh] = useState(0);
  const selectedVigencia = vigencias.find((vigencia) => vigencia.id === vigenciaId);
  const isPendingApproval = selectedVigencia?.status === "LIQUIDADA" && !selectedVigencia.closedAt;
  const isClosed = selectedVigencia?.status === "CERRADA" || (selectedVigencia?.status === "LIQUIDADA" && Boolean(selectedVigencia.closedAt));
  const configChanged = JSON.stringify(liquidationConfig) !== JSON.stringify(savedLiquidationConfig);
  const configCanSave = liquidationConcepts.every((concept) => {
    const item = liquidationConfig.concepts[concept];
    if (!item) return false;
    if (item.method === "MIXED") return percentagesTotal100([item.solidarityPercent, item.proportionalPercent]);
    if (item.method === "HYBRID") return percentagesTotal100([item.savingsPercent, item.compliancePercent]);
    if (item.method === "PERMANENCE_POINTS") {
      const weights = item.weights || {};
      return percentagesTotal100([weights.seniority, weights.contributions, weights.participation]);
    }
    return true;
  });

  useEffect(() => {
    if (!isAdmin) return;
    api.get("/vigencias", { params: { pageSize: 100 } })
      .then(({ data }) => setVigencias(data.items))
      .catch((err) => setError(err.response?.data?.error || "No fue posible consultar las vigencias"));
  }, [isAdmin, refresh]);

  useEffect(() => {
    const params = { page: page + 1, pageSize: 20 };
    if (isAdmin && vigenciaId) params.vigenciaId = vigenciaId;
    api.get("/liquidaciones", { params })
      .then(({ data }) => setHistory(data))
      .catch((err) => setError(err.response?.data?.error || "No fue posible consultar las liquidaciones"));
  }, [isAdmin, vigenciaId, page, refresh]);

  useEffect(() => {
    if (!isAdmin || !vigenciaId) return undefined;
    let active = true;
    setConfigLoading(true);
    api.get(`/liquidaciones/${vigenciaId}/configuracion`)
      .then(({ data }) => {
        if (!active) return;
        setLiquidationConfig(data.config);
        setSavedLiquidationConfig(data.config);
        setConfigEditable(data.editable);
      })
      .catch((err) => {
        if (active) setError(err.response?.data?.error || "No fue posible consultar la configuración de liquidación");
      })
      .finally(() => { if (active) setConfigLoading(false); });
    return () => { active = false; };
  }, [isAdmin, vigenciaId, refresh]);

  function updateConcept(concept, field, value) {
    setPreview(null);
    setLiquidationConfig((current) => ({
      ...current,
      concepts: {
        ...current.concepts,
        [concept]: { ...current.concepts[concept], [field]: value }
      }
    }));
  }

  function changeMethod(concept, method) {
    const defaults = method === "MIXED"
      ? { method, solidarityPercent: 40, proportionalPercent: 60 }
      : method === "HYBRID"
        ? { method, savingsPercent: 80, compliancePercent: 20 }
        : method === "PERMANENCE_POINTS"
          ? { method, weights: { seniority: 40, contributions: 40, participation: 20 } }
          : { method };
    setPreview(null);
    setLiquidationConfig((current) => ({
      ...current,
      concepts: { ...current.concepts, [concept]: defaults }
    }));
  }

  function cancelConfig() {
    setLiquidationConfig(savedLiquidationConfig);
    setConfigOpen(false);
  }

  async function saveLiquidationConfig({ calculatePreview = false } = {}) {
    if (!configChanged) {
      setConfigOpen(false);
      if (calculatePreview) await loadPreview();
      return;
    }
    setConfigSaving(true);
    setError("");
    setMessage("");
    try {
      const { data } = await api.put(`/liquidaciones/${vigenciaId}/configuracion`, { config: liquidationConfig });
      setLiquidationConfig(data.config);
      setSavedLiquidationConfig(data.config);
      setConfigEditable(true);
      setConfigOpen(false);
      setPreview(null);
      if (calculatePreview) await loadPreview();
      else setMessage(`✅ ${data.message}`);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible guardar la configuración de liquidación");
    } finally { setConfigSaving(false); }
  }

  async function loadPreview() {
    setBusy(true);
    setError("");
    setMessage("");
    setPreview(null);
    try {
      const { data } = await api.get(`/liquidaciones/${vigenciaId}/preview`);
      setPreview(data);
      setMessage("✅ Vista previa de liquidación generada correctamente.");
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible calcular la vista previa");
    } finally { setBusy(false); }
  }

  function requestPreview() {
    setError("");
    setMessage("");
    if (configEditable) setConfigOpen(true);
    else loadPreview();
  }

  async function liquidateVigencia() {
    setConfirm(false);
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post(`/liquidaciones/${vigenciaId}`, { fingerprint: preview.fingerprint });
      setPreview(data);
      setMessage(`✅ Liquidación generada correctamente para la vigencia seleccionada. La vigencia ${selectedVigencia?.year} queda pendiente de aprobación; aún no se aplican movimientos contables.`);
      setRefresh((value) => value + 1);
    } catch (err) {
      setPreview(null);
      setError(err.response?.data?.error || "No fue posible generar la liquidación. Consulte nuevamente el estado antes de reintentar.");
      setRefresh((value) => value + 1);
    } finally { setBusy(false); }
  }

  async function closeVigencia() {
    setConfirm(false);
    setBusy(true);
    setError("");
    try {
      await api.post(`/liquidaciones/${vigenciaId}/cerrar`);
      setPreview(null);
      setMessage("Vigencia cerrada correctamente. No se pueden registrar nuevos movimientos.");
      setRefresh((value) => value + 1);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible cerrar la vigencia. Consulte nuevamente el estado antes de reintentar.");
      setRefresh((value) => value + 1);
    } finally { setBusy(false); }
  }

  async function reopenLiquidation() {
    setReopenConfirm(false);
    setBusy(true);
    setError("");
    try {
      await api.post(`/liquidaciones/${vigenciaId}/reabrir`, { reason: reopenReason });
      setPreview(null);
      setReopenReason("");
      setMessage("Liquidación reabierta. Corrija los movimientos y vuelva a calcularla.");
      setRefresh((value) => value + 1);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible reabrir la liquidación.");
    } finally { setBusy(false); }
  }

  async function downloadPreview(format) {
    setDownloading(format);
    setError("");
    try {
      const response = await api.get(`/liquidaciones/${vigenciaId}/preview/export`, {
        params: { format },
        responseType: "blob"
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `liquidacion-${preview.vigencia.year}-vista-previa.${format === "excel" ? "xlsx" : "pdf"}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible descargar la vista previa.");
    } finally { setDownloading(""); }
  }

  const historyColumns = historyGroups.flatMap((group) => group.columns)
    .filter(([key]) => Object.hasOwn(history.totals || {}, key) || history.items.some((item) => Object.hasOwn(item, key)));
  const percentageFields = new Set(["loanParticipationPercent", "activityParticipationPercent", "raffleParticipationPercent"]);
  const pointFields = new Set(["seniorityPoints", "contributionPoints", "participationPoints"]);

  return <Box>
    <Typography variant="h4" sx={{ mb: 2 }}>Liquidaciones</Typography>
    {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
    {message && <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert>}
    {isAdmin && <>
      <Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap", mb: 2 }}>
        <TextField select label="Vigencia" value={vigenciaId} sx={{ minWidth: 180 }} onChange={(event) => {
          setVigenciaId(event.target.value); setPreview(null); setPage(0); setError(""); setMessage("");
        }}>
          {vigencias.map((vigencia) => <MenuItem key={vigencia.id} value={vigencia.id}>
            {vigencia.year} — {vigencia.status === "LIQUIDADA" ? (vigencia.closedAt ? "CERRADA" : "PENDIENTE DE APROBACIÓN") : vigencia.status}
          </MenuItem>)}
        </TextField>
        {selectedVigencia?.status === "ABIERTA" && <Button
          variant="outlined"
          disabled={!vigenciaId || busy || configLoading || !configEditable}
          onClick={() => setConfigOpen(true)}
        >Configuración de liquidación de ganancias</Button>}
        <Button variant="outlined" disabled={!vigenciaId || busy || isClosed || configLoading} onClick={requestPreview}>Calcular vista previa</Button>
        {isPendingApproval && <Button variant="outlined" color="warning" disabled={busy} onClick={() => setReopenConfirm(true)}>
          Reabrir liquidación
        </Button>}
        {isPendingApproval && <Button
          variant="contained"
          color="error"
          disabled={busy || !preview || preview.blockers.length > 0}
          onClick={() => setConfirm(true)}
        >Cerrar vigencia</Button>}
        {busy && <CircularProgress size={24} />}
      </Box>
      {preview && <>
        <Alert severity="info" sx={{ mb: 2 }}>
          {isPendingApproval
            ? "Liquidación pendiente de aprobación. No se han aplicado descuentos ni cerrado definitivamente la vigencia."
            : "Esta es una estimación; no se han aplicado descuentos ni cerrado la vigencia. Se actualizan los intereses causados hasta la fecha."}
          {" "}Al confirmar el cierre definitivo se compensarán las cuotas de rifas, préstamos, actividades y ventas con el saldo disponible; cualquier saldo no cubierto permanecerá pendiente.
        </Alert>
        {preview.notices.map((notice) => <Alert key={notice} severity="warning" sx={{ mb: 1 }}>{notice}</Alert>)}
        {preview.blockers.map((blocker) => <Alert key={blocker} severity="error" sx={{ mb: 1 }}>{blocker}</Alert>)}
        {preview.financialReconciliation?.passed === false && <Alert severity="error" sx={{ mb: 1 }}>
          Conciliación financiera fallida: {preview.financialReconciliation.checks.filter((check) => Number(check.difference.replace(/[^\d.-]/g, "")) !== 0).map((check) => `${check.concept}: ${check.difference}`).join(" · ")}. La liquidación no puede confirmarse.
        </Alert>}
        <Typography variant="h6" sx={{ my: 2 }}>Vista previa de {preview.vigencia.year}</Typography>
        {preview.financialSummary?.deudasPorConcepto && <Box sx={{ mb: 2 }}>
          <Typography variant="subtitle1" sx={{ mb: 1 }}>Pendiente de recaudo</Typography>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr", md: "repeat(3, 1fr)" }, gap: 1 }}>
            <Typography variant="body2">Participantes de actividades: <strong>{money(preview.financialSummary.deudasPorConcepto.activities)}</strong></Typography>
            <Typography variant="body2">Ventas de actividades: <strong>{money(preview.financialSummary.deudasPorConcepto.sales)}</strong></Typography>
            <Typography variant="body2">Cuotas de rifas: <strong>{money(preview.financialSummary.deudasPorConcepto.raffles)}</strong></Typography>
            <Typography variant="body2">Capital de préstamos: <strong>{money(preview.financialSummary.carteraPendiente)}</strong></Typography>
            <Typography variant="body2">Intereses de préstamos: <strong>{money(preview.financialSummary.interesesPendientes)}</strong></Typography>
            <Typography variant="body2">Total pendiente de recaudo: <strong>{money(preview.financialSummary.deudasPorConcepto.total)}</strong></Typography>
          </Box>
        </Box>}
        {preview.distributionDetails?.concepts && <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
          <Typography variant="subtitle1" sx={{ mb: 1 }}>Métodos aplicados a esta vista previa</Typography>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1 }}>
            {Object.entries(preview.distributionDetails.concepts).map(([concept, details]) => (
              <Typography variant="body2" key={concept}>
                <strong>{conceptLabels[concept] || concept}:</strong> {methodLabels[details.method] || details.method} · Bolsa {money(details.total)}
              </Typography>
            ))}
          </Box>
        </Card>}
        <Card sx={{ overflowX: "auto" }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell rowSpan={2}>Socio</TableCell>
                {previewGroups.map((group) => <TableCell key={group.label} align="center" colSpan={group.columns.length}>{group.label}</TableCell>)}
              </TableRow>
              <TableRow>{previewColumns.map(([key, label]) => <TableCell key={key}>{label}</TableCell>)}</TableRow>
            </TableHead>
            <TableBody>{preview.items.map((item) => <TableRow key={item.memberId}>
              <TableCell>{item.member.firstName} {item.member.lastName}
                {item.liquidationIncluded === false && <Typography variant="caption" display="block" color="error">Excluido de la liquidación anual</Typography>}
              </TableCell>
              {previewColumns.map(([key]) => <TableCell key={key} align="right" sx={key.startsWith("total") || key === "finalAmount" ? { fontWeight: 700 } : undefined}>
                {percentageFields.has(key) ? `${item[key] || "0.00"}%` : pointFields.has(key) ? `${item[key] || "0.00"} pts` : money(item[key])}
              </TableCell>)}
            </TableRow>)}
              <TableRow sx={{ "& td": { fontWeight: 700, borderTop: 2, backgroundColor: "action.hover" } }}>
                <TableCell>Totales generales</TableCell>
                {previewColumns.map(([key]) => <TableCell key={key} align="right">
                  {percentageFields.has(key) || pointFields.has(key) ? "—" : money(preview.items.reduce((sum, item) => sum + Number(item[key] || 0), 0))}
                </TableCell>)}
              </TableRow>
            </TableBody>
          </Table>
        </Card>
        <Alert severity="info" sx={{ mb: 2 }}>{preview.commissionNote}</Alert>
        {preview.distributionDetails && <Typography variant="caption" color="text.secondary" display="block">
          Vista previa calculada: {new Date(preview.distributionDetails.calculatedAt).toLocaleString("es-CO")} · La configuración queda guardada como parte del histórico al generar la liquidación.
        </Typography>}
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", my: 2 }}>
          <Button variant="outlined" disabled={Boolean(downloading)} onClick={() => downloadPreview("pdf")}>
            {downloading === "pdf" ? "Preparando PDF..." : "Descargar vista previa PDF"}
          </Button>
          <Button variant="outlined" disabled={Boolean(downloading)} onClick={() => downloadPreview("excel")}>
            {downloading === "excel" ? "Preparando Excel..." : "Descargar vista previa Excel"}
          </Button>
          {selectedVigencia?.status === "ABIERTA" && <Button
            variant="contained"
            disabled={busy || preview.blockers.length > 0}
            onClick={() => setConfirm(true)}
          >Liquidar vigencia</Button>}
        </Box>
      </>}
    </>}
    <Typography variant="h6" sx={{ mt: 3, mb: 1 }}>Liquidaciones registradas</Typography>
    <Card sx={{ overflowX: "auto" }}><Table size="small">
      <TableHead>
        <TableRow>
          <TableCell rowSpan={2}>Vigencia</TableCell>
          {isAdmin && <TableCell rowSpan={2}>Socio</TableCell>}
          {isAdmin && <TableCell rowSpan={2}>Métodos y cálculo</TableCell>}
          {historyGroups.map((group) => {
            const columnsInGroup = group.columns.filter(([key]) => historyColumns.some(([visibleKey]) => key === visibleKey));
            return columnsInGroup.length
              ? <TableCell key={group.label} align="center" colSpan={columnsInGroup.length}>{group.label}</TableCell>
              : null;
          })}
          <TableCell rowSpan={2}>Nota de comisión</TableCell>
        </TableRow>
        <TableRow>{historyColumns.map(([key, label]) => <TableCell key={key}>{label}</TableCell>)}</TableRow>
      </TableHead>
      <TableBody>{history.items.map((item) => <TableRow key={item.id}>
        <TableCell>{item.vigencia?.year || "—"}</TableCell>
        {isAdmin && <TableCell>{item.member ? `${item.member.firstName} ${item.member.lastName}` : "—"}</TableCell>}
        {isAdmin && <TableCell>
          {item.distributionConfigSnapshot?.concepts
            ? Object.entries(item.distributionConfigSnapshot.concepts).map(([concept, settings]) => `${conceptLabels[concept] || concept}: ${methodLabels[settings.method] || settings.method}`).join(" · ")
            : "Histórico sin configuración"}
          {item.distributionDetails?.liquidationIncluded === false && <Typography variant="caption" display="block" color="error">Excluido de la liquidación anual</Typography>}
          {item.calculatedAt && <Typography variant="caption" display="block">Calculada: {new Date(item.calculatedAt).toLocaleString("es-CO")}</Typography>}
        </TableCell>}
        {historyColumns.map(([key]) => <TableCell key={key} align="right">
          {key === "totalPendingPayable" && item[key] == null ? "No disponible" : Object.hasOwn(item, key) ? money(item[key]) : "—"}
        </TableCell>)}
        <TableCell>{item.commissionNote || "Sin detalle histórico"}</TableCell>
      </TableRow>)}
      {history.items.length > 0 && <TableRow sx={{ "& td": { fontWeight: 700, borderTop: 2 } }}>
        <TableCell colSpan={isAdmin ? 3 : 1}>Total por concepto</TableCell>
        {historyColumns.map(([key]) => <TableCell key={key} align="right">
          {key === "totalPendingPayable" && history.totals?.[key] == null ? "No disponible" : Object.hasOwn(history.totals || {}, key) ? money(history.totals[key]) : "—"}
        </TableCell>)}
        <TableCell />
      </TableRow>}
      {!history.items.length && <TableRow><TableCell colSpan={historyColumns.length + (isAdmin ? 4 : 2)}>No hay liquidaciones registradas.</TableCell></TableRow>}
      </TableBody>
    </Table>
      <TablePagination component="div" count={history.total} page={page} rowsPerPage={20} rowsPerPageOptions={[20]} onPageChange={(_, value) => setPage(value)} labelDisplayedRows={({ from, to, count }) => `${from}–${to} de ${count}`} />
    </Card>
    <Dialog open={configOpen} onClose={() => !configSaving && cancelConfig()} fullWidth maxWidth="lg">
      <DialogTitle>Configuración de Liquidación de Ganancias</DialogTitle>
      <DialogContent sx={{
        display: "flex", flexDirection: "column", alignItems: "stretch", gap: 2,
        pt: "16px !important", minHeight: 0, overflowY: "auto"
      }}>
        <Alert severity="info">
          La configuración solo aplica a esta vigencia abierta. Los intereses netos se registran como ganancias por préstamos; las ganancias por ahorros no tienen una fuente independiente y no crearán valores. Las rifas conservan los pagos ya distribuidos al cerrar cada sorteo.
        </Alert>
        {liquidationConcepts.map((concept) => {
          const settings = liquidationConfig.concepts[concept] || { method: "PROPORTIONAL_SAVINGS" };
          const help = methodHelp[settings.method];
          return <Card variant="outlined" key={concept} sx={{ flexShrink: 0, overflow: "visible" }}>
            <CardContent sx={{ display: "grid", gap: 1.5 }}>
              <Typography variant="h6">{conceptLabels[concept]}</Typography>
              {concept === "raffles" ? (
                <TextField select label="Método de liquidación" value="RECORDED_DISTRIBUTIONS" disabled>
                  <MenuItem value="RECORDED_DISTRIBUTIONS">{methodLabels.RECORDED_DISTRIBUTIONS}</MenuItem>
                </TextField>
              ) : (
                <TextField select label="Método de liquidación" value={settings.method} onChange={(event) => changeMethod(concept, event.target.value)}>
                  {methodOptions.map(([method, label]) => <MenuItem key={method} value={method}>{label}</MenuItem>)}
                </TextField>
              )}
              {settings.method === "MIXED" && <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
                <TextField type="number" label="Porcentaje solidario" inputProps={{ min: 0, max: 100, step: "0.01" }} value={settings.solidarityPercent ?? ""} onChange={(event) => updateConcept(concept, "solidarityPercent", event.target.value === "" ? "" : Number(event.target.value))} />
                <TextField type="number" label="Porcentaje proporcional al ahorro" inputProps={{ min: 0, max: 100, step: "0.01" }} value={settings.proportionalPercent ?? ""} onChange={(event) => updateConcept(concept, "proportionalPercent", event.target.value === "" ? "" : Number(event.target.value))} />
                <Typography variant="caption" color={percentagesTotal100([settings.solidarityPercent, settings.proportionalPercent]) ? "text.secondary" : "error"}>
                  La suma debe ser exactamente 100%.
                </Typography>
              </Box>}
              {settings.method === "HYBRID" && <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
                <TextField type="number" label="Porcentaje según ahorro" inputProps={{ min: 0, max: 100, step: "0.01" }} value={settings.savingsPercent ?? ""} onChange={(event) => updateConcept(concept, "savingsPercent", event.target.value === "" ? "" : Number(event.target.value))} />
                <TextField type="number" label="Porcentaje según cumplimiento" inputProps={{ min: 0, max: 100, step: "0.01" }} value={settings.compliancePercent ?? ""} onChange={(event) => updateConcept(concept, "compliancePercent", event.target.value === "" ? "" : Number(event.target.value))} />
                <Typography variant="caption" color={percentagesTotal100([settings.savingsPercent, settings.compliancePercent]) ? "text.secondary" : "error"}>
                  La suma debe ser exactamente 100%.
                </Typography>
              </Box>}
              {settings.method === "PERMANENCE_POINTS" && <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" }, gap: 2 }}>
                {[["seniority", "Antigüedad"], ["contributions", "Aportes por período"], ["participation", "Participación en actividades"]].map(([key, label]) => (
                  <TextField key={key} type="number" label={`Peso: ${label}`} inputProps={{ min: 0, max: 100, step: "0.01" }} value={settings.weights?.[key] ?? ""} onChange={(event) => setLiquidationConfig((current) => ({
                    ...current,
                    concepts: { ...current.concepts, [concept]: { ...current.concepts[concept], weights: { ...current.concepts[concept].weights, [key]: event.target.value === "" ? "" : Number(event.target.value) } } }
                  }))} />
                ))}
                <Typography variant="caption" color={percentagesTotal100(Object.values(settings.weights || {})) ? "text.secondary" : "error"}>
                  La suma de ponderaciones debe ser exactamente 100%.
                </Typography>
              </Box>}
              {concept === "savings" && <Alert severity="warning">Actualmente no hay un concepto independiente de rentabilidad del ahorro. Esta configuración queda guardada para una fuente futura; el capital ahorrado no se trata como ganancia.</Alert>}
              {concept === "loans" && <Alert severity="info">La bolsa corresponde a intereses netos disponibles, después de la comisión configurada. La fórmula de cumplimiento usa períodos de recaudo con al menos un aporte registrado.</Alert>}
              {concept === "activities" && <Alert severity="info">La distribución se limita a socios activos que participaron en cada actividad. Con partes iguales, los demás socios reciben $0.</Alert>}
              {help && <Box sx={{ borderLeft: 3, borderColor: "primary.main", pl: 1.5, display: "grid", gap: 0.5, minWidth: 0, overflowWrap: "anywhere" }}>
                <Typography variant="subtitle2">Ayuda del método</Typography>
                <Typography variant="body2"><strong>Definición:</strong> {help.definition}</Typography>
                <Typography variant="body2"><strong>Objetivo:</strong> {help.objective}</Typography>
                <Typography variant="body2"><strong>Fórmula:</strong> {help.formula}</Typography>
                <Typography variant="body2"><strong>Ejemplo:</strong> {help.example}</Typography>
                <Typography variant="body2"><strong>Ventajas:</strong> {help.advantages}</Typography>
              </Box>}
            </CardContent>
          </Card>;
        })}
      </DialogContent>
      <DialogActions>
        <Button onClick={cancelConfig} disabled={configSaving}>Cancelar</Button>
        <Button variant="outlined" onClick={() => saveLiquidationConfig()} disabled={!configEditable || !configCanSave || !configChanged || configSaving}>
          {configSaving ? "Guardando..." : "Guardar configuración"}
        </Button>
        <Button variant="contained" onClick={() => saveLiquidationConfig({ calculatePreview: true })} disabled={!configCanSave || configSaving}>
          {configSaving ? "Calculando..." : "Guardar y calcular vista previa"}
        </Button>
      </DialogActions>
    </Dialog>
    <Dialog open={confirm} onClose={() => setConfirm(false)}>
      <DialogTitle>{isPendingApproval ? "¿Está seguro de cerrar la vigencia?" : "Confirmar liquidación"}</DialogTitle>
      <DialogContent>{isPendingApproval
        ? `Se aplicarán los movimientos contables de la liquidación y se cerrará definitivamente la vigencia ${selectedVigencia?.year}.`
        : `Se generará la liquidación de ${selectedVigencia?.year} para revisión. La vigencia no se cerrará y no se aplicarán movimientos contables.`}</DialogContent>
      <DialogActions>
        <Button onClick={() => setConfirm(false)}>Cancelar</Button>
        <Button color={isPendingApproval ? "error" : "primary"} onClick={isPendingApproval ? closeVigencia : liquidateVigencia}>
          {isPendingApproval ? "Confirmar Cierre" : "Liquidar Vigencia"}
        </Button>
      </DialogActions>
    </Dialog>
    <Dialog open={reopenConfirm} onClose={() => setReopenConfirm(false)} fullWidth maxWidth="sm">
      <DialogTitle>Reabrir liquidación</DialogTitle>
      <DialogContent>
        <Typography sx={{ mb: 2 }}>La vigencia volverá a estado abierta. La liquidación provisional se eliminará para que pueda corregir los movimientos y calcularla nuevamente.</Typography>
        <TextField
          autoFocus
          fullWidth
          multiline
          minRows={2}
          label="Motivo de reapertura"
          value={reopenReason}
          onChange={(event) => setReopenReason(event.target.value)}
          inputProps={{ maxLength: 500 }}
          helperText={`${reopenReason.trim().length}/500`}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setReopenConfirm(false)}>Cancelar</Button>
        <Button color="warning" disabled={reopenReason.trim().length < 5 || busy} onClick={reopenLiquidation}>Confirmar reapertura</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}

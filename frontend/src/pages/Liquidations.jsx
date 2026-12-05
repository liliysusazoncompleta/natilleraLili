import { useEffect, useState } from "react";
import {
  Alert, Box, Button, Card, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TextField, Typography
} from "@mui/material";
import { api } from "../api";
import { useAuthStore } from "../store";

const pesos = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });
const money = (value) => `$ ${pesos.format(Math.round(Number(value) || 0))}`;
const previewGroups = [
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
  const [refresh, setRefresh] = useState(0);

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

  async function loadPreview() {
    setBusy(true);
    setError("");
    setMessage("");
    setPreview(null);
    try {
      const { data } = await api.get(`/liquidaciones/${vigenciaId}/preview`);
      setPreview(data);
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible calcular la vista previa");
    } finally { setBusy(false); }
  }

  async function closeVigencia() {
    setConfirm(false);
    setBusy(true);
    setError("");
    try {
      await api.post(`/liquidaciones/${vigenciaId}`, { fingerprint: preview.fingerprint });
      setPreview(null);
      setMessage("Liquidación registrada y vigencia cerrada.");
      setRefresh((value) => value + 1);
    } catch (err) {
      setPreview(null);
      setError(err.response?.data?.error || "No fue posible confirmar la liquidación. Consulte nuevamente el estado antes de reintentar.");
      setRefresh((value) => value + 1);
    } finally { setBusy(false); }
  }

  const historyColumns = historyGroups.flatMap((group) => group.columns)
    .filter(([key]) => Object.hasOwn(history.totals || {}, key) || history.items.some((item) => Object.hasOwn(item, key)));

  return <Box>
    <Typography variant="h4" sx={{ mb: 2 }}>Liquidaciones</Typography>
    {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
    {message && <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert>}
    {isAdmin && <>
      <Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap", mb: 2 }}>
        <TextField select label="Vigencia" value={vigenciaId} sx={{ minWidth: 180 }} onChange={(event) => {
          setVigenciaId(event.target.value); setPreview(null); setPage(0); setError(""); setMessage("");
        }}>
          {vigencias.map((vigencia) => <MenuItem key={vigencia.id} value={vigencia.id}>{vigencia.year} — {vigencia.status}</MenuItem>)}
        </TextField>
        <Button variant="outlined" disabled={!vigenciaId || busy} onClick={loadPreview}>Calcular vista previa</Button>
        {busy && <CircularProgress size={24} />}
      </Box>
      {preview && <>
        <Alert severity="info" sx={{ mb: 2 }}>
          Esta es una estimación; no se han aplicado descuentos ni cerrado la vigencia. Se actualizan los intereses causados hasta la fecha.
          Se compensarán las cuotas de rifas, préstamos, actividades y ventas con el saldo disponible; cualquier saldo no cubierto permanecerá pendiente.
        </Alert>
        {preview.notices.map((notice) => <Alert key={notice} severity="warning" sx={{ mb: 1 }}>{notice}</Alert>)}
        {preview.blockers.map((blocker) => <Alert key={blocker} severity="error" sx={{ mb: 1 }}>{blocker}</Alert>)}
        <Typography variant="h6" sx={{ my: 2 }}>Vista previa de {preview.vigencia.year}</Typography>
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
              <TableCell>{item.member.firstName} {item.member.lastName}</TableCell>
              {previewColumns.map(([key]) => <TableCell key={key} align="right" sx={key.startsWith("total") || key === "finalAmount" ? { fontWeight: 700 } : undefined}>{money(item[key])}</TableCell>)}
            </TableRow>)}
              <TableRow sx={{ "& td": { fontWeight: 700, borderTop: 2, backgroundColor: "action.hover" } }}>
                <TableCell>Totales generales</TableCell>
                {previewColumns.map(([key]) => <TableCell key={key} align="right">{money(preview.items.reduce((sum, item) => sum + Number(item[key] || 0), 0))}</TableCell>)}
              </TableRow>
            </TableBody>
          </Table>
        </Card>
        <Alert severity="info" sx={{ mb: 2 }}>{preview.commissionNote}</Alert>
        <Button sx={{ my: 2 }} variant="contained" color="error" disabled={busy || preview.blockers.length > 0} onClick={() => setConfirm(true)}>
          Liquidar y cerrar vigencia
        </Button>
      </>}
    </>}
    <Typography variant="h6" sx={{ mt: 3, mb: 1 }}>Liquidaciones registradas</Typography>
    <Card sx={{ overflowX: "auto" }}><Table size="small">
      <TableHead>
        <TableRow>
          <TableCell rowSpan={2}>Vigencia</TableCell>
          {isAdmin && <TableCell rowSpan={2}>Socio</TableCell>}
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
        {historyColumns.map(([key]) => <TableCell key={key} align="right">
          {key === "totalPendingPayable" && item[key] == null ? "No disponible" : Object.hasOwn(item, key) ? money(item[key]) : "—"}
        </TableCell>)}
        <TableCell>{item.commissionNote || "Sin detalle histórico"}</TableCell>
      </TableRow>)}
      {history.items.length > 0 && <TableRow sx={{ "& td": { fontWeight: 700, borderTop: 2 } }}>
        <TableCell colSpan={isAdmin ? 2 : 1}>Total por concepto</TableCell>
        {historyColumns.map(([key]) => <TableCell key={key} align="right">
          {key === "totalPendingPayable" && history.totals?.[key] == null ? "No disponible" : Object.hasOwn(history.totals || {}, key) ? money(history.totals[key]) : "—"}
        </TableCell>)}
        <TableCell />
      </TableRow>}
      {!history.items.length && <TableRow><TableCell colSpan={historyColumns.length + (isAdmin ? 3 : 2)}>No hay liquidaciones registradas.</TableCell></TableRow>}
      </TableBody>
    </Table>
      <TablePagination component="div" count={history.total} page={page} rowsPerPage={20} rowsPerPageOptions={[20]} onPageChange={(_, value) => setPage(value)} labelDisplayedRows={({ from, to, count }) => `${from}–${to} de ${count}`} />
    </Card>
    <Dialog open={confirm} onClose={() => setConfirm(false)}>
      <DialogTitle>Confirmar liquidación</DialogTitle>
      <DialogContent>Se registrarán los descuentos y se cerrará la vigencia {preview?.vigencia.year}. Esta operación no se puede deshacer desde la aplicación.</DialogContent>
      <DialogActions><Button onClick={() => setConfirm(false)}>Cancelar</Button><Button color="error" onClick={closeVigencia}>Confirmar cierre</Button></DialogActions>
    </Dialog>
  </Box>;
}

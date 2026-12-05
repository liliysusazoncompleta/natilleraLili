import { useEffect, useState } from "react";
import {
  Alert, Autocomplete, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle,
  Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography
} from "@mui/material";
import { api } from "../api";
import { dateInputValue, formatDateValue } from "../localization";

const money = (value) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 }).format(Number(value));
const name = (member) => [member?.firstName, member?.lastName].filter(Boolean).join(" ");
const emptyForm = () => ({ productId: "", quantity: "1", initialPayment: "0", memberId: "" });
const emptyProduct = () => ({ name: "", unitCost: "", unitPrice: "0" });

export default function ActivitySales({ activity, isAdmin, onClose, onChanged }) {
  const [sales, setSales] = useState([]);
  const [members, setMembers] = useState([]);
  const [products, setProducts] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [cart, setCart] = useState([]);
  const [editing, setEditing] = useState(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [productForm, setProductForm] = useState(emptyProduct);
  const [editingProduct, setEditingProduct] = useState(null);
  const [paymentTarget, setPaymentTarget] = useState(null);
  const [payment, setPayment] = useState({ amount: "", observations: "" });
  const [editingPayment, setEditingPayment] = useState(null);
  const [paymentEditForm, setPaymentEditForm] = useState({ amount: "", paidAt: "", observations: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const selectedProduct = products.find((product) => product.id === form.productId);
  const editingSale = sales.find((sale) => sale.id === editing);
  const activePaymentTarget = sales.find((sale) => sale.id === paymentTarget?.id) || paymentTarget;
  const price = editingSale ? Number(editingSale.unitPrice) : Number(form.unitPrice || 0);
  const quantity = Number(form.quantity);
  const acquired = Number.isSafeInteger(quantity) && quantity > 0 ? quantity * price : 0;
  const cartTotal = cart.reduce((total, item) => total + item.unitPrice * item.quantity, 0);

  function addProductToCart() {
    if (!selectedProduct) {
      setError("Seleccione un producto para agregar a la venta");
      return;
    }
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      setError("La cantidad debe ser un entero positivo");
      return;
    }
    if (form.unitPrice.trim() === "" || !Number.isFinite(Number(form.unitPrice)) || Number(form.unitPrice) < 0) {
      setError("Ingrese un valor unitario válido para el producto");
      return;
    }
    setCart((current) => {
      const unitPrice = Number(form.unitPrice);
      const existing = current.find((item) => item.productId === selectedProduct.id && item.unitPrice === unitPrice);
      if (!existing) return [...current, { lineId: crypto.randomUUID(), productId: selectedProduct.id, quantity, unitPrice }];
      return current.map((item) => item === existing ? { ...item, quantity: item.quantity + quantity } : item);
    });
    setForm((current) => ({ ...current, productId: "", quantity: "1", unitPrice: "" }));
    setError("");
  }

  async function loadSales() {
    const { data } = await api.get(`/actividades/${activity.id}/ventas`);
    setSales(data.items);
  }

  async function loadProducts() {
    const { data } = await api.get(`/actividades/${activity.id}/productos`);
    setProducts(data.items);
  }

  useEffect(() => {
    async function load() {
      try {
        await loadSales();
        if (isAdmin) {
          await loadProducts();
          const all = [];
          let page = 1;
          let total;
          do {
            const { data } = await api.get("/socios", { params: { vigenciaId: activity.vigenciaId, status: "ACTIVO", page, pageSize: 100 } });
            all.push(...data.items);
            total = data.total;
            page += 1;
          } while (all.length < total);
          setMembers(all);
        }
      } catch (err) {
        setError(err.response?.data?.error || "No fue posible cargar las ventas");
      }
    }
    load();
  }, [activity.id, activity.vigenciaId, isAdmin]);

  async function saveSale(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      if (editing) {
        await api.put(`/actividades/${activity.id}/ventas/${editing}`, { quantity: Number(form.quantity) });
      } else {
        if (!cart.length) {
          setError("Agregue al menos un producto a la venta");
          return;
        }
        await api.post(`/actividades/${activity.id}/ventas`, {
          memberId: form.memberId,
          initialPayment: Number(form.initialPayment),
          items: cart.map(({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice }))
        });
      }
      setEditing(null);
      setCart([]);
      setForm(emptyForm());
      await loadSales();
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible guardar la venta");
    } finally { setSaving(false); }
  }

  async function saveProduct(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const payload = {
        ...productForm,
        unitCost: productForm.unitCost.trim() === "" ? "" : Number(productForm.unitCost),
        unitPrice: Number(productForm.unitPrice)
      };
      if (editingProduct) await api.put(`/actividades/${activity.id}/productos/${editingProduct}`, payload);
      else await api.post(`/actividades/${activity.id}/productos`, payload);
      setEditingProduct(null);
      setProductForm(emptyProduct());
      await loadProducts();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible guardar el producto");
    } finally { setSaving(false); }
  }

  async function removeSale(sale) {
    const paymentWarning = sale.payments.length
      ? ` También se eliminarán ${sale.payments.length} abono(s) registrados por ${money(sale.amountPaid)}.`
      : "";
    if (!window.confirm(`¿Eliminar la venta de "${sale.product}" de ${name(sale.member)}?${paymentWarning} Esta acción no se puede deshacer.`)) return;
    setError("");
    setSaving(true);
    try {
      await api.delete(`/actividades/${activity.id}/ventas/${sale.id}`);
      if (editing === sale.id) { setEditing(null); setForm(emptyForm()); }
      await loadSales();
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible eliminar la venta");
    } finally { setSaving(false); }
  }

  async function savePayment(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      if (editingPayment) {
        await api.patch(`/actividades/${activity.id}/ventas/${paymentTarget.id}/abonos/${editingPayment.id}`, {
          amount: Number(paymentEditForm.amount),
          paidAt: paymentEditForm.paidAt,
          observations: paymentEditForm.observations
        });
        setEditingPayment(null);
      } else {
        await api.post(`/actividades/${activity.id}/ventas/${paymentTarget.id}/abonos`, { amount: Number(payment.amount), observations: payment.observations });
        setPaymentTarget(null);
      }
      await loadSales();
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || (editingPayment ? "No fue posible modificar el abono" : "No fue posible registrar el abono"));
    } finally { setSaving(false); }
  }

  function editPayment(entry) {
    setEditingPayment(entry);
    setPaymentEditForm({
      amount: String(entry.amount),
      paidAt: dateInputValue(entry.paidAt, "America/Bogota"),
      observations: entry.observations || ""
    });
  }

  async function removePayment(entry) {
    if (!window.confirm(`¿Eliminar este abono de ${money(entry.amount)} registrado el ${formatDateValue(entry.paidAt, { timeZone: "America/Bogota" })}? El saldo pendiente de la venta aumentará.`)) return;
    setError("");
    setSaving(true);
    try {
      await api.delete(`/actividades/${activity.id}/ventas/${paymentTarget.id}/abonos/${entry.id}`);
      if (editingPayment?.id === entry.id) setEditingPayment(null);
      await loadSales();
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || "No fue posible eliminar el abono");
    } finally { setSaving(false); }
  }

  function editSale(sale) {
    setEditing(sale.id);
    setCart([]);
    setForm({ productId: "", quantity: String(sale.quantity), initialPayment: "0", memberId: sale.memberId });
  }

  return (
    <Dialog open onClose={() => !saving && onClose()} fullWidth maxWidth="lg">
      <DialogTitle>Ventas: {activity.name}</DialogTitle>
      <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
        {error && <Alert severity="error">{error}</Alert>}
        {isAdmin && activity.vigencia?.status === "ABIERTA" && (
          <Box component="form" onSubmit={saveSale} sx={{ display: "grid", gap: 2 }}>
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 2 }}>
            {editing ? <TextField label="Socio comprador" value={name(sales.find((sale) => sale.id === editing)?.member)} disabled /> : <Autocomplete
              options={members}
              value={members.find((member) => member.id === form.memberId) || null}
              onChange={(_event, member) => setForm((current) => ({ ...current, memberId: member?.id || "" }))}
              getOptionLabel={name}
              isOptionEqualToValue={(option, value) => option.id === value.id}
              renderInput={(params) => <TextField {...params} required label="Socio comprador" />}
            />}
            {editing ? <TextField label="Producto" value={editingSale?.product || ""} disabled /> : <Autocomplete
              options={products}
              value={selectedProduct || null}
              onChange={(_event, product) => setForm((current) => ({
                ...current,
                productId: product?.id || "",
                unitPrice: product ? String(product.unitPrice) : ""
              }))}
              getOptionLabel={(product) => `${product.name} — ${money(product.unitPrice)}`}
              isOptionEqualToValue={(option, value) => option.id === value.id}
              renderInput={(params) => <TextField {...params} required label="Producto" />}
            />}
            <TextField required type="number" label="Cantidad" inputProps={{ min: 1, step: 1 }} value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} />
            {editing
              ? <TextField label="Valor adquirido" value={money(acquired)} InputProps={{ readOnly: true }} />
              : <>
                  <TextField required type="number" label="Valor unitario del producto" inputProps={{ min: 0, step: "0.01" }} value={form.unitPrice} onChange={(event) => setForm((current) => ({ ...current, unitPrice: event.target.value }))} />
                  <TextField label="Total de este producto" value={money(acquired)} InputProps={{ readOnly: true }} />
                </>}
            {!editing && <Button type="button" variant="outlined" onClick={addProductToCart}>Agregar producto</Button>}
            {!editing && <TextField required type="number" label="Abono inicial de la compra" inputProps={{ min: 0, max: cartTotal, step: "0.01" }} value={form.initialPayment} onChange={(event) => setForm({ ...form, initialPayment: event.target.value })} />}
            <Button type="submit" variant="contained" disabled={saving || (!editing && !cart.length)}>{editing ? "Guardar cambios" : "Registrar venta"}</Button>
            {editing && <Button type="button" onClick={() => { setEditing(null); setForm(emptyForm()); }}>Cancelar edición</Button>}
            </Box>
            {!editing && cart.length > 0 && (
              <Box sx={{ overflowX: "auto" }}>
                <Typography variant="subtitle2">Productos de la venta</Typography>
                <Table size="small">
                  <TableHead><TableRow><TableCell>Producto</TableCell><TableCell>Cantidad</TableCell><TableCell>Precio unitario</TableCell><TableCell>Total</TableCell><TableCell>Acciones</TableCell></TableRow></TableHead>
                  <TableBody>{cart.map((item) => {
                    const product = products.find((entry) => entry.id === item.productId);
                    return (
                      <TableRow key={item.lineId}>
                        <TableCell>{product?.name || "Producto"}</TableCell>
                        <TableCell>{item.quantity}</TableCell>
                        <TableCell>{money(item.unitPrice)}</TableCell>
                        <TableCell>{money(item.unitPrice * item.quantity)}</TableCell>
                        <TableCell><Button size="small" color="error" type="button" onClick={() => setCart((current) => current.filter((entry) => entry.lineId !== item.lineId))}>Quitar</Button></TableCell>
                      </TableRow>
                    );
                  })}</TableBody>
                </Table>
                <Typography align="right" variant="subtitle1">Total de la venta: {money(cartTotal)}</Typography>
              </Box>
            )}
          </Box>
        )}
        {isAdmin && activity.vigencia?.status === "ABIERTA" && (
          <Button onClick={() => { setError(""); setCatalogOpen(true); }} sx={{ justifySelf: "start" }}>Administrar productos</Button>
        )}
        <Typography variant="caption" color="text.secondary">Los ingresos y costos de estas ventas se suman automáticamente a los valores generales de la actividad. No los registre nuevamente en esos campos.</Typography>
        <Box sx={{ overflowX: "auto" }}>
          <Table size="small">
            <TableHead><TableRow>{["Comprador", "Producto", "Cantidad", "Costo unitario", "Precio unitario", "Costo total", "Total vendido", "Abonado", "Saldo", "Acciones"].map((label) => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
            <TableBody>
              {sales.map((sale) => <TableRow key={sale.id}>
                <TableCell>{name(sale.member)}</TableCell><TableCell>{sale.product}</TableCell><TableCell>{sale.quantity}</TableCell>
                <TableCell>{money(sale.unitCost)}</TableCell><TableCell>{money(sale.unitPrice)}</TableCell><TableCell>{money(sale.totalCost)}</TableCell>
                <TableCell>{money(sale.amountDue)}</TableCell><TableCell>{money(sale.amountPaid)}</TableCell><TableCell>{money(sale.balance)}</TableCell>
                <TableCell>
                  <Button size="small" onClick={() => { setPaymentTarget(sale); setPayment({ amount: "", observations: "" }); setEditingPayment(null); }}>Abonos ({sale.payments.length})</Button>
                  {isAdmin && activity.vigencia?.status === "ABIERTA" && <Button size="small" onClick={() => editSale(sale)}>Editar</Button>}
                  {isAdmin && activity.vigencia?.status === "ABIERTA" && <Button size="small" color="error" onClick={() => removeSale(sale)}>Eliminar</Button>}
                </TableCell>
              </TableRow>)}
              {!sales.length && <TableRow><TableCell colSpan={10}>No hay ventas registradas.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </Box>
        {paymentTarget && (
          <Box component="form" onSubmit={savePayment} sx={{ display: "grid", gap: 2 }}>
            <Typography variant="subtitle1">{editingPayment ? "Modificar abono" : "Abonos"}: {activePaymentTarget.product} — {name(activePaymentTarget.member)} (saldo {money(activePaymentTarget.balance)})</Typography>
            {activePaymentTarget.payments.length ? (
              <Table size="small">
                <TableHead><TableRow><TableCell>Fecha</TableCell><TableCell>Valor</TableCell><TableCell>Observaciones</TableCell><TableCell>Registró</TableCell>{isAdmin && activity.vigencia?.status === "ABIERTA" && <TableCell>Acciones</TableCell>}</TableRow></TableHead>
                <TableBody>{activePaymentTarget.payments.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell>{formatDateValue(entry.paidAt, { timeZone: "America/Bogota" })}</TableCell>
                    <TableCell>{money(entry.amount)}</TableCell>
                    <TableCell>{entry.observations || "Sin observaciones"}</TableCell>
                    <TableCell>{name(entry.recordedBy)}</TableCell>
                    {isAdmin && activity.vigencia?.status === "ABIERTA" && <TableCell>
                      <Button size="small" onClick={() => editPayment(entry)}>Editar</Button>
                      <Button size="small" color="error" disabled={saving} onClick={() => removePayment(entry)}>Eliminar</Button>
                    </TableCell>}
                  </TableRow>
                ))}</TableBody>
              </Table>
            ) : <Typography variant="body2">Sin abonos.</Typography>}
            {editingPayment && (
              <>
                <Typography variant="subtitle2">Modificar abono</Typography>
                <TextField required type="number" label="Valor del abono" inputProps={{ min: 0.01, max: Number(activePaymentTarget.balance) + Number(editingPayment.amount), step: "0.01" }} value={paymentEditForm.amount} onChange={(event) => setPaymentEditForm({ ...paymentEditForm, amount: event.target.value })} />
                <TextField required type="date" label="Fecha del abono" InputLabelProps={{ shrink: true }} value={paymentEditForm.paidAt} onChange={(event) => setPaymentEditForm({ ...paymentEditForm, paidAt: event.target.value })} />
                <TextField label="Observaciones" value={paymentEditForm.observations} onChange={(event) => setPaymentEditForm({ ...paymentEditForm, observations: event.target.value })} />
                <Box sx={{ display: "flex", gap: 1 }}>
                  <Button type="submit" variant="contained" disabled={saving}>Guardar cambios</Button>
                  <Button onClick={() => setEditingPayment(null)} disabled={saving}>Cancelar</Button>
                </Box>
              </>
            )}
            {isAdmin && activity.vigencia?.status === "ABIERTA" && !editingPayment && activePaymentTarget.balance > 0 && <>
              <TextField required type="number" label="Valor del abono" inputProps={{ min: 0.01, max: activePaymentTarget.balance, step: "0.01" }} value={payment.amount} onChange={(event) => setPayment({ ...payment, amount: event.target.value })} />
              <TextField label="Observaciones" value={payment.observations} onChange={(event) => setPayment({ ...payment, observations: event.target.value })} />
              <Button type="submit" variant="contained" disabled={saving}>Registrar abono</Button>
            </>}
            <Button onClick={() => setPaymentTarget(null)}>Cerrar abonos</Button>
          </Box>
        )}
      </DialogContent>
      <DialogActions><Button onClick={onClose} disabled={saving}>Cerrar</Button></DialogActions>
      <Dialog open={catalogOpen} onClose={() => !saving && setCatalogOpen(false)} fullWidth maxWidth="md">
        <DialogTitle>Productos de {activity.name}</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "16px !important" }}>
          {error && <Alert severity="error">{error}</Alert>}
          <Typography variant="body2">Los cambios de precio o costo se aplican solo a ventas futuras.</Typography>
          <Box component="form" onSubmit={saveProduct} sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 2 }}>
            <TextField required label="Producto" inputProps={{ maxLength: 200 }} value={productForm.name} onChange={(event) => setProductForm((current) => ({ ...current, name: event.target.value }))} />
            <TextField type="number" label="Costo unitario (opcional)" helperText="Si se deja vacío, se registrará como $0." inputProps={{ min: 0, step: "0.01" }} value={productForm.unitCost} onChange={(event) => setProductForm((current) => ({ ...current, unitCost: event.target.value }))} />
            <TextField required type="number" label="Precio unitario de venta" inputProps={{ min: 0, step: "0.01" }} value={productForm.unitPrice} onChange={(event) => setProductForm((current) => ({ ...current, unitPrice: event.target.value }))} />
            <Button type="submit" variant="contained" disabled={saving}>{editingProduct ? "Guardar cambios" : "Registrar producto"}</Button>
            {editingProduct && <Button onClick={() => { setEditingProduct(null); setProductForm(emptyProduct()); }}>Cancelar edición</Button>}
          </Box>
          <Table size="small">
            <TableHead><TableRow><TableCell>Producto</TableCell><TableCell>Costo unitario</TableCell><TableCell>Precio unitario</TableCell><TableCell>Acciones</TableCell></TableRow></TableHead>
            <TableBody>
              {products.map((product) => <TableRow key={product.id}>
                <TableCell>{product.name}</TableCell><TableCell>{money(product.unitCost)}</TableCell><TableCell>{money(product.unitPrice)}</TableCell>
                <TableCell><Button size="small" onClick={() => { setEditingProduct(product.id); setProductForm({ name: product.name, unitCost: String(product.unitCost), unitPrice: String(product.unitPrice) }); }}>Modificar</Button></TableCell>
              </TableRow>)}
              {!products.length && <TableRow><TableCell colSpan={4}>No hay productos registrados para esta actividad.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </DialogContent>
        <DialogActions><Button onClick={() => { setCatalogOpen(false); setError(""); }} disabled={saving}>Cerrar</Button></DialogActions>
      </Dialog>
    </Dialog>
  );
}

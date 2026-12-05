import { useEffect, useState } from "react";
import { Alert, Box, Button, Card, CircularProgress, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import DownloadIcon from "@mui/icons-material/Download";
import PictureAsPdfIcon from "@mui/icons-material/PictureAsPdf";
import GridOnIcon from "@mui/icons-material/GridOn";
import { api } from "../api";
import FilterBar from "../components/FilterBar";

export default function Reports() {
  const [items, setItems] = useState([]);
  const [vigencias, setVigencias] = useState([]);
  const [filters, setFilters] = useState({ search: "", vigenciaId: "" });
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setLoading(true);
      api.get("/reportes", { params: filters }).then(({ data }) => setItems(data.items || [])).catch((err) => setError(err.response?.data?.error || "No fue posible cargar los reportes")).finally(() => setLoading(false));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [JSON.stringify(filters)]);

  useEffect(() => {
    api.get("/vigencias", { params: { pageSize: 100 } }).then(({ data }) => setVigencias(data.items || [])).catch(() => setVigencias([]));
  }, []);

  async function download(report, format) {
    setDownloading(`${report.id}-${format}`);
    setError("");
    try {
      const response = await api.get(`/reportes/${report.id}/export`, {
        params: { format, ...(filters.vigenciaId ? { vigenciaId: filters.vigenciaId } : {}) },
        responseType: "blob"
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${report.id}-${filters.vigenciaId || "general"}.${format === "excel" ? "xlsx" : "pdf"}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (downloadError) {
      setError(downloadError.response?.data?.error || "No fue posible descargar el reporte");
    } finally {
      setDownloading("");
    }
  }

  return (
    <Box>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 3 }}>
        <Typography variant="h4">Reportes</Typography>
        <DownloadIcon color="primary" />
      </Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <FilterBar
        filters={[
          { name: "search", label: "Buscar reporte" },
          { name: "vigenciaId", label: "Vigencia", options: vigencias.map((vigencia) => ({ value: vigencia.id, label: String(vigencia.year) })) }
        ]}
        value={filters}
        onChange={(name, value) => setFilters((current) => ({ ...current, [name]: value }))}
        onClear={() => setFilters({ search: "", vigenciaId: "" })}
      />
      {loading ? <CircularProgress /> : (
        <Card sx={{ overflowX: "auto" }}>
          <Table>
            <TableHead><TableRow>
              <TableCell>Nombre</TableCell>
              <TableCell>Formato</TableCell>
              <TableCell align="right">Descargas</TableCell>
            </TableRow></TableHead>
            <TableBody>
              {items.map((report) => (
                <TableRow key={report.id}>
                  <TableCell>{report.name}</TableCell>
                  <TableCell>PDF / Excel</TableCell>
                  <TableCell align="right">
                    <Button
                      size="small"
                      startIcon={<PictureAsPdfIcon />}
                      disabled={downloading === `${report.id}-pdf`}
                      onClick={() => download(report, "pdf")}
                    >{downloading === `${report.id}-pdf` ? "Preparando..." : "PDF"}</Button>
                    <Button
                      size="small"
                      startIcon={<GridOnIcon />}
                      disabled={downloading === `${report.id}-excel`}
                      onClick={() => download(report, "excel")}
                    >{downloading === `${report.id}-excel` ? "Preparando..." : "Excel"}</Button>
                  </TableCell>
                </TableRow>
              ))}
              {!items.length && <TableRow><TableCell colSpan={3} align="center">No hay reportes disponibles.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </Card>
      )}
    </Box>
  );
}

import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Alert, Box, Button, Card, CardContent, Container, IconButton, InputAdornment,
  Stack, TextField, Typography
} from "@mui/material";
import Visibility from "@mui/icons-material/Visibility";
import VisibilityOff from "@mui/icons-material/VisibilityOff";
import { api, apiConfig } from "../api";
import { useAuthStore } from "../store";

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const setSession = useAuthStore((state) => state.setSession);
  const [form, setForm] = useState({ email: "", password: "" });
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [showPassword, setShowPassword] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    const validationErrors = {};
    if (!form.email.trim()) validationErrors.email = "Este campo es obligatorio.";
    if (!form.password) validationErrors.password = "Este campo es obligatorio.";
    if (Object.keys(validationErrors).length) {
      setFieldErrors(validationErrors);
      return;
    }
    setFieldErrors({});
    try {
      const { data } = await api.post("/auth/login", form);
      setSession(data);
      navigate("/dashboard");
    } catch (err) {
      if (err.response?.status === 401) {
        setFieldErrors({ password: "Usuario o contraseña incorrectos." });
      } else {
        setError(err.response?.data?.error || "No fue posible iniciar sesión");
      }
    }
  }

  return (
    <Box sx={{
      minHeight: "100vh", display: "grid", placeItems: "center", p: { xs: 2, sm: 3 },
      background: "linear-gradient(135deg, #12372A, #1B5E45)"
    }}>
      <Container maxWidth={false} sx={{ width: "100%", maxWidth: "500px !important", p: "0 !important" }}>
        <Card sx={{
          width: "100%", bgcolor: "white", border: "2px solid #12372A",
          borderRadius: "30px", boxShadow: "0 16px 38px rgba(0,0,0,.24)"
        }}>
          <CardContent sx={{ p: { xs: 2.5, sm: 3.75 }, "&:last-child": { pb: { xs: 2.5, sm: 3.75 } } }}>
            <Box sx={{ textAlign: "center", mb: 2.5 }}>
              <Box
                component="img"
                src={`${import.meta.env.BASE_URL}ahorro-navideno-logo.png`}
                alt="Alcancía dorada con gorro de Navidad y moneda"
                sx={{ display: "block", width: "100%", maxWidth: 220, height: 165, objectFit: "contain", mx: "auto", mb: 0.5 }}
              />
              <Typography
                component="h1"
                variant="h5"
                fontWeight={800}
                sx={{ display: "inline-block", px: 1.5, py: 0.35, color: "#C62828", border: "1px solid #C62828" }}
              >
                AHORRO NAVIDEÑO
              </Typography>
              <Typography sx={{ mt: 0.75, color: "#4D5552", fontSize: 18 }}>
                Tu meta, tu ahorro, tu Navidad
              </Typography>
            </Box>
            {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
            {location.state?.message && <Alert severity="success" sx={{ mb: 2 }}>{location.state.message}</Alert>}
            <Box component="form" onSubmit={submit} noValidate>
              <Stack spacing={1.5}>
                <TextField
                  fullWidth
                  required
                  name="email"
                  label="Usuario"
                  placeholder="Correo o nombre de usuario"
                  autoComplete="username"
                  value={form.email}
                  error={Boolean(fieldErrors.email)}
                  helperText={fieldErrors.email || " "}
                  onChange={(event) => {
                    setForm({ ...form, email: event.target.value });
                    setFieldErrors((current) => ({ ...current, email: "", password: "" }));
                  }}
                  sx={{ "& .MuiOutlinedInput-root": { height: 55, borderRadius: 2, bgcolor: "white" } }}
                />
                <TextField
                  fullWidth
                  required
                  name="password"
                  label="Contraseña"
                  placeholder="Contraseña"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={form.password}
                  error={Boolean(fieldErrors.password)}
                  helperText={fieldErrors.password || " "}
                  onChange={(event) => {
                    setForm({ ...form, password: event.target.value });
                    setFieldErrors((current) => ({ ...current, password: "" }));
                  }}
                  sx={{ "& .MuiOutlinedInput-root": { height: 55, borderRadius: 2, bgcolor: "white" } }}
                  InputProps={{
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton
                          type="button"
                          aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
                          onClick={() => setShowPassword((visible) => !visible)}
                          onMouseDown={(event) => event.preventDefault()}
                          edge="end"
                        >
                          {showPassword ? <VisibilityOff /> : <Visibility />}
                        </IconButton>
                      </InputAdornment>
                    )
                  }}
                />
                <Button
                  fullWidth
                  variant="contained"
                  type="submit"
                  disabled={Boolean(apiConfig.error)}
                  sx={{
                    minHeight: 55, borderRadius: 2, fontWeight: 800, mt: 0.25,
                    "&:hover": { bgcolor: "#006400", transform: "translateY(-2px)" },
                    transition: "transform 150ms ease, background-color 150ms ease"
                  }}
                >
                  Iniciar sesión
                </Button>
              </Stack>
            </Box>
          </CardContent>
        </Card>
      </Container>
    </Box>
  );
}

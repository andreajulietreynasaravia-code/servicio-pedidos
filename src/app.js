import express from "express";
import cors from "cors";
import path from "path";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import pedidosRoutes from './routes/pedidos.routes.js';

dotenv.config();
const app = express();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Variables de entorno para CORS
const USUARIOS_SERVICE_URL = process.env.USUARIOS_SERVICE_URL || "http://localhost:3000";
const MENU_SERVICE_URL = process.env.MENU_SERVICE_URL || "http://localhost:4000";
const PEDIDOS_SERVICE_URL = process.env.PEDIDOS_SERVICE_URL || "http://localhost:4001";
const PAGOS_SERVICE_URL = process.env.PAGOS_SERVICE_URL || "http://localhost:4002";
const NOTIFICACIONES_SERVICE_URL = process.env.NOTIFICACIONES_SERVICE_URL || "http://localhost:4003";
const RESERVAS_SERVICE_URL = process.env.RESERVAS_SERVICE_URL || "http://localhost:4004";
const FRONTEND_SERVICE_URL = process.env.FRONTEND_SERVICE_URL || "http://localhost:5000";

app.use(cors({
  origin: [
    USUARIOS_SERVICE_URL,
    MENU_SERVICE_URL,
    PEDIDOS_SERVICE_URL,
    PAGOS_SERVICE_URL,
    NOTIFICACIONES_SERVICE_URL,
    RESERVAS_SERVICE_URL,
    FRONTEND_SERVICE_URL, // frontend centralizado
  ],
  credentials: true,
}));
app.use(express.json());

// Middleware de logging para debug
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    console.log(`🔍 [${req.method}] ${req.path} - ${req.originalUrl}`);
  }
  next();
});

// Rutas API (ANTES de las rutas estáticas para tener prioridad)
app.use("/api/pedidos", (req, res, next) => {
  console.log(`🚀 Router de pedidos recibió: ${req.method} ${req.path}`);
  next();
}, pedidosRoutes);

// Manejador 404 para rutas API no encontradas (debe devolver JSON)
// IMPORTANTE: Debe estar DESPUÉS de todas las rutas API pero ANTES de las estáticas
app.use("/api/*", (req, res) => {
  console.error(`❌ Ruta API no encontrada: ${req.method} ${req.originalUrl}`);
  res.status(404).json({
    ok: false,
    error: `Ruta no encontrada: ${req.method} ${req.originalUrl}`
  });
});

// 🔹 Rutas de frontend removidas - Frontend ahora está centralizado
// El frontend se sirve desde el servidor centralizado en /frontend

app.listen(process.env.PORT || 4001, () =>
  console.log(`✅ Servidor Pedidos corriendo en puerto ${process.env.PORT || 4001}`)
);

import express from "express";
import cors from "cors";
import videoRoutes from "./routes/videos.js";
import actorRoutes from "./routes/actors.js";
import uspRoutes from "./routes/usp.js";
import clientiRoutes from "./routes/clienti.js";
import metaRoutes from "./routes/meta.js";
import settingsRoutes from "./routes/settings.js";
import hookRoutes from "./routes/hooks.js";
import ghlRoutes from "./routes/ghl.js";

const app = express();

// Middleware
// In development accettiamo qualsiasi origin (incluso file:// per apertura diretta dell'HTML).
// In produzione si restringe a CORS_ORIGIN (es. https://app.edilflow.it).
const isDev = process.env.NODE_ENV !== "production";
app.use(cors({
  origin: isDev ? true : (process.env.CORS_ORIGIN || "http://localhost:3000"),
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
}));
app.use(express.json({ limit: "2mb" }));

// Routes
app.use("/api/videos", videoRoutes);
app.use("/api/actors", actorRoutes);
app.use("/api/usp", uspRoutes);
app.use("/api/clienti", clientiRoutes);
app.use("/api/meta", metaRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/hooks", hookRoutes);
app.use("/api/ghl", ghlRoutes);

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

export default app;

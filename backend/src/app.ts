import express from "express";
import cors from "cors";
import videoRoutes from "./routes/videos.js";
import actorRoutes from "./routes/actors.js";
import uspRoutes from "./routes/usp.js";
import clientiRoutes from "./routes/clienti.js";

const app = express();

// Middleware
app.use(cors({
  origin: process.env.CORS_ORIGIN || "http://localhost:3000",
  methods: ["GET", "POST", "PUT", "DELETE"],
}));
app.use(express.json({ limit: "2mb" }));

// Routes
app.use("/api/videos", videoRoutes);
app.use("/api/actors", actorRoutes);
app.use("/api/usp", uspRoutes);
app.use("/api/clienti", clientiRoutes);

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

export default app;

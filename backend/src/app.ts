import express from "express";
import cors from "cors";
import videoRoutes from "./routes/videos.js";
import actorRoutes from "./routes/actors.js";
import uspRoutes from "./routes/usp.js";

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Routes
app.use("/api/videos", videoRoutes);
app.use("/api/actors", actorRoutes);
app.use("/api/usp", uspRoutes);

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

export default app;

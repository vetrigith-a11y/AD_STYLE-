import { Router } from "express";

const router = Router();
const unavailable = (_req, res) => res.status(503).json({
  error: "The legacy Sigma/Mongo catalogue is disabled. Use the SQL website catalogue.",
  catalog: "unavailable",
});

router.get("/categories", unavailable);
router.get("/products", unavailable);
router.get("/products/:id", unavailable);

export default router;

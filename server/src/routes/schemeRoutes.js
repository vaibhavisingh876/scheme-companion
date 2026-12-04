import express from "express";
import { getAllSchemes } from "../controllers/schemecontroller.js";

const router = express.Router();

// GET /api/schemes — paginated list of active schemes
router.get("/", getAllSchemes);

export default router;

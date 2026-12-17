import express from "express";
import { loginController, logoutController, meController, registerController } from "../controllers/auth.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { asyncHandler } from "../middleware/error.js";
import { loginRateLimiter } from "../middleware/rateLimit.middleware.js";

const authRouter = express.Router();

authRouter.post("/register", registerController);
authRouter.post("/login", asyncHandler(loginRateLimiter), loginController);
authRouter.post("/logout", logoutController);
authRouter.get("/me", requireAuth, meController);

export default authRouter;

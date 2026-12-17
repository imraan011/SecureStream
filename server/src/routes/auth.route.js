import express from "express";
import { loginController, logoutController, meController, registerController } from "../controllers/auth.controller.js";
import { createAuthMiddleware } from "../middleware/auth.middleware.js";

const authRouter = express.Router();

authRouter.post("/register", registerController);
authRouter.post("/login", loginController);
authRouter.post("/logout", logoutController);
authRouter.get("/me",createAuthMiddleware, meController);

export default authRouter;

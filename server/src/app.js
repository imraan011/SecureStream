import express from "express";
import cookieParser from "cookie-parser";
import authRouter from "./routes/auth.route.js";
import { errorHandler } from "./middleware/error.js";

const app = express();

app.use(express.json());
app.use(cookieParser());
app.use(express.urlencoded({ extended: true }));

app.get("/health", (req, res) => {
    res.status(200).json({ status: true, message: "Server is healthy" });
});

app.use("/api/auth", authRouter);
app.use(errorHandler);

export default app;

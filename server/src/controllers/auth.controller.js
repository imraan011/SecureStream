import bcrypt from "bcrypt";
import User from "../models/user.model.js";
import jwt from 'jsonwebtoken'
import { clearFailedLogins, recordFailedLogin } from "../middleware/rateLimit.middleware.js";

export async function registerController(req, res) {
    try {
        const { name, email, password } = req.body;

        const existingUser = await User.findOne({ email });

        if (existingUser) {
            return res.status(400).json({
                message: "User already exists",
            });
        }
        const passwordHash = await bcrypt.hash(password, 12);

        const userCount = await User.countDocuments();

        const user = new User({
            name,
            email,
            passwordHash,
            role: userCount === 0 ? "admin" : "viewer", // First user is admin, others are viewers
        });

        await user.save();

        return res.status(201).json({
            message: "User registered successfully",
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
            },
        });
    } catch (error) {
        return res.status(500).json({
            message: "Internal server error",
            error: error.message,
        });
    }
}
export async function loginController(req, res) {
    try {
        const { email, password } = req.body;

        const user = await User.findOne({ email });

        if (!user) {
            await recordFailedLogin(req);
            return res.status(401).json({
                message: "User not exist",
            });
        }
        const isMatch = await bcrypt.compare(password, user.passwordHash);

        if (!isMatch) {
            await recordFailedLogin(req);
            return res.status(401).json({
                message: "Invalid password",
            });
        }
        await clearFailedLogins(req);
        const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: "7d" });

        res.cookie("token", token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 7 * 24 * 60 * 60 * 1000,
        });

        return res.status(200).json({
            message: "Login successful",
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
            },
        });
    } catch (error) {
        return res.status(500).json({
            message: "Internal server error",
            error: error.message,
        });
    }
}
export async function logoutController(req, res) {
    try {
        res.clearCookie("token", {
            httpOnly: true,
            sameSite: "lax",
            path: "/",
        });

        return res.status(200).json({
            message: "Logout successful",
        });
    } catch (error) {
        return res.status(500).json({
            message: "Internal server error",
            error: error.message,
        });
    }
}
export async function meController(req, res) {
    try {
        const token = req.cookies.token;

        if (!token) {
            return res.status(401).json({
                message: "Unauthorized",
            });
        }
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        const user = await User.findById(decoded.id);
        if (!user) {
            return res.status(401).json({
                message: "Unauthorized",
            });
        }

        return res.status(200).json({
            message: "User data retrieved successfully",
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
            },
        });
    } catch (error) {
        return res.status(500).json({
            message: "Internal server error",
            error: error.message,
        });
    }
}

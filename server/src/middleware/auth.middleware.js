import jwt from "jsonwebtoken";

/**
 * Verifies the JWT from the `token` cookie and attaches the decoded payload to `req.user`.
 * Returns 401 if the token is missing, invalid, or expired.
 */
export function requireAuth(req, res, next) {
    const token = req.cookies?.token;

    if (!token) {
        return res.status(401).json({
            success: false,
            error: { message: "Unauthorized" },
        });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        req.user = decoded;
        return next();
    } catch {
        // token expired ya invalid hone par 401 bhejna hai
        return res.status(401).json({
            success: false,
            error: { message: "Invalid or expired token" },
        });
    }
}

/**
 * Ensures the authenticated user has the `admin` role.
 * Must be used after `requireAuth`.
 */
export function requireAdmin(req, res, next) {
    if (!req.user) {
        return res.status(401).json({
            success: false,
            error: { message: "Unauthorized" },
        });
    }

    if (req.user.role !== "admin") {
        return res.status(403).json({
            success: false,
            error: { message: "Forbidden: Admin access required" },
        });
    }

    return next();
}

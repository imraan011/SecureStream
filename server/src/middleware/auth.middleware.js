import jwt from "jsonwebtoken";

export function createAuthMiddleware(req, res, next) {
    try {
        const token = req.cookies.token;

        if (!token) {
            return res.status(401).json({
                message: "Unauthorized",
            });
        }
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        req.user = decoded;
        next();
    } catch (error) {
        return res.status(500).json({
            message: "Invalid token or expired",
            error: error.message,
        });
    }
}

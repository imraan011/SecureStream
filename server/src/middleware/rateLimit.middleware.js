import redis from "../db/redis.js";

const MAX_LOGIN_ATTEMPTS = 5;
const WINDOW_SECONDS = 15 * 60;

function getLoginKey(req) {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    return email ? `login_attempts:${ip}:${email}` : `login_attempts:${ip}`;
}

/**
 * Blocks login requests with HTTP 429 once 5 failed attempts have been recorded in the window.
 */
export async function loginRateLimiter(req, res, next) {
    const key = getLoginKey(req);
    const attempts = Number(await redis.get(key)) || 0;

    if (attempts >= MAX_LOGIN_ATTEMPTS) {
        const ttl = await redis.ttl(key);
        if (ttl > 0) {
            res.set("Retry-After", String(ttl));
        }

        return res.status(429).json({
            success: false,
            error: {
                message: "Too many failed login attempts. Please try again later.",
                code: "RATE_LIMIT_EXCEEDED",
            },
        });
    }

    return next();
}

/**
 * Increments the failed login counter in Redis and sets the window TTL on first failure.
 */
export async function recordFailedLogin(req) {
    const key = getLoginKey(req);
    const count = await redis.incr(key);
    if (count === 1) {
        await redis.expire(key, WINDOW_SECONDS);
    }
    return count;
}

/**
 * Clears the failed login counter after a successful login.
 */
export async function clearFailedLogins(req) {
    await redis.del(getLoginKey(req));
}

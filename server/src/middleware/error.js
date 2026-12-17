/**
 * Wraps an async Express route handler and forwards any rejected promise to `next()`.
 */
export function asyncHandler(fn) {
    return (req, res, next) => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
}

/**
 * Validates `req[source]` (default: "body") against a Zod schema.
 * Replaces `req[source]` with the parsed/coerced data on success.
 */
export function validate(schema, source = "body") {
    return (req, res, next) => {
        const result = schema.safeParse(req[source]);
        if (!result.success) {
            const message = result.error.issues
                .map((issue) => `${issue.path.join(".") || source}: ${issue.message}`)
                .join(", ");

            return res.status(400).json({
                success: false,
                error: { message, code: "VALIDATION_ERROR" },
            });
        }

        req[source] = result.data;
        return next();
    };
}

/**
 * Global Express error-handling middleware.
 * Normalizes known errors (Zod, Mongoose, custom statusCode) into a consistent JSON shape.
 */
export function errorHandler(err, req, res, _next) {
    let statusCode = err.statusCode || err.status || 500;
    let message = err.message || "Internal server error";
    let code = err.code;

    if (err.name === "ZodError") {
        statusCode = 400;
        code = "VALIDATION_ERROR";
        message = err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ");
    } else if (err.name === "ValidationError") {
        statusCode = 400;
        code = "VALIDATION_ERROR";
    } else if (err.name === "CastError") {
        statusCode = 400;
        code = "INVALID_ID";
        message = `Invalid ${err.path}: ${err.value}`;
    } else if (err.code === 11000) {
        statusCode = 409;
        code = "DUPLICATE_KEY";
        const field = Object.keys(err.keyValue || {})[0] || "field";
        message = `${field} already exists`;
    }

    // production me 500 error ka internal message client ko nahi dikhana
    if (statusCode === 500 && process.env.NODE_ENV === "production") {
        message = "Internal server error";
    }

    return res.status(statusCode).json({
        success: false,
        error: {
            message,
            ...(code ? { code: String(code) } : {}),
        },
    });
}

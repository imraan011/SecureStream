import "dotenv/config";
import path from "path";

const ROOT_DIR = process.cwd();

export const config = {
    port: process.env.PORT || 3000,
    mongoUri: process.env.MONGODB_URI,
    redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
    dataDir: path.resolve(ROOT_DIR, "data"),
    uploadDir: path.resolve(ROOT_DIR, "data/uploads"),
    outputDir: path.resolve(ROOT_DIR, "data/output"),
};

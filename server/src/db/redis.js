import "dotenv/config";
import Redis from "ioredis";

export const redis =
    process.env.NODE_ENV === "test"
        ? new MockRedis()
        : new Redis({
              host: process.env.REDIS_HOST,
              port: Number(process.env.REDIS_PORT),
              password: process.env.REDIS_PASSWORD,
          });

if (process.env.NODE_ENV !== "test") {
    redis.on("connect", () => {
        console.log("Redis connected successfully");
    });

    redis.on("error", (err) => {
        console.error("Redis connection error:", err.message);
    });
}

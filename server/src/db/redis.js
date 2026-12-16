import Redis from "ioredis";
import "dotenv/config";

const redis = new Redis(config.redisUrl);

export default redis;
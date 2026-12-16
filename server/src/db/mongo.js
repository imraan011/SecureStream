import mongoose from "mongoose";
import { config } from "../config/index.js";

const connectMongoDB = async () => {
    try {
        await mongoose.connect(config.mongoUri);
        console.log("MongoDB connected successfully");
    } catch (error) {
        console.error("MongoDB connection failed:", error.message);
        throw error;
    }
};

export default connectMongoDB;
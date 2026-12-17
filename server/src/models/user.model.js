import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
    {
        name: { type: String, required: true },
        email: { type: String, required: true, unique: true, lowercase: true },
        passwordHash: { type: String, required: true },
        role: { type: String, enum: ["admin", "viewer"], default: "viewer" },
        maxDevices: { type: Number, default: 2 },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
);

export default mongoose.model("User", userSchema);

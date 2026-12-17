
import mongoose from "mongoose";

const renditionSchema = new mongoose.Schema(
    {
        resolution: { type: Number, required: true },
        width: Number,
        height: Number,
        playlistPath: String,
        status: {
            type: String,
            enum: ["pending", "processing", "ready", "failed"],
            default: "pending",
        },
    },
    { _id: false },
);

const pipelineSchema = new mongoose.Schema(
    {
        stage: { type: String, required: true },
        status: {
            type: String,
            enum: ["pending", "processing", "completed", "failed"],
            default: "pending",
        },
        errorMessage: { type: String, default: null },
    },
    { _id: false },
);

const videoSchema = new mongoose.Schema(
    {
        title: {
            type: String,
            required: true,
            trim: true,
        },
        description: {
            type: String,
            default: "",
        },
        owner: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        originalFileName: {
            type: String,
            required: true,
        },
        sourcePath: {
            type: String,
            required: true,
        },
        duration: { type: Number, default: 0 },
        width: { type: Number, default: 0 },
        height: { type: Number, default: 0 },
        status: {
            type: String,
            enum: ["uploaded", "processing", "ready", "failed"],
            default: "uploaded",
        },
        resolutions: {
            type: [Number],
            default: [],
        },
        renditions: {
            type: [renditionSchema],
            default: [],
        },
        pipeline: {
            type: [pipelineSchema],
            default: [],
        },
        errorMessage: {
            type: String,
            default: null,
        },
    },
    { timestamps: true },
);

// Indexes
videoSchema.index({ owner: 1, createdAt: -1 });
videoSchema.index({ status: 1, createdAt: -1 });

export default mongoose.model("Video", videoSchema);

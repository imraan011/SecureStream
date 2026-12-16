import "dotenv/config";
import connectMongoDB from "./src/db/mongo.js";
import { config } from "./src/config/index.js";
import { app } from "./src/app.js";

const startServer = async () => {
    try {
        await connectMongoDB();

        app.listen(config.port, () => {
            console.log(`Server running on port ${config.port}`);
        });
    } catch (error) {
        console.error("Server startup failed:", error.message);
        process.exit(1);
    }
};

startServer();

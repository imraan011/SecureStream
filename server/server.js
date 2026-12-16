import { app } from "./src/app.js";
import { connectmongodb } from "./src/db/mongodb.js";
import "dotenv/config";

connectmongodb();

app.listen(3000, () => {
    console.log("Server is running on port 3000");
});

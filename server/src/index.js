import mongoose from "mongoose";
import app from "./app.js";
import { assertRuntimeConfig, env } from "./config/env.js";
import AdminUser from "./models/AdminUser.js";

async function start() {
  assertRuntimeConfig();
  await mongoose.connect(env.mongoUri);
  console.info(`MongoDB connected (${mongoose.connection.name}).`);
  if (!(await AdminUser.exists({}))) {
    console.warn("No admin accounts exist yet. Create the owner account with:\n  npm run create-admin -- --email you@example.com --name \"Your Name\"");
  }
  app.listen(env.port, () => console.info(`AD STYLE admin API listening on http://localhost:${env.port}`));
}

start().catch((error) => {
  console.error("Unable to start the AD STYLE admin API:\n", error.message || error);
  process.exitCode = 1;
});

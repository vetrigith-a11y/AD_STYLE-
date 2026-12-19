import mongoose from "mongoose";
import app from "./app.js";
import { assertRuntimeConfig, env } from "./config/env.js";
import { adminAuthRepository } from "./services/adminAuthRepository.js";

async function start() {
  assertRuntimeConfig();
  await mongoose.connect(env.mongoUri);
  console.info(`MongoDB connected (${mongoose.connection.name}).`);
  try {
    if (!(await adminAuthRepository.countUsers())) {
      console.warn("No admin accounts exist in AD_STYLE_ADMIN_AUTH. Provision an approved owner account with the create-admin utility.");
    }
  } catch (error) {
    if (error.status !== 503) throw error;
    console.error("Admin authentication SQL is unavailable; admin authentication and protected admin routes will fail closed.");
  }
  app.listen(env.port, () => console.info(`AD STYLE admin API listening on http://localhost:${env.port}`));
}

start().catch((error) => {
  console.error("Unable to start the AD STYLE admin API:\n", error.message || error);
  process.exitCode = 1;
});

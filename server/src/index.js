import mongoose from "mongoose";
import app from "./app.js";
import { assertRuntimeConfig, env } from "./config/env.js";
import { assertCommerceFlagsConsistent, customerCommerceSqlEnabled } from "./config/customerCommerce.js";
import { adminAuthRepository, closeAdminAuthPool } from "./services/adminAuthRepository.js";
import { closeCommercePool } from "./services/commerceSql.js";
import { customerCommerceSql } from "./services/customerCommerceSql.js";
import { createGracefulShutdown } from "./services/gracefulShutdown.js";
import { closePool as closeSigmaPool } from "./services/sqlServer.js";
import { closeWebPool } from "./services/webDb.js";
import { createReservationExpiryScheduler } from "./services/reservationExpiryScheduler.js";
import { attachStartupStage } from "./utils/safeStartupError.js";

export async function startApi({ port = env.port, appInstance = app } = {}) {
  let server = null;
  let stopReservationExpiry = () => {};
  const shutdown = createGracefulShutdown({
    getServer: () => server,
    stopScheduler: () => stopReservationExpiry(),
    closeResources: [
      closeAdminAuthPool,
      closeCommercePool,
      closeSigmaPool,
      closeWebPool,
      () => mongoose.disconnect(),
    ],
  });

  let stage = "runtime-config";
  try {
    assertRuntimeConfig();
    stage = "commerce-flags";
    assertCommerceFlagsConsistent();
    stage = "mongodb-connect";
    await mongoose.connect(env.mongoUri);
    console.info(`MongoDB connected (${mongoose.connection.name}).`);
    stage = "admin-auth-check";
    try {
      if (!(await adminAuthRepository.countUsers())) {
        console.warn("No admin accounts exist in AD_STYLE_ADMIN_AUTH. Provision an approved owner account with the create-admin utility.");
      }
    } catch (error) {
      if (error.status !== 503) throw error;
      console.error("Admin authentication SQL is unavailable; admin authentication and protected admin routes will fail closed.");
    }

    stage = "http-listen";
    server = appInstance.listen(port, () => console.info(`AD STYLE admin API listening on http://localhost:${port}`));
    await new Promise((resolve, reject) => {
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      const onError = (error) => {
        server.off("listening", onListening);
        reject(error);
      };
      server.once("listening", onListening);
      server.once("error", onError);
      if (server.listening) onListening();
    });

    stage = "reservation-scheduler";
    if (customerCommerceSqlEnabled()) {
      stopReservationExpiry = createReservationExpiryScheduler({
        expireDue: (now) => customerCommerceSql.expireDueReservations(now),
      }).start();
    }
    return { server, shutdown };
  } catch (error) {
    attachStartupStage(error, stage);
    try {
      await shutdown();
    } catch (shutdownError) {
      const aggregate = new AggregateError([error, shutdownError], "API startup failed and cleanup was incomplete.");
      attachStartupStage(aggregate, stage);
      throw aggregate;
    }
    throw error;
  }
}

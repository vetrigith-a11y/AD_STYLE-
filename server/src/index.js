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

  try {
    assertRuntimeConfig();
    assertCommerceFlagsConsistent();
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

    if (customerCommerceSqlEnabled()) {
      stopReservationExpiry = createReservationExpiryScheduler({
        expireDue: (now) => customerCommerceSql.expireDueReservations(now),
      }).start();
    }
    return { server, shutdown };
  } catch (error) {
    try {
      await shutdown();
    } catch (shutdownError) {
      throw new AggregateError([error, shutdownError], "API startup failed and cleanup was incomplete.");
    }
    throw error;
  }
}

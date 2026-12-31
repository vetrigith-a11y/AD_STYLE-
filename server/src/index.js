import mongoose from "mongoose";
import app from "./app.js";
import { assertRuntimeConfig, env } from "./config/env.js";
import { assertCommerceFlagsConsistent, customerCommerceSqlEnabled, offlineCloudCheckoutEnabled, offlineSyncSchedulerEnabled } from "./config/customerCommerce.js";
import { adminAuthRepository, closeAdminAuthPool } from "./services/adminAuthRepository.js";
import { closeCommercePool } from "./services/commerceSql.js";
import { cloudCheckoutService } from "./services/cloudCheckoutService.js";
import { customerCommerceSql } from "./services/customerCommerceSql.js";
import { createGracefulShutdown } from "./services/gracefulShutdown.js";
import { createOfflineOrderSyncScheduler } from "./services/offlineOrderSyncScheduler.js";
import { offlineOrderSyncService } from "./services/offlineOrderSyncService.js";
import { warmPublicCatalogCache } from "./routes/publicWebsite.js";
import { closePool as closeSigmaPool } from "./services/sqlServer.js";
import { closeSigmaCustomerPool } from "./services/sigmaCustomerSql.js";
import { closeWebPool } from "./services/webDb.js";
import { createReservationExpiryScheduler } from "./services/reservationExpiryScheduler.js";
import { attachStartupStage } from "./utils/safeStartupError.js";

export async function startApi({ port = env.port, appInstance = app } = {}) {
  let server = null;
  let stopReservationExpiry = () => {};
  let stopCloudReservationExpiry = () => {};
  let stopOfflineOrderSync = () => {};
  const shutdown = createGracefulShutdown({
    getServer: () => server,
    stopScheduler: () => {
      stopReservationExpiry();
      stopCloudReservationExpiry();
      stopOfflineOrderSync();
    },
    closeResources: [
      closeAdminAuthPool,
      closeCommercePool,
      closeSigmaPool,
      closeSigmaCustomerPool,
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
    await mongoose.connect(env.mongoUri, {
      maxPoolSize: 25,
      minPoolSize: 1,
      serverSelectionTimeoutMS: 10_000,
      socketTimeoutMS: 45_000,
    });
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
    if (offlineCloudCheckoutEnabled()) {
      stopCloudReservationExpiry = createReservationExpiryScheduler({
        expireDue: (now) => cloudCheckoutService.expireDueReservations(now),
        onExpired: (count) => {
          if (count > 0) console.info(`Expired ${count} cloud fallback reservation${count === 1 ? "" : "s"}.`);
        },
        onError: (error) => console.error("Cloud fallback reservation expiry failed.", error),
      }).start();
    }
    if (offlineSyncSchedulerEnabled()) {
      stopOfflineOrderSync = createOfflineOrderSyncScheduler({
        syncBatch: (opts) => offlineOrderSyncService.syncPendingBatch(opts),
      }).start();
    }
    if (process.env.AD_STYLE_TEST_MODE !== "1") {
      setTimeout(() => { warmPublicCatalogCache().catch(() => {}); }, 250).unref?.();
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

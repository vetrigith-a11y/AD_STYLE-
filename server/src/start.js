import { TailscaleSupervisor, tailscaleEnabled } from "./services/tailscaleSupervisor.js";
import { installShutdownSignalHandlers } from "./services/gracefulShutdown.js";
import { formatStartupError } from "./utils/safeStartupError.js";

let supervisor;
let apiRuntime;
let shutdownRequested = false;
let shutdownPromise;
let finishStartup;
const startupFinished = new Promise((resolve) => { finishStartup = resolve; });

function shutdown() {
  shutdownRequested = true;
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    const failures = [];
    try {
      await supervisor?.stop();
    } catch (error) {
      failures.push(error);
    }
    await startupFinished;
    try {
      await apiRuntime?.shutdown();
    } catch (error) {
      failures.push(error);
    }
    try {
      await supervisor?.stop();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length) {
      throw new AggregateError(failures, "Backend shutdown was incomplete.");
    }
  })();
  return shutdownPromise;
}

installShutdownSignalHandlers({
  shutdown,
  onSignal: (signal) => console.info(`Received ${signal}; shutting down gracefully.`),
  onComplete: () => { process.exitCode = 0; },
  onError: (error) => {
    console.error("Backend shutdown failed.", { name: error.name });
    process.exitCode = 1;
  },
});

async function start() {
  let stage = "init";
  try {
    if (shutdownRequested) return;
    if (tailscaleEnabled()) {
      stage = "tailscale-config";
      supervisor = new TailscaleSupervisor();
      stage = "tailscale-start";
      await supervisor.start();
    }
    if (!shutdownRequested) {
      stage = "api-import";
      const { startApi } = await import("./index.js");
      stage = "api-start";
      apiRuntime = await startApi();
    }
  } catch (error) {
    if (!shutdownRequested) {
      console.error("Backend startup failed.", formatStartupError(error, { fallbackStage: stage }));
      process.exitCode = 1;
      try {
        await supervisor?.stop();
      } catch {
        console.error("Tailscale supervisor cleanup failed after startup error.");
      }
    }
  } finally {
    finishStartup();
  }
  if (shutdownRequested) await shutdown();
}

void start();

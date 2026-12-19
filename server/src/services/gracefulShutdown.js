export function closeHttpServer(server, { timeoutMs = 10_000 } = {}) {
  if (!server || !server.listening) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let timer;
    server.close((error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    });
    server.closeIdleConnections?.();
    timer = setTimeout(() => server.closeAllConnections?.(), timeoutMs);
  });
}

export function createGracefulShutdown({
  server,
  getServer,
  stopScheduler = async () => {},
  closeResources = [],
  stopSupervisor = async () => {},
  timeoutMs = 10_000,
} = {}) {
  let shutdownPromise;

  return function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      const failures = [];
      const operations = [
        stopScheduler,
        () => closeHttpServer(getServer ? getServer() : server, { timeoutMs }),
        ...closeResources,
        stopSupervisor,
      ];
      for (const operation of operations) {
        try {
          await operation();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) {
        throw new AggregateError(failures, "One or more runtime resources failed to shut down cleanly.");
      }
    })();
    return shutdownPromise;
  };
}

export function installShutdownSignalHandlers({
  processObject = process,
  shutdown,
  onSignal = () => {},
  onComplete = () => {},
  onError = () => {},
} = {}) {
  if (typeof shutdown !== "function") throw new TypeError("Shutdown signal handling requires a shutdown function.");
  const handlers = new Map();
  for (const signal of ["SIGTERM", "SIGINT"]) {
    const handler = () => {
      onSignal(signal);
      void Promise.resolve()
        .then(shutdown)
        .then(onComplete, onError);
    };
    handlers.set(signal, handler);
    processObject.once(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) processObject.off(signal, handler);
  };
}

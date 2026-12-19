export function assertLocalTestMongoUri(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error("MongoDB tests require a valid loopback test URI.");
  }
  const database = decodeURIComponent(parsed.pathname.slice(1));
  if (
    parsed.protocol !== "mongodb:"
    || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
    || !/test/i.test(database)
    || (parsed.port && parsed.port !== "27017")
    || parsed.username
    || parsed.password
    || parsed.search
  ) {
    throw new Error("MongoDB tests may use only the standard local endpoint and a test database.");
  }
}

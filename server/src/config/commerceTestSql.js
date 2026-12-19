const TEST_DATABASE = "AD_STYLE_COMMERCE_TEST";
const TEST_LOGIN = "adstyle_commerce_test_operator";

function validPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

export function commerceTestSqlConnectionConfig(source = process.env) {
  const server = source.COMMERCE_TEST_SQL_SERVER;
  const port = validPort(source.COMMERCE_TEST_SQL_PORT);
  const database = source.COMMERCE_TEST_SQL_DATABASE;
  const user = source.COMMERCE_TEST_SQL_USER;
  const password = source.COMMERCE_TEST_SQL_PASSWORD;

  if (!server || !port || database !== TEST_DATABASE || user !== TEST_LOGIN || !password) {
    throw new Error("Commerce test SQL configuration is incomplete or does not target the approved test database.");
  }
  if (server !== "127.0.0.1") {
    throw new Error("Commerce test SQL endpoint must use the dedicated loopback-only test instance.");
  }

  const productionServer = source.WEB_SQL_SERVER || source.SQL_SERVER;
  const productionPort = validPort(source.WEB_SQL_PORT || source.SQL_PORT);
  if (
    productionServer
    && productionServer.toLowerCase() === server.toLowerCase()
    && productionPort === port
  ) {
    throw new Error("Commerce test SQL endpoint must be isolated from the configured website SQL endpoint.");
  }

  return {
    server,
    port,
    database: TEST_DATABASE,
    user: TEST_LOGIN,
    password,
    options: {
      encrypt: true,
      trustServerCertificate: false,
      appName: "AD STYLE commerce test operator",
    },
    pool: { max: 1, min: 0, idleTimeoutMillis: 10_000 },
    connectionTimeout: 10_000,
    requestTimeout: 30_000,
  };
}

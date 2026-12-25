process.env.NODE_ENV = "test";
process.env.AD_STYLE_TEST_MODE = "1";

const clear = (prefix) => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith(prefix)) delete process.env[key];
  }
};

const requireLocalDatabase = (prefix, database) => {
  const server = process.env[`${prefix}_SERVER`];
  const configuredDatabase = process.env[`${prefix}_DATABASE`];
  const port = Number(process.env[`${prefix}_PORT`]);
  const user = process.env[`${prefix}_USER`];
  const password = process.env[`${prefix}_PASSWORD`];
  if (
    server !== "127.0.0.1"
    || configuredDatabase !== database
    || !Number.isInteger(port)
    || port < 1
    || port > 65535
    || !user
    || !password
    || process.env[`${prefix}_DISPOSABLE`] !== "YES"
  ) {
    throw new Error(`${prefix} must target its approved loopback disposable database.`);
  }
  return { server, database: configuredDatabase, port, user, password };
};

const sigmaIntegration = process.env.SIGMA_SQL_INTEGRATION === "1";
const websiteIntegration = process.env.WEBSITE_SQL_INTEGRATION === "1";
const adminAuthIntegration = process.env.ADMIN_AUTH_SQL_INTEGRATION === "1";
const commerceTestIntegration = process.env.COMMERCE_TEST_SQL_INTEGRATION === "1";

clear("SQL_");
clear("WEB_SQL_");
clear("ADMIN_AUTH_SQL_");
clear("COMMERCE_TEST_SQL_");
clear("TAILSCALE_");
delete process.env.MONGODB_URI;

if (process.env.TEST_MONGODB_URI) {
  let mongo;
  try {
    mongo = new URL(process.env.TEST_MONGODB_URI);
  } catch {
    throw new Error("TEST_MONGODB_URI must be a valid loopback test URI.");
  }
  const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
  const database = decodeURIComponent(mongo.pathname.slice(1));
  if (mongo.protocol !== "mongodb:" || !localHosts.has(mongo.hostname) || !/test/i.test(database)) {
    throw new Error("TEST_MONGODB_URI must use a loopback MongoDB host and a test database.");
  }
  if ((mongo.port && mongo.port !== "27017") || mongo.username || mongo.password || mongo.search) {
    throw new Error("TEST_MONGODB_URI must use the standard local MongoDB port without remote connection options.");
  }
}

if (sigmaIntegration) {
  const target = requireLocalDatabase("SIGMA_TEST_SQL", "AD_STYLES2026_TEST");
  Object.assign(process.env, {
    SQL_SERVER: target.server,
    SQL_PORT: String(target.port),
    SQL_DATABASE: target.database,
    SQL_USER: target.user,
    SQL_PASSWORD: target.password,
    SQL_ENCRYPT: "true",
    SIGMA_SQL_DISPOSABLE: "YES",
  });
} else {
  delete process.env.SIGMA_SQL_DISPOSABLE;
}

if (websiteIntegration) {
  const target = requireLocalDatabase("WEBSITE_TEST_SQL", "AD_STYLE_COMMERCE_TEST");
  Object.assign(process.env, {
    WEB_SQL_SERVER: target.server,
    WEB_SQL_PORT: String(target.port),
    WEB_SQL_DATABASE: target.database,
    WEB_SQL_USER: target.user,
    WEB_SQL_PASSWORD: target.password,
    WEB_SQL_ENCRYPT: "true",
    WEBSITE_SQL_DISPOSABLE: "YES",
  });
} else {
  delete process.env.WEBSITE_SQL_DISPOSABLE;
}

if (adminAuthIntegration) {
  const target = requireLocalDatabase("ADMIN_AUTH_TEST_SQL", "AD_STYLE_ADMIN_AUTH");
  if (target.user !== "adstyle_admin_auth_app") {
    throw new Error("Admin-auth integration must use the dedicated least-privilege test login.");
  }
  Object.assign(process.env, {
    ADMIN_AUTH_SQL_INTEGRATION: "1",
    ADMIN_AUTH_SQL_SERVER: target.server,
    ADMIN_AUTH_SQL_PORT: String(target.port),
    ADMIN_AUTH_SQL_DATABASE: target.database,
    ADMIN_AUTH_SQL_USER: target.user,
    ADMIN_AUTH_SQL_PASSWORD: target.password,
    ADMIN_AUTH_SQL_ENCRYPT: "true",
    ADMIN_AUTH_SQL_DISPOSABLE: "YES",
  });
} else {
  delete process.env.ADMIN_AUTH_SQL_DISPOSABLE;
}

if (commerceTestIntegration) {
  const target = requireLocalDatabase("COMMERCE_TEST_SQL", "AD_STYLE_COMMERCE_TEST");
  if (target.user !== "adstyle_commerce_test_operator") {
    throw new Error("Commerce test SQL integration must use the dedicated least-privilege login adstyle_commerce_test_operator.");
  }
  Object.assign(process.env, {
    COMMERCE_TEST_SQL_INTEGRATION: "1",
    COMMERCE_TEST_SQL_SERVER: target.server,
    COMMERCE_TEST_SQL_PORT: String(target.port),
    COMMERCE_TEST_SQL_DATABASE: target.database,
    COMMERCE_TEST_SQL_USER: target.user,
    COMMERCE_TEST_SQL_PASSWORD: target.password,
    COMMERCE_TEST_SQL_DISPOSABLE: "YES",
  });
} else {
  delete process.env.COMMERCE_TEST_SQL_DISPOSABLE;
}

/*
 * Creates (or resets the password of) an admin account.
 *   npm run create-admin -- --username ezhil --name "Ezhil" [--email you@adstyle.in] [--role owner|manager|staff]
 * The password is read from the ADMIN_PASSWORD environment variable or prompted for (hidden),
 * so it never appears in shell history or in source code.
 */
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import bcrypt from "bcryptjs";
import "../config/env.js";
import { adminAuthSqlConfigured } from "../config/adminAuthSql.js";
import { adminAuthRepository, closeAdminAuthPool } from "../services/adminAuthRepository.js";
import { passwordHint, passwordRule } from "../routes/auth.js";

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (text) => {
      if (text.includes(question)) process.stdout.write(text);
      else if (!text.includes("\n")) process.stdout.write("*");
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function main() {
  const { values } = parseArgs({ options: { username: { type: "string" }, email: { type: "string" }, name: { type: "string" }, role: { type: "string", default: "owner" } } });
  const username = values.username?.trim().toLowerCase();
  const email = values.email?.trim().toLowerCase();
  if ((!username && !email) || !values.name) throw new Error('Usage: npm run create-admin -- --username ezhil --name "Ezhil" [--email you@example.com] [--role owner]');
  if (username && !/^[a-z0-9._-]{3,40}$/.test(username)) throw new Error("--username: use 3–40 letters, numbers, dots, dashes or underscores.");
  if (!["owner", "manager", "staff"].includes(values.role)) throw new Error("--role must be owner, manager or staff.");
  if (!adminAuthSqlConfigured()) throw new Error("Configure ADMIN_AUTH_SQL_* for the dedicated AD_STYLE_ADMIN_AUTH database first.");

  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = await promptHidden(`Password (${passwordHint.toLowerCase()}): `);
    const confirm = await promptHidden("Repeat password: ");
    if (password !== confirm) throw new Error("The passwords do not match.");
  }
  const check = passwordRule.safeParse(password);
  if (!check.success) throw new Error(check.error.issues[0].message);

  const found = await Promise.all([...new Set([username, email].filter(Boolean))].map((login) => adminAuthRepository.findByLogin(login)));
  const matches = [...new Map(found.filter(Boolean).map((user) => [String(user._id), user])).values()];
  if (matches.length > 1) throw new Error("The supplied username and email belong to different admin accounts.");
  let user = matches[0];
  const created = !user;
  const passwordHash = await bcrypt.hash(password, 12);
  if (!user) {
    user = await adminAuthRepository.createUser({
      username,
      email,
      name: values.name.trim(),
      role: values.role,
      passwordHash,
    });
  } else {
    user = await adminAuthRepository.resetPassword(user._id, passwordHash);
    if (!user) throw new Error("The selected admin account no longer exists.");
  }
  const id = user.username || user.email;
  console.info(created ? `Created ${user.role} account "${id}".` : `Reset the password for "${id}" (${user.role}).`);
}

main()
  .catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  })
  .finally(() => closeAdminAuthPool());

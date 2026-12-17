/*
 * Creates (or resets the password of) an admin account.
 *   npm run create-admin -- --username ezhil --name "Ezhil" [--email you@adstyle.in] [--role owner|manager|staff]
 * The password is read from the ADMIN_PASSWORD environment variable or prompted for (hidden),
 * so it never appears in shell history or in source code.
 */
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import AdminUser from "../models/AdminUser.js";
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
  if (!env.mongoUri) throw new Error("Set MONGODB_URI in server/.env first.");

  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = await promptHidden(`Password (${passwordHint.toLowerCase()}): `);
    const confirm = await promptHidden("Repeat password: ");
    if (password !== confirm) throw new Error("The passwords do not match.");
  }
  const check = passwordRule.safeParse(password);
  if (!check.success) throw new Error(check.error.issues[0].message);

  await mongoose.connect(env.mongoUri);
  let user = await AdminUser.findOne({ $or: [...(username ? [{ username }] : []), ...(email ? [{ email }] : [])] });
  const created = !user;
  if (!user) user = new AdminUser({ username, email, name: values.name.trim(), role: values.role });
  else {
    user.tokenVersion += 1;
    user.active = true;
    user.lockUntil = undefined;
    user.failedLogins = 0;
  }
  await user.setPassword(password);
  await user.save();
  const id = user.username || user.email;
  console.info(created ? `Created ${user.role} account "${id}".` : `Reset the password for "${id}" (${user.role}).`);
}

main()
  .catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());

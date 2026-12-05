import { badRequest } from "../utils/http.js";

/** Validates req[source] against a zod schema. Parsed body replaces req.body; parsed query goes to req.q. */
export const validate = (schema, source = "body") => (req, _res, next) => {
  const result = schema.safeParse(req[source] ?? {});
  if (!result.success) {
    const fields = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join(".") || "_";
      if (!fields[key]) fields[key] = issue.message;
    }
    const [key, message] = Object.entries(fields)[0] || [];
    return next(badRequest(key && key !== "_" ? `${key}: ${message}` : message || "Invalid request.", fields));
  }
  if (source === "query") req.q = result.data;
  else req[source] = result.data;
  return next();
};

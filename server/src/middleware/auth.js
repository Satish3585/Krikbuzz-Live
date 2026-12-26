import "dotenv/config";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET?.trim();

if (!JWT_SECRET) {
  throw new Error(
    "JWT_SECRET is required. Set JWT_SECRET in the server environment before starting the API.",
  );
}

export function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
    },
    JWT_SECRET,
    { expiresIn: "7d" },
  );
}

export function requireAuth(req, res, next) {
  const authorization = req.get("authorization");
  const [scheme, token, ...extra] = authorization?.split(" ") ?? [];

  if (scheme !== "Bearer" || !token || extra.length > 0) {
    return res.status(401).json({ error: "Authentication required" });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);

    if (
      typeof payload !== "object" ||
      typeof payload.sub !== "string" ||
      payload.sub.trim().length === 0 ||
      typeof payload.email !== "string" ||
      typeof payload.role !== "string" ||
      typeof payload.name !== "string"
    ) {
      return res.status(401).json({ error: "Invalid or expired token" });
    }

    const subject = payload.sub.trim();
    const role = payload.role.trim().toUpperCase();
    if (!["FAN", "ADMIN"].includes(role)) {
      return res.status(401).json({ error: "Invalid or expired token" });
    }

    req.user = {
      id: subject,
      sub: subject,
      role,
      email: payload.email,
      name: payload.name,
    };
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    return next();
  };
}

export const requireAdmin = requireRole("ADMIN");

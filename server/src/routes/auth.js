import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import prisma from "../lib/prisma.js";
import { createIpRateLimiter } from "../lib/security.js";
import { requireAuth, signToken } from "../middleware/auth.js";

const router = Router();

export const loginRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  message: "Too many login attempts. Please wait and try again.",
});

export const signupRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  message: "Too many signup attempts. Please wait and try again.",
});

const normalizedEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

const signupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: normalizedEmail,
  password: z.string().min(6).max(128),
});

const loginSchema = z.object({
  email: normalizedEmail,
  password: z.string().min(1).max(128),
});

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

function isDuplicateEmailError(error) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  );
}

router.post("/signup", signupRateLimiter, async (req, res, next) => {
  const parsed = signupSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid signup data" });
  }

  const { name, email, password } = parsed.data;

  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        role: "FAN",
      },
    });

    return res.status(201).json({
      token: signToken(user),
      user: publicUser(user),
    });
  } catch (error) {
    if (isDuplicateEmailError(error)) {
      return res.status(409).json({ error: "Email already registered" });
    }

    return next(error);
  }
});

router.post("/login", loginRateLimiter, async (req, res, next) => {
  const parsed = loginSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid login data" });
  }

  const { email, password } = parsed.data;

  try {
    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    return res.status(200).json({
      token: signToken(user),
      user: publicUser(user),
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/me", requireAuth, (req, res) => {
  return res.status(200).json({ user: req.user });
});

export default router;

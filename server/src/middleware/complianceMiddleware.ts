import type { Request, Response, NextFunction, RequestHandler } from "express";
import { complianceService } from "../services/complianceService.js";
import { ValidationError } from "../utils/errors.js";
import { signatureRateLimit } from "./security.js";

/** What a signer declares by signing; recorded with the signature. */
export const SIGNATURE_MEANINGS = ["authored", "reviewed", "approved"] as const;

/**
 * Verifies a submitted signature (signer's password plus a meaning) and returns the
 * server-made record. Client-supplied signature metadata is never recorded as such.
 */
async function verifiedSignature(req: Request) {
  const signature = req.body?.electronicSignature;
  if (signature == null) return null;
  const { password, meaning } = (
    typeof signature === "object" ? signature : {}
  ) as { password?: unknown; meaning?: unknown };
  if (typeof password !== "string" || !password)
    throw new ValidationError(
      "An electronic signature must include the signer's password.",
    );
  if (
    typeof meaning !== "string" ||
    !(SIGNATURE_MEANINGS as readonly string[]).includes(meaning)
  )
    throw new ValidationError(
      `An electronic signature must state its meaning: ${SIGNATURE_MEANINGS.join(", ")}.`,
    );
  const userId = req.session?.userId;
  if (!userId)
    throw new ValidationError(
      "Authentication required for electronic signature verification.",
    );
  const result = await complianceService.verifyElectronicSignature(
    userId,
    password,
  );
  if (!result.verified)
    throw new ValidationError(
      "Electronic signature verification failed — incorrect password.",
    );
  return {
    userId,
    username: req.session?.username ?? null,
    meaning,
    signedAt: new Date().toISOString(),
    passwordVerified: true,
  };
}

/**
 * Middleware: optionally captures reasonForChange and a verified electronic
 * signature. A submitted signature that cannot be verified rejects the request.
 */
export const optionalComplianceFields: RequestHandler[] = [
  // A signed save checks a password, so it shares the verify-signature attempt limit.
  (req, res, next) =>
    req.body?.electronicSignature == null
      ? next()
      : signatureRateLimit(req, res, next),
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      req.body ??= {};
      const reason = req.body.reasonForChange;
      req.body.reasonForChange =
        typeof reason === "string" && reason.trim() ? reason.trim() : null;
      req.body.electronicSignature = await verifiedSignature(req);
      next();
    } catch (error) {
      next(error);
    }
  },
];

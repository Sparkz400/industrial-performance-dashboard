import Joi from "joi";
import type { Request, Response, NextFunction } from "express";
import { ValidationError } from "../utils/errors.js";

// Middleware function to validate request body
export const validateBody = (schema: Joi.ObjectSchema) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true,
    });
    if (error) {
      const details = error.details.map((detail) => detail.message);
      next(
        new ValidationError(`Validation Error: ${details.join(", ")}`, details),
      );
      return;
    }
    req.body = value;
    next();
  };
};

// Middleware function to validate request params
export const validateParams = (schema: Joi.ObjectSchema) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.params, { abortEarly: false });
    if (error) {
      const details = error.details.map((detail) => detail.message);
      next(
        new ValidationError(`Validation Error: ${details.join(", ")}`, details),
      );
      return;
    }
    req.params = value;
    next();
  };
};

// Validate request query parameters
export const validateQuery = (schema: Joi.ObjectSchema) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.query, {
      abortEarly: false,
    });
    if (error) {
      const details = error.details.map((detail) => detail.message);
      next(
        new ValidationError(`Validation Error: ${details.join(", ")}`, details),
      );
      return;
    }
    // req.query is a getter-only property in Express 5; shadow it with an own data property
    Object.defineProperty(req, "query", {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    next();
  };
};

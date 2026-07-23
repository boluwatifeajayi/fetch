export class AppError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Missing or invalid authentication token') {
    super(message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(message, 403);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, 404);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Invalid request payload') {
    super(message, 400);
  }
}

// The order was well-formed but can't be fulfilled as requested (an item
// is unavailable, or restaurant-service couldn't be reached to check) —
// distinct from ValidationError, which is about malformed input shape.
export class OrderRejectedError extends AppError {
  constructor(message: string) {
    super(message, 422);
  }
}

// Requested a status transition that isn't legal from the order's current
// status (e.g. PENDING -> DELIVERED).
export class InvalidStatusTransitionError extends AppError {
  constructor(message: string) {
    super(message, 409);
  }
}

// The circuit breaker for a downstream service is open — we're deliberately
// not attempting the network call, not that the call itself failed. Distinct
// from a generic failure so clients (and dashboards) can tell "degraded but
// protecting itself" apart from "this one request happened to fail".
export class ServiceUnavailableError extends AppError {
  constructor(message = 'A downstream service is temporarily unavailable') {
    super(message, 503);
  }
}

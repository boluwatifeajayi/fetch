import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { UserRepository } from "../repositories/user.repository.js";
import { config } from "../config/index.js";
import { AuthError, ConflictError } from "../errors/app-error.js";

const userRepository = new UserRepository();

// Cost factor 12 = 2^12 bcrypt rounds (~250ms/hash on typical hardware).
// That's the OWASP-recommended floor for bcrypt in 2024+: slow enough to
// make offline brute-forcing of a leaked hash impractical, fast enough
// to not bottleneck signup/login under normal load. Bump it over time
// as hardware gets faster.
const BCRYPT_COST_FACTOR = 12;

export interface SafeUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  x;
  isEmailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthResult {
  user: SafeUser;
  token: string;
}

// Never spread/return the Prisma row directly — this is the one place
// that decides which fields are safe to send over the wire.
function toSafeUser(user: {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  isEmailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SafeUser {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    isEmailVerified: user.isEmailVerified,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function issueToken(user: { id: string; email: string }): string {
  return jwt.sign(
    { userId: user.id, email: user.email },
    config.jwt.privateKey,
    {
      algorithm: config.jwt.algorithm,
      expiresIn: config.jwt.expiresIn,
    } as jwt.SignOptions,
  );
}

export async function signup(
  email: string,
  password: string,
  firstName: string,
  lastName: string,
): Promise<AuthResult> {
  const existing = await userRepository.findByEmail(email);
  if (existing) {
    throw new ConflictError("An account with this email already exists");
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_COST_FACTOR);
  const user = await userRepository.create({
    email,
    passwordHash,
    firstName,
    lastName,
  });

  return { user: toSafeUser(user), token: issueToken(user) };
}

export async function login(
  email: string,
  password: string,
): Promise<AuthResult> {
  const user = await userRepository.findByEmail(email);
  if (!user) {
    // Same error for "no such user" and "wrong password" below — never
    // let a client distinguish the two, or login becomes an email-enumeration oracle.
    throw new AuthError();
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    throw new AuthError();
  }

  return { user: toSafeUser(user), token: issueToken(user) };
}

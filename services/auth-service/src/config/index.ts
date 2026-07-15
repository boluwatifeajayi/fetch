import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

dotenv.config();

const privateKeyPath = process.env.JWT_PRIVATE_KEY_PATH || './keys/private.pem';
const publicKeyPath = process.env.JWT_PUBLIC_KEY_PATH || './keys/public.pem';

// Fail fast at startup rather than on the first signup/login request.
function readKey(keyPath: string, label: string): string {
  const resolved = path.resolve(keyPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(
      `${label} not found at ${resolved}. See README.md for how to generate the RS256 key pair.`
    );
  }
  return fs.readFileSync(resolved, 'utf8');
}

export const config = {
  port: parseInt(process.env.PORT || '3001', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  jwt: {
    privateKey: readKey(privateKeyPath, 'JWT private key'),
    publicKey: readKey(publicKeyPath, 'JWT public key'),
    // RS256 (asymmetric) over HS256: the private key never leaves this
    // service, so every other service can verify tokens with only the
    // public key and can never forge one. HS256 would require sharing
    // one secret with every verifying service, and any of them leaking
    // it would let that service mint valid tokens for all the others.
    algorithm: 'RS256' as const,
    expiresIn: process.env.JWT_EXPIRES_IN || '15m',
  },
};

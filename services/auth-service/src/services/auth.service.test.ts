import { describe, it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { signup, login } from './auth.service.js';
import { config } from '../config/index.js';

// The repository is the DB boundary; mocking it here keeps this a unit
// test of auth.service's business logic (hashing, credential checks,
// token issuance) without needing a live Postgres connection.
// vitest hoists vi.mock (and vi.hoisted) above the imports above at
// transform time, so the mock fns must be created via vi.hoisted().
const { mockFindByEmail, mockCreate } = vi.hoisted(() => ({
  mockFindByEmail: vi.fn(),
  mockCreate: vi.fn(),
}));

vi.mock('../repositories/user.repository.js', () => ({
  // Must be a real function (not an arrow fn) so `new UserRepository()`
  // in auth.service works — arrow functions have no [[Construct]] slot.
  UserRepository: vi.fn().mockImplementation(function (this: unknown) {
    return { findByEmail: mockFindByEmail, findById: vi.fn(), create: mockCreate };
  }),
}));

const EXISTING_USER = {
  id: 'user_1',
  email: 'existing@example.com',
  passwordHash: '$2b$12$mocked.hash.not.a.real.bcrypt.hash.value.aaaaaaaaaaaaa',
  firstName: 'Ada',
  lastName: 'Lovelace',
  role: 'CUSTOMER',
  isEmailVerified: false,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('auth.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('signup', () => {
    it('creates a user, hashes the password, and returns a valid JWT without the hash', async () => {
      mockFindByEmail.mockResolvedValue(null);
      mockCreate.mockImplementation(async (data) => ({
        id: 'user_new',
        ...data,
        role: 'CUSTOMER',
        isEmailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      const result = await signup('new@example.com', 'correct-horse-battery', 'Grace', 'Hopper');

      expect(result.user.email).toBe('new@example.com');
      expect(result.user).not.toHaveProperty('passwordHash');
      expect(mockCreate).toHaveBeenCalledTimes(1);
      const createdData = mockCreate.mock.calls[0][0];
      expect(createdData.passwordHash).not.toBe('correct-horse-battery');

      const decoded = jwt.verify(result.token, config.jwt.publicKey, {
        algorithms: ['RS256'],
      }) as jwt.JwtPayload;
      expect(decoded.userId).toBe('user_new');
      expect(decoded.email).toBe('new@example.com');
      expect(decoded.exp).toBeDefined();
      expect(decoded.iat).toBeDefined();
    });

    it('rejects signup when the email is already registered', async () => {
      mockFindByEmail.mockResolvedValue(EXISTING_USER);

      await expect(
        signup('existing@example.com', 'whatever123', 'Ada', 'Lovelace')
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('logs in with correct credentials and returns a valid JWT', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 12);
      mockFindByEmail.mockResolvedValue({ ...EXISTING_USER, passwordHash });

      const result = await login('existing@example.com', 'correct-password');

      expect(result.user.email).toBe(EXISTING_USER.email);
      const decoded = jwt.verify(result.token, config.jwt.publicKey, {
        algorithms: ['RS256'],
      }) as jwt.JwtPayload;
      expect(decoded.userId).toBe(EXISTING_USER.id);
    });

    it('rejects login with a wrong password using a generic 401', async () => {
      const passwordHash = await bcrypt.hash('correct-password', 12);
      mockFindByEmail.mockResolvedValue({ ...EXISTING_USER, passwordHash });

      await expect(login('existing@example.com', 'wrong-password')).rejects.toMatchObject({
        statusCode: 401,
        message: 'Invalid email or password',
      });
    });

    it('rejects login for a nonexistent email with the same generic 401', async () => {
      mockFindByEmail.mockResolvedValue(null);

      await expect(login('nobody@example.com', 'whatever123')).rejects.toMatchObject({
        statusCode: 401,
        message: 'Invalid email or password',
      });
    });
  });
});

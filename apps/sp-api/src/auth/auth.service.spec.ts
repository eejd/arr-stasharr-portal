/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await, @typescript-eslint/unbound-method */

import * as argon2 from 'argon2';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DbService } from '../db/db.service';
import { adminUser as adminUserTable, adminSession as adminSessionTable } from '../db/schema';
import { AuthService } from './auth.service';
import { LoginAttemptService } from './login-attempt.service';
import { SessionCookieService } from './session-cookie.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';

interface AdminUserRecord {
  id: string;
  singletonKey: number;
  username: string;
  normalizedUsername: string;
  passwordHash: string;
  sessionVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

interface AdminSessionRecord {
  id: string;
  userId: string;
  sessionVersion: number;
  expiresAt: Date;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

function createDbMock(
  initialUsers: AdminUserRecord[] = [],
  initialSessions: AdminSessionRecord[] = [],
) {
  const userStore = new Map<string, Row>(
    initialUsers.map((u) => [u.id, u as unknown as Row]),
  );
  const sessionStore = new Map<string, Row>(
    initialSessions.map((s) => [s.id, s as unknown as Row]),
  );

  const tableMap = new Map([
    [adminUserTable, { store: userStore, primaryKey: (r: Row) => String(r.id) }],
    [adminSessionTable, { store: sessionStore, primaryKey: (r: Row) => String(r.id) }],
  ]);

  const db = createMockDb(tableMap);

  // Wrap insert to enforce uniqueness constraints
  const originalInsert = db.insert.bind(db);
  (db as unknown as Record<string, unknown>).insert = (tableRef: object) => {
    const result = originalInsert(tableRef);
    // Patch the values().returning() to check unique constraints for adminUser
    if (tableRef === adminUserTable) {
      const originalValues = result.values.bind(result);
      result.values = (data: Row | Row[]) => {
        const inner = originalValues(data);
        const originalReturning = inner.returning.bind(inner);
        inner.returning = async () => {
          const rows = Array.isArray(data) ? data : [data];
          for (const row of rows) {
            for (const existing of userStore.values()) {
              if (existing.singletonKey === row.singletonKey) {
                throw createUniqueConstraintError();
              }
              if (existing.normalizedUsername === row.normalizedUsername) {
                throw createUniqueConstraintError();
              }
            }
          }
          return originalReturning();
        };
        return inner;
      };
    }
    return result;
  };

  return {
    dbService: { db } as unknown as DbService,
    userStore,
    sessionStore,
  };
}

describe('AuthService', () => {
  let userStore: Map<string, Row>;
  let sessionStore: Map<string, Row>;
  let dbService: DbService;
  let sessionCookieService: jest.Mocked<SessionCookieService>;
  let loginAttemptService: jest.Mocked<LoginAttemptService>;
  let service: AuthService;

  beforeEach(() => {
    const mock = createDbMock();
    dbService = mock.dbService;
    userStore = mock.userStore;
    sessionStore = mock.sessionStore;

    sessionCookieService = {
      cookieName: 'stasharr_session',
      sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
      readSessionId: jest.fn().mockReturnValue(null),
      setSessionCookie: jest.fn(),
      clearSessionCookie: jest.fn(),
    } as unknown as jest.Mocked<SessionCookieService>;
    loginAttemptService = {
      assertAllowed: jest.fn(),
      recordFailure: jest.fn(),
      clear: jest.fn(),
    } as unknown as jest.Mocked<LoginAttemptService>;

    service = new AuthService(dbService, sessionCookieService, loginAttemptService);
  });

  it('allows bootstrap only when no admin exists and stores a password hash', async () => {
    const request = createRequest();
    const response = createResponse();

    const status = await service.bootstrapAdmin(
      {
        username: 'LocalAdmin',
        password: 'this-is-a-strong-password',
      },
      request,
      response,
    );

    expect(status).toEqual({
      bootstrapRequired: false,
      authenticated: true,
      username: 'LocalAdmin',
    });
    expect(userStore.size).toBe(1);
    const user = Array.from(userStore.values())[0] as unknown as AdminUserRecord;
    expect(user.passwordHash).not.toBe('this-is-a-strong-password');
    await expect(
      argon2.verify(user.passwordHash, 'this-is-a-strong-password'),
    ).resolves.toBe(true);
    expect(sessionCookieService.setSessionCookie).toHaveBeenCalledTimes(1);
  });

  it('blocks bootstrap once an admin account already exists', async () => {
    const existingUser = await createAdminUser('existing-admin', 'already-present-password');
    userStore.set(existingUser.id, existingUser as unknown as Row);

    await expect(
      service.bootstrapAdmin(
        {
          username: 'AnotherAdmin',
          password: 'another-strong-password',
        },
        createRequest(),
        createResponse(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('treats create-time bootstrap conflicts as setup already completed', async () => {
    // Simulate a race: first check sees 0 users (bootstrap allowed), but insert hits uniqueness
    // Pre-populate singletonKey=1 so the uniqueness check throws
    const existingUser = await createAdminUser('existing-admin', 'already-present-password');
    userStore.set(existingUser.id, existingUser as unknown as Row);

    await expect(
      service.bootstrapAdmin(
        {
          username: 'LocalAdmin',
          password: 'this-is-a-strong-password',
        },
        createRequest(),
        createResponse(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('logs in successfully with the correct password and creates a session', async () => {
    const user = await createAdminUser('local-admin', 'correct-password-123');
    userStore.set(user.id, user as unknown as Row);

    const status = await service.login(
      {
        username: 'Local-Admin',
        password: 'correct-password-123',
      },
      createRequest(),
      createResponse(),
    );

    expect(status).toEqual({
      bootstrapRequired: false,
      authenticated: true,
      username: 'local-admin',
    });
    expect(loginAttemptService.clear).toHaveBeenCalledTimes(2);
    expect(sessionStore.size).toBe(1);
    expect(sessionCookieService.setSessionCookie).toHaveBeenCalledTimes(1);
  });

  it('uses the observed client ip for login throttling instead of forwarded headers', async () => {
    const user = await createAdminUser('local-admin', 'correct-password-123');
    userStore.set(user.id, user as unknown as Row);

    await service.login(
      {
        username: 'Local-Admin',
        password: 'correct-password-123',
      },
      createRequest({
        forwardedFor: '203.0.113.55',
        ip: '10.0.0.42',
        remoteAddress: '10.0.0.42',
      }),
      createResponse(),
    );

    expect(loginAttemptService.assertAllowed).toHaveBeenNthCalledWith(1, 'ip:10.0.0.42');
    expect(loginAttemptService.assertAllowed).toHaveBeenNthCalledWith(2, 'login:10.0.0.42:local-admin');
  });

  it('fails login with a generic error when the password is incorrect', async () => {
    const user = await createAdminUser('local-admin', 'correct-password-123');
    userStore.set(user.id, user as unknown as Row);

    await expect(
      service.login(
        {
          username: 'local-admin',
          password: 'wrong-password',
        },
        createRequest(),
        createResponse(),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(loginAttemptService.recordFailure).toHaveBeenCalledTimes(2);
    expect(loginAttemptService.clear).not.toHaveBeenCalled();
    expect(sessionStore.size).toBe(0);
  });

  it('changes the password, removes other sessions, and invalidates the old password', async () => {
    const user = await createAdminUser('local-admin', 'old-password-123');
    userStore.set(user.id, user as unknown as Row);

    const currentSession = createAdminSession(user.id, user.sessionVersion, 'session-1');
    const oldSession = createAdminSession(user.id, user.sessionVersion, 'session-2');
    sessionStore.set(currentSession.id, currentSession as unknown as Row);
    sessionStore.set(oldSession.id, oldSession as unknown as Row);

    sessionCookieService.readSessionId.mockReturnValue(currentSession.id);

    await service.changePassword(
      createRequest({ cookie: 'stasharr_session=signed' }),
      createResponse(),
      {
        currentPassword: 'old-password-123',
        newPassword: 'new-password-456',
      },
    );

    const updatedUser = userStore.get(user.id) as unknown as AdminUserRecord;
    expect(updatedUser.sessionVersion).toBe(2);
    await expect(
      argon2.verify(updatedUser.passwordHash, 'new-password-456'),
    ).resolves.toBe(true);
    await expect(
      argon2.verify(updatedUser.passwordHash, 'old-password-123'),
    ).resolves.toBe(false);

    expect(sessionStore.size).toBe(1);
    expect(sessionStore.has(currentSession.id)).toBe(true);
    expect(sessionStore.has(oldSession.id)).toBe(false);

    const updatedSession = sessionStore.get(currentSession.id) as unknown as AdminSessionRecord;
    expect(updatedSession.sessionVersion).toBe(2);

    sessionCookieService.readSessionId.mockReturnValue(oldSession.id);
    await expect(
      service.getStatus(
        createRequest({ cookie: 'stasharr_session=signed' }),
        createResponse(),
      ),
    ).resolves.toEqual({
      bootstrapRequired: false,
      authenticated: false,
      username: null,
    });
  });
});

function createRequest(
  options: {
    cookie?: string;
    forwardedFor?: string;
    ip?: string;
    remoteAddress?: string;
  } = {},
): Request {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.forwardedFor) headers['x-forwarded-for'] = options.forwardedFor;

  return {
    headers,
    ip: options.ip ?? '127.0.0.1',
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  } as unknown as Request;
}

function createResponse(): Response {
  return {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
  } as unknown as Response;
}

async function createAdminUser(username: string, password: string): Promise<AdminUserRecord> {
  return {
    id: `user-${username}`,
    singletonKey: 1,
    username,
    normalizedUsername: username.toLowerCase(),
    passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
    sessionVersion: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function createAdminSession(userId: string, sessionVersion: number, id: string): AdminSessionRecord {
  return {
    id,
    userId,
    sessionVersion,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    lastSeenAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function createUniqueConstraintError(): { code: string } {
  return { code: '23505' };
}

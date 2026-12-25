import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import type { Request, Response } from 'express';
import { and, count, eq, ne } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { adminSession, adminUser } from '../db/schema';
import { BootstrapAdminDto } from './dto/bootstrap-admin.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { LoginDto } from './dto/login.dto';
import {
  type AuthStatusResponse,
  type AuthenticatedAdmin,
  type AuthenticatedRequest,
  type RequestAuthContext,
} from './auth.types';
import { LoginAttemptService } from './login-attempt.service';
import { SessionCookieService } from './session-cookie.service';

type AdminSessionRecord = {
  id: string;
  userId: string;
  sessionVersion: number;
  expiresAt: Date;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
  user: {
    id: string;
    username: string;
    normalizedUsername: string;
    sessionVersion: number;
  };
};

@Injectable()
export class AuthService {
  private static readonly SESSION_TOUCH_INTERVAL_MS = 15 * 60 * 1000;

  constructor(
    private readonly dbService: DbService,
    private readonly sessionCookieService: SessionCookieService,
    private readonly loginAttemptService: LoginAttemptService,
  ) {}

  private get db() { return this.dbService.db; }

  async getStatus(
    request: Request,
    response: Response,
  ): Promise<AuthStatusResponse> {
    return this.toStatus(await this.resolveRequestAuth(request, response));
  }

  async bootstrapAdmin(
    dto: BootstrapAdminDto,
    request: Request,
    response: Response,
  ): Promise<AuthStatusResponse> {
    const passwordHash = await argon2.hash(dto.password, {
      type: argon2.argon2id,
    });

    let user;
    try {
      const [created] = await this.db
        .insert(adminUser)
        .values({
          id: crypto.randomUUID(),
          singletonKey: 1,
          username: dto.username.trim(),
          normalizedUsername: normalizeUsername(dto.username),
          passwordHash,
          sessionVersion: 1,
          updatedAt: new Date(),
        })
        .returning();
      user = created;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException('Bootstrap is no longer available.');
      }

      throw error;
    }

    const sessionId = await this.startSession(
      user.id,
      user.sessionVersion,
      response,
    );
    return this.toStatus(
      this.writeCachedRequestAuth(request, {
        bootstrapRequired: false,
        authenticated: true,
        user: {
          id: user.id,
          username: user.username,
          normalizedUsername: user.normalizedUsername,
          sessionVersion: user.sessionVersion,
        },
        sessionId,
      }),
    );
  }

  async login(
    dto: LoginDto,
    request: Request,
    response: Response,
  ): Promise<AuthStatusResponse> {
    const normalizedUsername = normalizeUsername(dto.username);
    const ipAddress = this.getRequestIp(request);

    this.assertLoginAllowed(ipAddress, normalizedUsername);

    const [foundUser] = await this.db
      .select()
      .from(adminUser)
      .where(eq(adminUser.normalizedUsername, normalizedUsername))
      .limit(1);

    if (!foundUser) {
      const [{ userCount }] = await this.db
        .select({ userCount: count() })
        .from(adminUser);
      if (Number(userCount) === 0) {
        throw new ConflictException('Bootstrap is required before logging in.');
      }

      this.recordLoginFailure(ipAddress, normalizedUsername);
      throw new UnauthorizedException('Invalid username or password.');
    }

    const passwordMatches = await argon2.verify(
      foundUser.passwordHash,
      dto.password,
    );
    if (!passwordMatches) {
      this.recordLoginFailure(ipAddress, normalizedUsername);
      throw new UnauthorizedException('Invalid username or password.');
    }

    this.clearLoginFailures(ipAddress, normalizedUsername);
    const sessionId = await this.startSession(
      foundUser.id,
      foundUser.sessionVersion,
      response,
    );
    return this.toStatus(
      this.writeCachedRequestAuth(request, {
        bootstrapRequired: false,
        authenticated: true,
        user: {
          id: foundUser.id,
          username: foundUser.username,
          normalizedUsername: foundUser.normalizedUsername,
          sessionVersion: foundUser.sessionVersion,
        },
        sessionId,
      }),
    );
  }

  async logout(
    request: Request,
    response: Response,
  ): Promise<AuthStatusResponse> {
    const authContext = await this.resolveRequestAuth(request, response);
    if (authContext.sessionId) {
      await this.db
        .delete(adminSession)
        .where(eq(adminSession.id, authContext.sessionId));
    }

    this.sessionCookieService.clearSessionCookie(response);
    const [{ userCount }] = await this.db.select({ userCount: count() }).from(adminUser);
    const bootstrapRequired = Number(userCount) === 0;

    const unauthenticatedStatus: RequestAuthContext = {
      bootstrapRequired,
      authenticated: false,
      user: null,
      sessionId: null,
    };
    this.writeCachedRequestAuth(request, unauthenticatedStatus);

    return this.toStatus(unauthenticatedStatus);
  }

  async changePassword(
    request: Request,
    response: Response,
    dto: ChangePasswordDto,
  ): Promise<void> {
    const authContext = await this.requireAuthenticatedRequest(
      request,
      response,
    );
    const [foundUser] = await this.db
      .select()
      .from(adminUser)
      .where(eq(adminUser.id, authContext.user.id))
      .limit(1);

    if (!foundUser) {
      throw new UnauthorizedException('Authentication required.');
    }

    const currentPasswordMatches = await argon2.verify(
      foundUser.passwordHash,
      dto.currentPassword,
    );

    if (!currentPasswordMatches) {
      throw new UnauthorizedException('Current password is incorrect.');
    }

    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException(
        'New password must be different from the current password.',
      );
    }

    const nextSessionVersion = foundUser.sessionVersion + 1;
    const nextExpiresAt = this.buildSessionExpiry();
    const now = new Date();

    await this.db.transaction(async (tx) => {
      await tx
        .update(adminUser)
        .set({
          passwordHash: await argon2.hash(dto.newPassword, {
            type: argon2.argon2id,
          }),
          sessionVersion: nextSessionVersion,
          updatedAt: now,
        })
        .where(eq(adminUser.id, foundUser.id));
      await tx
        .update(adminSession)
        .set({
          sessionVersion: nextSessionVersion,
          expiresAt: nextExpiresAt,
          lastSeenAt: now,
          updatedAt: now,
        })
        .where(eq(adminSession.id, authContext.sessionId));
      await tx
        .delete(adminSession)
        .where(
          and(
            eq(adminSession.userId, foundUser.id),
            ne(adminSession.id, authContext.sessionId),
          ),
        );
    });

    this.sessionCookieService.setSessionCookie(
      response,
      authContext.sessionId,
      nextExpiresAt,
    );
    this.writeCachedRequestAuth(request, {
      bootstrapRequired: false,
      authenticated: true,
      user: {
        ...authContext.user,
        sessionVersion: nextSessionVersion,
      },
      sessionId: authContext.sessionId,
    });
  }

  async resolveRequestAuth(
    request: Request,
    response?: Response,
  ): Promise<RequestAuthContext> {
    const authenticatedRequest = request as AuthenticatedRequest;
    if (authenticatedRequest.authContext) {
      return authenticatedRequest.authContext;
    }

    const [{ userCount }] = await this.db.select({ userCount: count() }).from(adminUser);
    if (Number(userCount) === 0) {
      if (response) {
        this.sessionCookieService.clearSessionCookie(response);
      }

      return this.writeCachedRequestAuth(request, {
        bootstrapRequired: true,
        authenticated: false,
        user: null,
        sessionId: null,
      });
    }

    const sessionId = this.sessionCookieService.readSessionId(
      request.headers.cookie,
    );
    if (!sessionId) {
      return this.writeCachedRequestAuth(request, {
        bootstrapRequired: false,
        authenticated: false,
        user: null,
        sessionId: null,
      });
    }

    const session = await this.loadSessionRecord(sessionId);
    if (!session) {
      if (response) {
        this.sessionCookieService.clearSessionCookie(response);
      }

      return this.writeCachedRequestAuth(request, {
        bootstrapRequired: false,
        authenticated: false,
        user: null,
        sessionId: null,
      });
    }

    if (session.expiresAt.getTime() <= Date.now()) {
      await this.db.delete(adminSession).where(eq(adminSession.id, session.id));
      if (response) {
        this.sessionCookieService.clearSessionCookie(response);
      }

      return this.writeCachedRequestAuth(request, {
        bootstrapRequired: false,
        authenticated: false,
        user: null,
        sessionId: null,
      });
    }

    if (
      !session.user ||
      session.sessionVersion !== session.user.sessionVersion
    ) {
      await this.db.delete(adminSession).where(eq(adminSession.id, session.id));
      if (response) {
        this.sessionCookieService.clearSessionCookie(response);
      }

      return this.writeCachedRequestAuth(request, {
        bootstrapRequired: false,
        authenticated: false,
        user: null,
        sessionId: null,
      });
    }

    const authContext: RequestAuthContext = {
      bootstrapRequired: false,
      authenticated: true,
      user: {
        id: session.user.id,
        username: session.user.username,
        normalizedUsername: session.user.normalizedUsername,
        sessionVersion: session.user.sessionVersion,
      },
      sessionId: session.id,
    };
    this.writeCachedRequestAuth(request, authContext);

    await this.touchSessionIfNeeded(session, response);
    return authContext;
  }

  async requireAuthenticatedRequest(
    request: Request,
    response?: Response,
  ): Promise<{
    bootstrapRequired: false;
    authenticated: true;
    user: AuthenticatedAdmin;
    sessionId: string;
  }> {
    const authContext = await this.resolveRequestAuth(request, response);
    if (
      !authContext.authenticated ||
      !authContext.user ||
      !authContext.sessionId
    ) {
      throw new UnauthorizedException('Authentication required.');
    }

    return {
      bootstrapRequired: false,
      authenticated: true,
      user: authContext.user,
      sessionId: authContext.sessionId,
    };
  }

  private async startSession(
    userId: string,
    sessionVersion: number,
    response: Response,
  ): Promise<string> {
    const expiresAt = this.buildSessionExpiry();
    const now = new Date();
    const [session] = await this.db
      .insert(adminSession)
      .values({
        id: crypto.randomUUID(),
        userId,
        sessionVersion,
        expiresAt,
        lastSeenAt: now,
        updatedAt: now,
      })
      .returning();

    this.sessionCookieService.setSessionCookie(response, session.id, expiresAt);
    return session.id;
  }

  private buildSessionExpiry(): Date {
    return new Date(Date.now() + this.sessionCookieService.sessionTtlMs);
  }

  private async loadSessionRecord(sessionId: string): Promise<AdminSessionRecord | null> {
    const [row] = await this.db
      .select({
        id: adminSession.id,
        userId: adminSession.userId,
        sessionVersion: adminSession.sessionVersion,
        expiresAt: adminSession.expiresAt,
        lastSeenAt: adminSession.lastSeenAt,
        createdAt: adminSession.createdAt,
        updatedAt: adminSession.updatedAt,
        user: {
          id: adminUser.id,
          username: adminUser.username,
          normalizedUsername: adminUser.normalizedUsername,
          sessionVersion: adminUser.sessionVersion,
        },
      })
      .from(adminSession)
      .innerJoin(adminUser, eq(adminSession.userId, adminUser.id))
      .where(eq(adminSession.id, sessionId))
      .limit(1);

    return row ?? null;
  }

  private async touchSessionIfNeeded(
    session: AdminSessionRecord,
    response?: Response,
  ): Promise<void> {
    if (!response) {
      return;
    }

    if (
      Date.now() - session.lastSeenAt.getTime() <
      AuthService.SESSION_TOUCH_INTERVAL_MS
    ) {
      return;
    }

    const expiresAt = this.buildSessionExpiry();
    await this.db
      .update(adminSession)
      .set({
        expiresAt,
        lastSeenAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(adminSession.id, session.id));
    this.sessionCookieService.setSessionCookie(response, session.id, expiresAt);
  }

  private assertLoginAllowed(
    ipAddress: string,
    normalizedUsername: string,
  ): void {
    this.loginAttemptService.assertAllowed(this.loginAttemptIpKey(ipAddress));
    this.loginAttemptService.assertAllowed(
      this.loginAttemptUsernameKey(ipAddress, normalizedUsername),
    );
  }

  private recordLoginFailure(
    ipAddress: string,
    normalizedUsername: string,
  ): void {
    this.loginAttemptService.recordFailure(this.loginAttemptIpKey(ipAddress));
    this.loginAttemptService.recordFailure(
      this.loginAttemptUsernameKey(ipAddress, normalizedUsername),
    );
  }

  private clearLoginFailures(
    ipAddress: string,
    normalizedUsername: string,
  ): void {
    this.loginAttemptService.clear(this.loginAttemptIpKey(ipAddress));
    this.loginAttemptService.clear(
      this.loginAttemptUsernameKey(ipAddress, normalizedUsername),
    );
  }

  private loginAttemptIpKey(ipAddress: string): string {
    return `ip:${ipAddress}`;
  }

  private loginAttemptUsernameKey(
    ipAddress: string,
    normalizedUsername: string,
  ): string {
    return `login:${ipAddress}:${normalizedUsername}`;
  }

  private getRequestIp(request: Request): string {
    // Express applies trust-proxy rules to request.ip when configured.
    return request.ip || request.socket.remoteAddress || 'unknown';
  }

  private toStatus(authContext: RequestAuthContext): AuthStatusResponse {
    return {
      bootstrapRequired: authContext.bootstrapRequired,
      authenticated: authContext.authenticated,
      username: authContext.user?.username ?? null,
    };
  }

  private writeCachedRequestAuth(
    request: Request,
    authContext: RequestAuthContext,
  ): RequestAuthContext {
    (request as AuthenticatedRequest).authContext = authContext;
    return authContext;
  }
}

function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === '23505'
  );
}

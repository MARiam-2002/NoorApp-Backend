import { verifyGoogleIdentity } from '../lib/google-identity';
import { createHash, randomBytes } from 'node:crypto';

import { UserRole, type Prisma } from '@prisma/client';

import { prisma } from '../lib/prisma';
import { AppError } from '../lib/errors';
import { ErrorCodes, HttpStatus, env, appConfig } from '../config';
import {
  generateAccessToken,
  generateRefreshToken,
  hashPassword,
  verifyPassword,
  verifyRefreshToken as verifyRefreshTokenJwt,
} from '../lib/auth';
import { logger } from '../lib/logger';
import { getEmailProviderStatus, sendPasswordResetEmail } from '../lib/email';

function generateUsernameFromEmail(email: string): string {
  const localPart = email.toLowerCase().split('@')[0] || 'user';
  const base = localPart.replace(/[^a-z0-9_]/gi, '_').slice(0, 20);
  const suffix = Math.floor(1000 + Math.random() * 9000);
  return `${base || 'user'}_${suffix}`;
}

function normalizeUsername(username: string): string {
  return username.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 30);
}

async function ensureUniqueUsername(preferred: string, attempt = 0): Promise<string> {
  let candidate = attempt === 0
    ? normalizeUsername(preferred || generateUsernameFromEmail(preferred))
    : `${normalizeUsername(preferred).slice(0, 24)}_${1000 + Math.floor(Math.random() * 9000)}`;

  let exists = 0;
  try {
    exists = await prisma.user.count({
      where: { username: { equals: candidate, mode: 'insensitive' } },
    });
  } catch (err) {
    logger.warn('[Auth] insensitive username lookup failed; falling back to exact match', {
      message: (err as Error)?.message,
      prismaCode: (err as any)?.code,
    });
    exists = await prisma.user.count({ where: { username: candidate } });
  }

  if (exists === 0) return candidate;
  if (attempt > 10) {
    const uuid = Math.random().toString(36).slice(2, 10);
    return `user_${uuid}`;
  }
  return ensureUniqueUsername(preferred, attempt + 1);
}

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
};

export type ContractAuthUser = {
  id: string;
  fullName: string | null;
  email: string;
  provider: string;
  providerId: string | null;
  displayName?: string | null;
  username?: string;
  googleId?: string | null;
};

export type AuthResult = {
  user: ContractAuthUser;
  tokens: AuthTokens;
};

function parseDurationToMs(duration: string): number {
  const match = /^(\d+)([smhd])$/.exec(duration);

  if (!match?.[1] || !match[2]) {
    return 30 * 24 * 60 * 60 * 1000;
  }

  const value = Number(match[1]);
  const unit = match[2];

  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };

  return value * (multipliers[unit] ?? 86_400_000);
}

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function mapUserToContract(user: {
  id: string;
  username: string;
  fullName: string | null;
  email: string;
  role: UserRole;
  provider: string;
  providerId: string | null;
  googleId: string | null;
  createdAt: Date;
}): ContractAuthUser {
  const displayName = user.fullName?.trim() || user.username;
  return {
    id: user.id,
    fullName: user.fullName ?? null,
    email: user.email,
    provider: user.provider,
    providerId: user.googleId ?? user.providerId ?? null,
    displayName,
    username: user.username,
    googleId: user.googleId ?? null,
  };
}

async function createAuthResultForUser(user: {
  id: string;
  username: string;
  fullName: string | null;
  email: string;
  role: UserRole;
  provider: string;
  providerId: string | null;
  googleId: string | null;
  createdAt: Date;
}, db: Pick<Prisma.TransactionClient, 'refreshToken'> = prisma, createdAt?: Date): Promise<AuthResult> {
  const accessToken = generateAccessToken({ userId: user.id, email: user.email });
  const refreshToken = generateRefreshToken({ userId: user.id, email: user.email });
  const expiresAt = new Date(Date.now() + parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN));

  await db.refreshToken.create({
    data: {
      tokenHash: hashRefreshToken(refreshToken),
      userId: user.id,
      expiresAt,
      // A rotation passes the parent's revokedAt, which links child to parent.
      ...(createdAt ? { createdAt } : {}),
    },
  });

  return {
    user: mapUserToContract(user),
    tokens: {
      accessToken,
      refreshToken,
      expiresIn: Math.floor(parseDurationToMs(env.JWT_EXPIRES_IN) / 1000),
    },
  };
}

function identityBlockedError(code: typeof ErrorCodes.UNAUTHORIZED | typeof ErrorCodes.INVALID_CREDENTIALS) {
  const message =
    code === ErrorCodes.INVALID_CREDENTIALS
      ? 'Invalid email or password'
      : 'Authentication required';
  return new AppError(message, HttpStatus.UNAUTHORIZED, code);
}

async function assertIdentityNotDeleted(
  email: string,
  googleId?: string | null,
  code: typeof ErrorCodes.UNAUTHORIZED | typeof ErrorCodes.INVALID_CREDENTIALS = ErrorCodes.UNAUTHORIZED,
): Promise<void> {
  const emailLower = email.toLowerCase().trim();
  const row = await prisma.deletedIdentity.findFirst({
    where: {
      OR: [
        { email: emailLower },
        ...(googleId ? [{ googleId }] : []),
      ],
    },
    select: { id: true },
  });
  if (row) {
    throw identityBlockedError(code);
  }
}

export async function signUp(input: {
  username?: string;
  fullName?: string | null;
  email: string;
  password: string;
}): Promise<AuthResult> {
  const emailLower = input.email.toLowerCase().trim();

  const emailExists = await prisma.user.count({ where: { email: emailLower } });
  if (emailExists > 0) {
    throw new AppError('Email already exists', HttpStatus.CONFLICT, ErrorCodes.CONFLICT, {
      field: 'email',
    });
  }

  const preferredUsername = input.username?.trim()
    ? input.username.trim()
    : generateUsernameFromEmail(emailLower);

  const username = await ensureUniqueUsername(preferredUsername);

  const passwordHash = await hashPassword(input.password);

  const user = await prisma.$transaction(async (tx) => {
    await tx.deletedIdentity.deleteMany({ where: { email: emailLower } });
    return tx.user.create({
      data: {
        username,
        fullName: input.fullName ? input.fullName.trim() : null,
        email: emailLower,
        password: passwordHash,
        provider: 'LOCAL',
        role: UserRole.USER,
      },
      select: {
        id: true,
        username: true,
        fullName: true,
        email: true,
        role: true,
        provider: true,
        providerId: true,
        googleId: true,
        createdAt: true,
      },
    });
  });

  return createAuthResultForUser(user);
}

export async function login(input: {
  email: string;
  password: string;
}): Promise<AuthResult> {
  const emailLower = input.email.toLowerCase().trim();
  await assertIdentityNotDeleted(emailLower, null, ErrorCodes.INVALID_CREDENTIALS);

  const user = await prisma.user.findUnique({
    where: { email: emailLower },
    select: {
      id: true,
      username: true,
      fullName: true,
      email: true,
      role: true,
      provider: true,
      providerId: true,
      googleId: true,
      createdAt: true,
      password: true,
      isActive: true,
    },
  });

  if (!user || user.provider !== 'LOCAL' || !user.password) {
    throw new AppError(
      'Invalid email or password',
      HttpStatus.UNAUTHORIZED,
      ErrorCodes.INVALID_CREDENTIALS,
    );
  }

  const isPasswordValid = await verifyPassword(input.password, user.password);
  if (!isPasswordValid) {
    throw new AppError(
      'Invalid email or password',
      HttpStatus.UNAUTHORIZED,
      ErrorCodes.INVALID_CREDENTIALS,
    );
  }

  if (!user.isActive) {
    throw new AppError(
      'Account is deactivated',
      HttpStatus.FORBIDDEN,
      ErrorCodes.FORBIDDEN,
    );
  }

  return createAuthResultForUser(user);
}

/**
 * A rotated refresh token may be presented again when the phone never stored
 * its replacement: the response was lost, the app was killed mid-request, or
 * two isolates on one phone refreshed at once. Inside this window any such
 * repeat gets a fresh pair; after it, only while the replacement is unused.
 */
export const REFRESH_REUSE_WINDOW_MS = 60_000;

/**
 * Whether a revoked refresh token may still be exchanged. True only when it
 * was revoked by a rotation (a child row was created at the same instant)
 * and that child has not been used, signed out or revoked by a password
 * change. Returns the child to retire when the repeat is outside the window.
 */
async function rotatedTokenReuse(
  tx: Pick<Prisma.TransactionClient, 'refreshToken'>,
  tokenHash: string,
  userId: string,
  now: Date,
): Promise<{ allowed: false } | { allowed: true; retireChildId: string | null }> {
  const parent = await tx.refreshToken.findFirst({
    where: { tokenHash, userId, revokedAt: { not: null }, expiresAt: { gt: now } },
    select: { revokedAt: true },
  });
  if (!parent?.revokedAt) return { allowed: false };
  // The unused child created by that rotation; none once it was used,
  // signed out, or revoked by a password change.
  const child = await tx.refreshToken.findFirst({
    where: { userId, createdAt: parent.revokedAt, revokedAt: null, NOT: { tokenHash } },
    select: { id: true },
  });
  if (!child) return { allowed: false };
  const withinWindow = now.getTime() - parent.revokedAt.getTime() <= REFRESH_REUSE_WINDOW_MS;
  return { allowed: true, retireChildId: withinWindow ? null : child.id };
}

export async function refreshToken(input: { refreshToken: string }): Promise<AuthResult> {
  const payload = verifyRefreshTokenJwt(input.refreshToken);
  const tokenHash = hashRefreshToken(input.refreshToken);

  // PostgreSQL serializes concurrent conditional updates of this token row.
  // Revocation and replacement commit together; failures preserve the old token.
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const claimed = await tx.refreshToken.updateMany({
      where: {
        tokenHash,
        userId: payload.userId,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { revokedAt: now },
    });
    let childCreatedAt: Date | undefined = now;
    if (claimed.count !== 1) {
      const reuse = await rotatedTokenReuse(tx, tokenHash, payload.userId, now);
      if (!reuse.allowed) {
        throw new AppError('Invalid or expired refresh token', HttpStatus.UNAUTHORIZED, ErrorCodes.UNAUTHORIZED);
      }
      if (reuse.retireChildId) {
        // The phone never received that child; retire it so the old token
        // cannot be repeated again.
        await tx.refreshToken.updateMany({
          where: { id: reuse.retireChildId, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      // A repeat is not a rotation of its own: the new row links to nothing.
      childCreatedAt = undefined;
    }
    const user = await tx.user.findUnique({
      where: { id: payload.userId },
      select: {
        id: true, username: true, fullName: true, email: true, role: true,
        provider: true, providerId: true, googleId: true, createdAt: true, isActive: true,
      },
    });
    if (!user || !user.isActive) {
      throw new AppError('User not found', HttpStatus.UNAUTHORIZED, ErrorCodes.UNAUTHORIZED);
    }
    return createAuthResultForUser(user, tx, childCreatedAt);
  });
}

export async function logout(input: { refreshToken: string; fcmToken?: string }): Promise<void> {
  let tokenHash: string | null = null;
  let userId: string | null = null;
  try {
    userId = verifyRefreshTokenJwt(input.refreshToken).userId;
    tokenHash = hashRefreshToken(input.refreshToken);
  } catch {
    // Token is already invalid / expired — treat as already-logged-out.
    // Do not throw: the contract says POST /auth/logout is always a public, fire-and-forget action.
    return;
  }

  if (tokenHash && input.fcmToken && userId) {
    await prisma.$transaction(async tx => {
      await tx.refreshToken.updateMany({ where: { tokenHash, userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.deviceToken.deleteMany({ where: { token: input.fcmToken, userId } });
    });
    return;
  }
  if (tokenHash) {
    await prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

export type DeleteAccountResult = {
  deleted: true;
  deletedAt: string;
};

export type HardDeleteOptions = {
  /**
   * Record DeletedIdentity so login/Google cannot silently recreate the account.
   * Only user-initiated deletion should block; admin maintenance must not lock users out.
   */
  blockIdentity?: boolean;
};

/**
 * Core hard-delete used by Play `DELETE /auth/me` and maintenance cleanup.
 * Cascades user-owned rows via Prisma FKs; also explicitly clears sessions/FCM/reset tokens.
 */
export async function hardDeleteUserAccount(
  userId: string,
  options: HardDeleteOptions = {},
): Promise<DeleteAccountResult> {
  const blockIdentity = options.blockIdentity !== false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, googleId: true, providerId: true },
  });

  if (!user) {
    throw new AppError('User not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
  }

  const deletedAt = new Date();
  const googleId = user.googleId || user.providerId || null;

  try {
    await prisma.$transaction(async (tx) => {
      if (blockIdentity) {
        if (googleId) {
          await tx.deletedIdentity.deleteMany({
            where: { googleId, email: { not: user.email.toLowerCase() } },
          });
        }
        await tx.deletedIdentity.upsert({
          where: { email: user.email.toLowerCase() },
          create: {
            email: user.email.toLowerCase(),
            googleId,
            deletedAt,
          },
          update: {
            googleId,
            deletedAt,
          },
        });
      }
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.deviceToken.deleteMany({ where: { userId } });
      await tx.passwordResetToken.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });
  } catch (err: any) {
    if (err?.code === 'P2025') {
      throw new AppError('User not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    }
    throw err;
  }

  logger.info('Account hard-deleted', {
    userId,
    deletedAt: deletedAt.toISOString(),
    identityBlocked: blockIdentity,
  });

  return {
    deleted: true,
    deletedAt: deletedAt.toISOString(),
  };
}

/**
 * Google Play account-deletion: hard-delete the authenticated user row.
 * Related rows (sessions, FCM tokens, profile prefs, journey, challenges,
 * tasbih, Quran/khatmah, notifications, ayah history, auth provider links)
 * are removed via Prisma `onDelete: Cascade`.
 */
export async function deleteAccount(userId: string): Promise<DeleteAccountResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, isActive: true },
  });

  if (!user || !user.isActive) {
    throw new AppError('Authentication required', HttpStatus.UNAUTHORIZED, ErrorCodes.UNAUTHORIZED);
  }

  return hardDeleteUserAccount(userId);
}

export async function getCurrentUser(userId: string): Promise<ContractAuthUser> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      fullName: true,
      email: true,
      role: true,
      provider: true,
      providerId: true,
      googleId: true,
      createdAt: true,
      isActive: true,
    },
  });

  if (!user || !user.isActive) {
    throw new AppError('User not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
  }

  return mapUserToContract(user);
}

export async function forgotPassword(email: string): Promise<void> {
  const normalized = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({
    where: { email: normalized },
    select: { id: true, email: true, isActive: true },
  });

  if (!user || !user.isActive) {
    return;
  }

  const rawToken = randomBytes(32).toString('hex');
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

  await prisma.passwordResetToken.updateMany({
    where: { userId: user.id, usedAt: null },
    data: { usedAt: new Date() },
  });

  await prisma.passwordResetToken.create({
    data: { userId: user.id, tokenHash, expiresAt },
  });

  try {
    const delivery = await sendPasswordResetEmail(rawToken, user.email);
    logger.info('Password reset email attempted', {
      userId: user.id,
      provider: delivery.provider,
      sent: delivery.sent,
    });

    if (appConfig.isDevelopment) {
      logger.debug('Password reset token (development only)', {
        userId: user.id,
        resetToken: rawToken,
        deeplink: delivery.deeplink,
      });
    }

    if (!delivery.sent) {
      logger.error('Password reset email failed to send', {
        userId: user.id,
        provider: delivery.provider,
        mail: getEmailProviderStatus(),
      });
    } else if (delivery.provider === 'mock' && (appConfig.isProduction || appConfig.isStaging)) {
      logger.error('Password reset email is mocked — set RESEND_API_KEY and MAIL_FROM (verified domain)', {
        mail: getEmailProviderStatus(),
      });
    }
  } catch (err) {
    logger.error('Password reset email threw; API still returns the generic success envelope', {
      userId: user.id,
      err: (err as Error)?.message || String(err),
    });
  }
}

export async function resetPassword(token: string, password: string): Promise<void> {
  const tokenHash = hashResetToken(token);

  const resetToken = await prisma.passwordResetToken.findFirst({
    where: {
      tokenHash,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
  });

  if (!resetToken) {
    throw new AppError(
      'Invalid or expired reset token',
      HttpStatus.BAD_REQUEST,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  const passwordHash = await hashPassword(password);

  await prisma.$transaction([
    prisma.user.update({
      where: { id: resetToken.userId },
      data: { password: passwordHash },
    }),
    prisma.passwordResetToken.update({
      where: { id: resetToken.id },
      data: { usedAt: new Date() },
    }),
  ]);

  await prisma.refreshToken.updateMany({
    where: { userId: resetToken.userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export function getGoogleAuthUrl(): { url: string; message: string } {
  const clientId = env.GOOGLE_CLIENT_ID;

  if (!clientId) {
    throw new AppError(
      'Google authentication is not configured on the server: set GOOGLE_CLIENT_ID in environment variables. (Note: the POST /auth/google endpoint that accepts idToken works WITHOUT this env variable set; only the server-initiated OAuth URL needs it.)',
      HttpStatus.SERVICE_UNAVAILABLE,
      ErrorCodes.INTERNAL_SERVER_ERROR,
    );
  }

  const redirectUri = env.GOOGLE_CALLBACK_URL;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'offline',
    prompt: 'consent',
  });

  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    message: 'Google OAuth URL generated successfully',
  };
}

export async function googleSignIn(idToken: string): Promise<AuthResult> {
  if (!idToken?.trim()) {
    throw new AppError(
      'idToken is required',
      HttpStatus.BAD_REQUEST,
      ErrorCodes.VALIDATION_ERROR,
    );
  }

  const googlePayload = await verifyGoogleIdentity(idToken);

  const emailLower = googlePayload.email.toLowerCase();

  await assertIdentityNotDeleted(emailLower, googlePayload.sub || null);

  // Priority lookup order:
  //   1. By googleId (the sub claim from Google) — handles users who changed
  //      their primary Google email but still own the same Google account.
  //   2. By email — covers first-time sign-ins AND existing LOCAL users whose
  //      email already matched.
  let user =
    (googlePayload.sub
      ? await prisma.user.findUnique({
        where: { googleId: googlePayload.sub },
        select: {
          id: true,
          username: true,
          fullName: true,
          email: true,
          role: true,
          provider: true,
          providerId: true,
          googleId: true,
          createdAt: true,
          isActive: true,
          emailVerifiedAt: true,
        },
      })
      : null) ??
    (await prisma.user.findUnique({
      where: { email: emailLower },
      select: {
        id: true,
        username: true,
        fullName: true,
        email: true,
        role: true,
        provider: true,
        providerId: true,
        googleId: true,
        createdAt: true,
        isActive: true,
        emailVerifiedAt: true,
      },
    }));

  if (user?.googleId && user.googleId !== googlePayload.sub) {
    throw new AppError('Google identity does not match the linked account', HttpStatus.CONFLICT, ErrorCodes.CONFLICT);
  }

  if (user?.provider === 'LOCAL' && !user.emailVerifiedAt) {
    throw new AppError('Verify the existing account email before linking Google sign-in', HttpStatus.CONFLICT, ErrorCodes.CONFLICT);
  }

  if (user && user.provider !== 'GOOGLE' && user.provider !== 'LOCAL') {
    throw new AppError(
      'This email is already registered with a different provider',
      HttpStatus.CONFLICT,
      ErrorCodes.CONFLICT,
    );
  }

  if (!user) {
    // Google display names are not unique (and may be non-Latin), so derive a unique handle.
    const nameHandle = normalizeUsername(googlePayload.name || '');
    const username = await ensureUniqueUsername(
      /[a-z0-9]{3,}/i.test(nameHandle) ? nameHandle : generateUsernameFromEmail(emailLower),
    );
    // Create new user from Google profile. Always store googleId so we can
    // find this user back even if the primary Google email changes later.
    user = await prisma.user.create({
      data: {
        email: emailLower,
        username,
        fullName: googlePayload.name || null,
        provider: 'GOOGLE',
        emailVerifiedAt: new Date(),
        providerId: googlePayload.sub || null,
        googleId: googlePayload.sub || null,
        role: UserRole.USER,
      },
      select: {
        id: true,
        username: true,
        fullName: true,
        email: true,
        role: true,
        provider: true,
        providerId: true,
        googleId: true,
        createdAt: true,
        isActive: true,
        emailVerifiedAt: true,
      },
    });
  } else {
    // Existing user (either GOOGLE or LOCAL provider).
    // Back-fill googleId if missing (covers both a previously LOCAL user who
    // now signs in with Google, and an older GOOGLE user whose googleId was
    // never stored because the server did not persist it yet).
    const needsGoogleId = !user.googleId && googlePayload.sub;
    const needsProviderId = !user.providerId && googlePayload.sub;
    const wantsName = !user.fullName && googlePayload.name;

    if (needsGoogleId || needsProviderId || wantsName) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          ...(needsGoogleId ? { googleId: googlePayload.sub } : {}),
          ...(needsProviderId ? { providerId: googlePayload.sub } : {}),
          ...(wantsName ? { fullName: googlePayload.name } : {}),
          // Keep whatever primary provider was set originally (LOCAL stays LOCAL,
          // GOOGLE stays GOOGLE) — never demote a LOCAL user who later signs in
          // via Google, so they can still use their password too.
        },
        select: {
          id: true,
          username: true,
          fullName: true,
          email: true,
          role: true,
          provider: true,
          providerId: true,
          googleId: true,
          createdAt: true,
          isActive: true,
          emailVerifiedAt: true,
        },
      });
    }
  }

  if (!user.isActive) {
    throw new AppError(
      'Account is deactivated',
      HttpStatus.FORBIDDEN,
      ErrorCodes.FORBIDDEN,
    );
  }

  logger.info('User logged in via Google', { userId: user.id });
  return createAuthResultForUser(user);
}

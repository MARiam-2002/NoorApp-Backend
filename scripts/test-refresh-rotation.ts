import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { generateRefreshToken } from '../src/lib/auth';
import { refreshToken, REFRESH_REUSE_WINDOW_MS } from '../src/services/auth.service';

type Row = { id: string; userId: string; revokedAt: Date | null; expiresAt: Date; createdAt: Date };

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const user = { id: 'refresh-test', email: 'refresh@example.com', username: 'refresh', fullName: null, role: 'USER', provider: 'EMAIL', providerId: null, googleId: null, createdAt: new Date(), isActive: true };
let rows = new Map<string, Row>();
let failCreate = false;
let creates = 0;
let nextId = 1;
let queue = Promise.resolve();
const original = prisma.$transaction;
const same = (a: Date | null, b: Date) => a !== null && a.getTime() === b.getTime();

// In-memory refresh_tokens table; transactions run one at a time, like row locks.
(prisma as any).$transaction = async (fn: any) => {
  let release!: () => void;
  const previous = queue;
  queue = new Promise<void>(r => (release = r));
  await previous;
  const snapshot = new Map([...rows].map(([k, v]) => [k, { ...v }]));
  try {
    return await fn({
      refreshToken: {
        updateMany: async ({ where, data }: any) => {
          const hits = [...rows.entries()].filter(([h, r]) =>
            (where.tokenHash === undefined || h === where.tokenHash) &&
            (where.id === undefined || r.id === where.id) &&
            (where.userId === undefined || r.userId === where.userId) &&
            (where.revokedAt !== null || r.revokedAt === null) &&
            (where.expiresAt === undefined || r.expiresAt > where.expiresAt.gt));
          for (const [, r] of hits) Object.assign(r, data);
          return { count: hits.length };
        },
        findFirst: async ({ where }: any) => {
          for (const [h, r] of rows) {
            if (where.userId !== r.userId) continue;
            if (where.tokenHash !== undefined && h !== where.tokenHash) continue;
            if (where.NOT?.tokenHash !== undefined && h === where.NOT.tokenHash) continue;
            if (where.revokedAt === null && r.revokedAt !== null) continue;
            if (where.revokedAt?.not === null && r.revokedAt === null) continue;
            if (where.expiresAt && !(r.expiresAt > where.expiresAt.gt)) continue;
            if (where.createdAt && r.createdAt.getTime() !== where.createdAt.getTime()) continue;
            return { ...r };
          }
          return null;
        },
        create: async ({ data }: any) => {
          if (failCreate) throw new Error('simulated storage failure');
          creates++;
          rows.set(data.tokenHash, { id: `row-${nextId++}`, userId: data.userId, revokedAt: null, expiresAt: data.expiresAt, createdAt: data.createdAt ?? new Date() });
          return data;
        },
      },
      user: { findUnique: async () => user },
    });
  } catch (e) {
    rows = snapshot;
    throw e;
  } finally {
    release();
  }
};

function seed() {
  const token = generateRefreshToken({ userId: user.id, email: user.email });
  rows.set(hash(token), { id: `row-${nextId++}`, userId: user.id, revokedAt: null, expiresAt: new Date(Date.now() + 600_000), createdAt: new Date() });
  return token;
}

/** Moves a rotation into the past, as if the phone came back later. */
function age(parent: string, child: string, ms: number) {
  const p = rows.get(hash(parent))!;
  const c = rows.get(hash(child))!;
  assert(same(c.createdAt, p.revokedAt!), 'child is linked to its parent by time');
  const when = new Date(p.revokedAt!.getTime() - ms);
  p.revokedAt = when;
  c.createdAt = when;
}

const unauthorized = (e: any) => e.statusCode === 401;
/** Real rotations are a network round trip apart, never in the same millisecond. */
const tick = () => new Promise(r => setTimeout(r, 3));

(async () => {
  try {
    // A failed replacement keeps the old token usable.
    const token = seed();
    failCreate = true;
    await assert.rejects(refreshToken({ refreshToken: token }), /simulated storage failure/);
    assert.equal(rows.get(hash(token))!.revokedAt, null, 'failed replacement must roll back revocation');
    failCreate = false;

    // Rotation: new pair, old token revoked, unchanged response contract.
    const first = await refreshToken({ refreshToken: token });
    assert.deepEqual(Object.keys(first).sort(), ['tokens', 'user']);
    assert.deepEqual(Object.keys(first.tokens).sort(), ['accessToken', 'expiresIn', 'refreshToken']);
    assert.notEqual(first.tokens.refreshToken, token);
    assert(rows.get(hash(token))!.revokedAt);

    // Lost response, repeated at once (or a second isolate): a fresh pair,
    // and the first replacement stays valid.
    const before = creates;
    const repeat = await refreshToken({ refreshToken: token });
    assert.equal(creates - before, 1);
    assert.notEqual(repeat.tokens.refreshToken, first.tokens.refreshToken);
    assert.equal(rows.get(hash(first.tokens.refreshToken))!.revokedAt, null);

    // Lost response, phone back after the window: allowed once, the unused
    // replacement is retired, and a third try is refused.
    await tick();
    const later = seed();
    const lost = await refreshToken({ refreshToken: later });
    age(later, lost.tokens.refreshToken, REFRESH_REUSE_WINDOW_MS + 60_000);
    await refreshToken({ refreshToken: later });
    assert(rows.get(hash(lost.tokens.refreshToken))!.revokedAt, 'never-delivered replacement is retired');
    await assert.rejects(refreshToken({ refreshToken: later }), unauthorized);

    // Once the replacement has been used, the old token is dead.
    await tick();
    const used = seed();
    const next = await refreshToken({ refreshToken: used });
    await tick();
    await refreshToken({ refreshToken: next.tokens.refreshToken });
    await assert.rejects(refreshToken({ refreshToken: used }), unauthorized);

    // Signed out (or password changed): the replacement is revoked, so the
    // old token is refused even inside the window.
    await tick();
    const out = seed();
    const current = await refreshToken({ refreshToken: out });
    rows.get(hash(current.tokens.refreshToken))!.revokedAt = new Date();
    await assert.rejects(refreshToken({ refreshToken: out }), unauthorized);

    // A token revoked without a rotation (logout) has no child: refused.
    const loggedOut = seed();
    await tick();
    rows.get(hash(loggedOut))!.revokedAt = new Date();
    await assert.rejects(refreshToken({ refreshToken: loggedOut }), unauthorized);

    // Two refreshes with one token at once both succeed.
    await tick();
    const concurrent = seed();
    const outcomes = await Promise.allSettled([refreshToken({ refreshToken: concurrent }), refreshToken({ refreshToken: concurrent })]);
    assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 2);

    // Inactive user: refused, and the token is not consumed.
    const inactive = seed();
    user.isActive = false;
    await assert.rejects(refreshToken({ refreshToken: inactive }), unauthorized);
    assert.equal(rows.get(hash(inactive))!.revokedAt, null);
    user.isActive = true;

    // Expired: refused, also through the reuse path.
    const expired = seed();
    rows.get(hash(expired))!.expiresAt = new Date(0);
    await assert.rejects(refreshToken({ refreshToken: expired }), unauthorized);

    console.log('Refresh regression passed: rollback, rotation, lost-response reuse (in and after the window), used/revoked replacement, logout, concurrent claims, inactive/expired session, unchanged response contract. Mock DB; no production data changed.');
  } finally {
    (prisma as any).$transaction = original;
    await prisma.$disconnect();
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});

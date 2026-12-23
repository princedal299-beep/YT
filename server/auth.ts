import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import {
  blockSecurityTarget,
  getSecurityBlocklist,
  getSecurityEvents,
  isSecurityTargetBlocked,
  recordSecurityEvent,
  unblockSecurityTarget,
} from './db.ts';

export type UserRole = 'admin';

export interface AdminSession {
  sub: string;
  email: string;
  role: UserRole;
  jti: string;
  csrf: string;
  ip: string;
  iat: number;
  exp: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SESSION_SECRET_FILE = path.resolve(DATA_DIR, '.session_secret');
const DEV_BOOTSTRAP_PASS_FILE = path.resolve(DATA_DIR, '.admin_bootstrap_password');
const COOKIE_NAME = 'kikimoo_admin_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

const revokedJtis = new Set<string>();

// Short-window trackers for aggressive login & request flooding
const failedByIp = new Map<string, { count: number; emails: Set<string>; resetAt: number }>();
const failedByEmail = new Map<string, { count: number; ips: Set<string>; resetAt: number }>();
const reqRateByIp = new Map<string, { count: number; unauthCount: number; resetAt: number }>();

const MAX_FAILED_LOGIN_BEFORE_BLOCK = 3;
const FAILED_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const UNAUTH_BURST_LIMIT_PER_MIN = 25;
const NON_API_FLOOD_LIMIT_PER_MIN = 120;
const UNAUTH_401_PROBE_LIMIT = 5;
const AUTH_RATE_LIMIT_PER_MIN = 180;
const BLOCK_DURATION_HOURS = 24;
const MAX_PASSWORD_LENGTH = 256;
const SENSITIVE_PROBE_RE = /(\/\.(env|git|dev\.vars)|^\/(data|config|server)\/|\.\.[/\\]|package\.json|wrangler\.toml)/i;

function pruneMapIfLarge<T extends { resetAt: number }>(map: Map<string, T>): void {
  if (map.size < 2000) return;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (v.resetAt <= now) map.delete(k);
  }
}

let cachedSessionSecret: string | null = null;
let cachedRuntimeScryptHash: string | null = null;

export function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) return envSecret;
  if (cachedSessionSecret) return cachedSessionSecret;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(SESSION_SECRET_FILE)) {
    const stored = fs.readFileSync(SESSION_SECRET_FILE, 'utf-8').trim();
    if (stored.length >= 32) {
      cachedSessionSecret = stored;
      return stored;
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SESSION_SECRET_FILE, generated + '\n', { encoding: 'utf-8', mode: 0o600 });
  cachedSessionSecret = generated;
  return generated;
}

export function getAdminEmail(): string {
  return (process.env.ADMIN_EMAIL?.trim() || 'admin@kikimootv.local').toLowerCase();
}

function getAdminUsername(): string {
  return (process.env.ADMIN_USERNAME?.trim() || 'admin').toLowerCase();
}

function getOrBuildScryptVerifierHash(): string | null {
  if (cachedRuntimeScryptHash) return cachedRuntimeScryptHash;

  const plainEnv = process.env.ADMIN_PASSWORD?.trim();
  if (plainEnv) {
    // Convert plain env secret once into an scrypt verifier hash so raw string comparisons are never used.
    // Prioritized over ADMIN_PASSWORD_HASH so a stale cached hash never shadows an updated ADMIN_PASSWORD secret.
    cachedRuntimeScryptHash = hashPasswordScrypt(plainEnv);
    return cachedRuntimeScryptHash;
  }

  const envHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (envHash && envHash.startsWith('scrypt$')) {
    return envHash;
  }

  if (process.env.NODE_ENV === 'production') {
    return null;
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  let devPass = '';
  if (fs.existsSync(DEV_BOOTSTRAP_PASS_FILE)) {
    devPass = fs.readFileSync(DEV_BOOTSTRAP_PASS_FILE, 'utf-8').trim();
  }
  if (devPass.length < 16) {
    devPass = crypto.randomBytes(18).toString('base64url');
    fs.writeFileSync(DEV_BOOTSTRAP_PASS_FILE, devPass + '\n', { encoding: 'utf-8', mode: 0o600 });
    console.warn(
      '[SECURITY] ADMIN_PASSWORD_HASH not set. Generated dev admin password in data/.admin_bootstrap_password',
    );
  }
  cachedRuntimeScryptHash = hashPasswordScrypt(devPass);
  return cachedRuntimeScryptHash;
}

export function isAdminAuthConfigured(): boolean {
  return Boolean(getOrBuildScryptVerifierHash());
}

function verifyHashedPassword(candidatePassword: string): boolean {
  if (!candidatePassword || candidatePassword.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  const verifierHash = getOrBuildScryptVerifierHash();
  if (!verifierHash) return false;
  const parts = verifierHash.split('$');
  if (parts.length !== 3) return false;
  const [alg, salt, expectedHex] = parts;
  if (!timingSafeEquals(alg, 'scrypt') || !salt || !expectedHex) return false;
  const derivedHex = crypto.scryptSync(candidatePassword, salt, 64).toString('hex');
  return timingSafeEquals(derivedHex, expectedHex);
}

export function getClientIp(req: Request): string {
  return (req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

export function getClientFingerprint(req: Request): string {
  const ua = String(req.headers['user-agent'] ?? 'unknown').slice(0, 200);
  const lang = String(req.headers['accept-language'] ?? '').slice(0, 60);
  return crypto.createHash('sha256').update(`${ua}|${lang}`).digest('hex').slice(0, 24);
}

function signSessionToken(session: AdminSession): string {
  const payloadB64 = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string): AdminSession | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  if (!timingSafeEquals(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as AdminSession;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      !parsed ||
      !timingSafeEquals(String(parsed.role ?? ''), 'admin') ||
      typeof parsed.sub !== 'string' ||
      typeof parsed.email !== 'string' ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.csrf !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= nowSec ||
      revokedJtis.has(parsed.jti)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function getAuthenticatedAdminSession(req: Request): AdminSession | null {
  const cookies = parseCookies(req);
  const rawToken = cookies[COOKIE_NAME];
  if (rawToken) {
    const fromCookie = verifySessionToken(rawToken);
    if (fromCookie) return fromCookie;
  }
  const authHeader = String(req.headers.authorization ?? '');
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) {
      return verifySessionToken(bearer);
    }
  }
  return null;
}

function setSessionCookie(req: Request, res: Response, token: string, maxAgeSeconds: number): void {
  const isProd = process.env.NODE_ENV === 'production';
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').toLowerCase();
  const isHttps = req.secure || forwardedProto.includes('https');
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    isHttps || isProd ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps || isProd) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function blockIpAndEmail(
  ip: string,
  email: string | null,
  fingerprint: string | null,
  reason: string,
  reqPath: string,
): void {
  blockSecurityTarget('ip', ip, reason, BLOCK_DURATION_HOURS);
  if (email) {
    blockSecurityTarget('email', email, reason, BLOCK_DURATION_HOURS);
  }
  if (fingerprint) {
    blockSecurityTarget('fingerprint', fingerprint, reason, BLOCK_DURATION_HOURS);
  }
  recordSecurityEvent({
    event_type: 'blocked_ip_and_email',
    ip_address: ip,
    email,
    path: reqPath,
    detail: reason,
  });
}

function extractCandidateEmail(req: Request): string | null {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const raw =
    typeof body.email === 'string'
      ? body.email
      : typeof body.username === 'string'
        ? body.username
        : typeof req.query?.email === 'string'
          ? req.query.email
          : '';
  const cleaned = raw.trim().toLowerCase();
  return cleaned || null;
}

export function enforceAdminRequestShield(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (req.path === '/api/health') {
    next();
    return;
  }

  const isDevAsset =
    process.env.NODE_ENV !== 'production' &&
    !req.path.startsWith('/api') &&
    (req.path.startsWith('/@') ||
      req.path.startsWith('/src/') ||
      req.path.startsWith('/node_modules/') ||
      req.path === '/favicon.ico');
  if (isDevAsset) {
    next();
    return;
  }

  const ip = getClientIp(req);
  const fingerprint = getClientFingerprint(req);
  const candidateEmail = extractCandidateEmail(req);

  // 0. Immediate block for sensitive file / path traversal probes (e.g. /.env, /data/, ../)
  const fullTarget = req.originalUrl || req.path || '';
  if (SENSITIVE_PROBE_RE.test(fullTarget)) {
    blockIpAndEmail(
      ip,
      candidateEmail,
      fingerprint,
      `Sensitive file / path traversal probe (${fullTarget.slice(0, 80)})`,
      req.path,
    );
    res.status(403).json({
      error: 'Forbidden: suspicious path probe blocked.',
    });
    return;
  }

  // 1. Immediate block if IP, client fingerprint, or email is already blocklisted
  const blockedIp = isSecurityTargetBlocked('ip', ip);
  if (blockedIp) {
    res.status(403).json({
      error: 'Access blocked due to suspicious or aggressive activity.',
    });
    return;
  }

  const blockedFp = isSecurityTargetBlocked('fingerprint', fingerprint);
  if (blockedFp) {
    // Same attacker signature from another IP -> immediately block this IP too
    blockIpAndEmail(
      ip,
      candidateEmail,
      null,
      `Matched blocked client fingerprint (${blockedFp.reason})`,
      req.path,
    );
    res.status(403).json({
      error: 'Access blocked due to matched suspicious client pattern.',
    });
    return;
  }

  if (candidateEmail) {
    const blockedEmail = isSecurityTargetBlocked('email', candidateEmail);
    if (blockedEmail) {
      // Blocked email attempted from another IP -> immediately block that IP too
      blockIpAndEmail(
        ip,
        candidateEmail,
        fingerprint,
        `Attempted access with blocked email (${blockedEmail.reason})`,
        req.path,
      );
      res.status(403).json({
        error: 'This account and IP have been blocked due to aggressive access attempts.',
      });
      return;
    }
  }

  // 2. Request-flooding & admin-panel probing rate guard
  const session = getAuthenticatedAdminSession(req);
  const nowMs = Date.now();
  pruneMapIfLarge(reqRateByIp);
  const bucket = reqRateByIp.get(ip);
  const current =
    bucket && bucket.resetAt > nowMs
      ? bucket
      : { count: 0, unauthCount: 0, resetAt: nowMs + 60_000 };
  current.count += 1;
  reqRateByIp.set(ip, current);

  const isApiOrAuth = req.path.startsWith('/api');
  if (!session && isApiOrAuth && current.count > UNAUTH_BURST_LIMIT_PER_MIN) {
    blockIpAndEmail(
      ip,
      candidateEmail,
      fingerprint,
      `Unauthenticated admin API flood (${current.count} req/min)`,
      req.path,
    );
    res.status(403).json({
      error: 'Too many requests to admin panel. IP and identifier blocked.',
    });
    return;
  }

  if (
    process.env.NODE_ENV === 'production' &&
    !session &&
    !isApiOrAuth &&
    current.count > NON_API_FLOOD_LIMIT_PER_MIN
  ) {
    blockIpAndEmail(
      ip,
      candidateEmail,
      fingerprint,
      `Excessive unauthenticated panel requests (${current.count} req/min)`,
      req.path,
    );
    res.status(403).json({
      error: 'Too many requests to admin panel. IP blocked.',
    });
    return;
  }

  if (session && current.count > AUTH_RATE_LIMIT_PER_MIN) {
    res.status(429).json({
      error: 'Admin API rate limit exceeded. Slow down requests.',
    });
    return;
  }

  // Track 401/403 probing responses from unauthenticated clients
  if (!session && isApiOrAuth) {
    res.on('finish', () => {
      if ((res.statusCode === 401 || res.statusCode === 403) && req.path !== '/api/auth/session') {
        const latest = reqRateByIp.get(ip);
        if (!latest) return;
        latest.unauthCount += 1;
        if (latest.unauthCount >= UNAUTH_401_PROBE_LIMIT) {
          blockIpAndEmail(
            ip,
            candidateEmail,
            fingerprint,
            `Repeated unauthorized admin panel probing (${latest.unauthCount} denials)`,
            req.path,
          );
        }
      }
    });
  }

  next();
}

export function handleGetSession(req: Request, res: Response): void {
  const session = getAuthenticatedAdminSession(req);
  if (!session) {
    res.json({
      authenticated: false,
      role: null,
      username: null,
      email: null,
      csrf_token: null,
      auth_configured: isAdminAuthConfigured(),
    });
    return;
  }
  res.json({
    authenticated: true,
    role: session.role,
    username: session.sub,
    email: session.email,
    csrf_token: session.csrf,
    expires_at: new Date(session.exp * 1000).toISOString(),
    auth_configured: true,
  });
}

export function handleAdminLogin(req: Request, res: Response): void {
  if (!isAdminAuthConfigured()) {
    res.status(503).json({
      error: 'Admin credentials are not configured on the server (set ADMIN_PASSWORD_HASH or ADMIN_PASSWORD).',
    });
    return;
  }

  const ip = getClientIp(req);
  const fingerprint = getClientFingerprint(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawIdentifier =
    typeof body.email === 'string'
      ? body.email.trim().toLowerCase()
      : typeof body.username === 'string'
        ? body.username.trim().toLowerCase()
        : '';
  const password = typeof body.password === 'string' ? body.password : '';

  const expectedEmail = getAdminEmail();
  const expectedUsername = getAdminUsername();
  const identifierOk =
    rawIdentifier.length > 0 &&
    (timingSafeEquals(rawIdentifier, expectedEmail) ||
      timingSafeEquals(rawIdentifier, expectedUsername));

  // Always run scrypt verification even if identifier didn't match to prevent timing enumeration
  const passwordOk =
    password.length > 0 && verifyHashedPassword(password);

  if (!identifierOk || !passwordOk) {
    const nowMs = Date.now();
    const targetEmailKey = rawIdentifier || expectedEmail;

    pruneMapIfLarge(failedByIp);
    pruneMapIfLarge(failedByEmail);

    const ipState = failedByIp.get(ip);
    const curIp =
      ipState && ipState.resetAt > nowMs
        ? ipState
        : { count: 0, emails: new Set<string>(), resetAt: nowMs + FAILED_WINDOW_MS };
    curIp.count += 1;
    curIp.emails.add(targetEmailKey);
    failedByIp.set(ip, curIp);

    const emailState = failedByEmail.get(targetEmailKey);
    const curEmail =
      emailState && emailState.resetAt > nowMs
        ? emailState
        : { count: 0, ips: new Set<string>(), resetAt: nowMs + FAILED_WINDOW_MS };
    curEmail.count += 1;
    curEmail.ips.add(ip);
    failedByEmail.set(targetEmailKey, curEmail);

    recordSecurityEvent({
      event_type: 'failed_login',
      ip_address: ip,
      email: targetEmailKey,
      path: req.path,
      detail: `Failed admin login (${curIp.count} from IP, ${curEmail.count} for email)`,
    });

    if (
      curIp.count >= MAX_FAILED_LOGIN_BEFORE_BLOCK ||
      curEmail.count >= MAX_FAILED_LOGIN_BEFORE_BLOCK
    ) {
      // Block both the attacking IP(s) and the targeted email(s) + client fingerprint
      const reason = `Aggressive login attempts (${curIp.count} IP failures / ${curEmail.count} email failures)`;
      for (const badIp of curEmail.ips) {
        blockSecurityTarget('ip', badIp, reason, BLOCK_DURATION_HOURS);
      }
      for (const badEmail of curIp.emails) {
        blockSecurityTarget('email', badEmail, reason, BLOCK_DURATION_HOURS);
      }
      blockIpAndEmail(ip, targetEmailKey, fingerprint, reason, req.path);

      res.status(403).json({
        error: 'Aggressive login detected. This IP and email have been blocked.',
      });
      return;
    }

    res.status(401).json({
      error: `Invalid admin credentials (${MAX_FAILED_LOGIN_BEFORE_BLOCK - curIp.count} attempt(s) remaining before IP & email block).`,
    });
    return;
  }

  failedByIp.delete(ip);
  failedByEmail.delete(rawIdentifier);

  const nowSec = Math.floor(Date.now() / 1000);
  const session: AdminSession = {
    sub: expectedUsername,
    email: expectedEmail,
    role: 'admin',
    jti: crypto.randomBytes(16).toString('hex'),
    csrf: crypto.randomBytes(24).toString('base64url'),
    ip,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };

  const token = signSessionToken(session);
  setSessionCookie(req, res, token, SESSION_TTL_SECONDS);
  res.json({
    authenticated: true,
    role: session.role,
    username: session.sub,
    email: session.email,
    csrf_token: session.csrf,
    session_token: token,
    expires_at: new Date(session.exp * 1000).toISOString(),
    auth_configured: true,
  });
}

export function handleAdminLogout(req: Request, res: Response): void {
  const session = getAuthenticatedAdminSession(req);
  if (session) {
    revokedJtis.add(session.jti);
  }
  setSessionCookie(req, res, '', 0);
  res.json({ ok: true });
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const studioToken = process.env.STUDIO_API_TOKEN?.trim();
  if (studioToken) {
    const authHeader = String(req.headers.authorization ?? '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (bearer && timingSafeEquals(bearer, studioToken)) {
      next();
      return;
    }
  }

  const session = getAuthenticatedAdminSession(req);
  if (!session) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  if (!timingSafeEquals(session.role, 'admin')) {
    res.status(403).json({ error: 'Forbidden: admin role required.' });
    return;
  }

  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
  if (isMutation) {
    const csrfHeader = String(req.headers['x-csrf-token'] ?? '');
    if (!csrfHeader || !timingSafeEquals(csrfHeader, session.csrf)) {
      res.status(403).json({ error: 'Invalid or missing CSRF token.' });
      return;
    }
  }

  next();
}

export function getSecurityDashboardSnapshot() {
  return {
    blocked_targets: getSecurityBlocklist(),
    recent_events: getSecurityEvents(30),
  };
}

export function unblockTargetByKey(targetKey: string): void {
  unblockSecurityTarget(targetKey);
}

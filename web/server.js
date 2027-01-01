import 'dotenv/config';
import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, readdir, realpath, stat, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_EXCLUDED_CHANNEL_IDS,
  DEFAULT_IDLE_CHANNEL_ID,
  parseExcludedChannelIds,
} from '../src/channel-policy.js';

const scrypt = promisify(scryptCallback);
const WEB_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const SESSION_DURATION_SECONDS = 12 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 5;
const MAX_BODY_BYTES = 8 * 1024;
const MAX_RECORDINGS_PER_PAGE = 100;
const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function sign(payload, secret) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function getCookie(request, name) {
  const cookies = request.headers.cookie?.split(';') ?? [];
  for (const entry of cookies) {
    const separator = entry.indexOf('=');
    if (separator < 0 || entry.slice(0, separator).trim() !== name) continue;
    return entry.slice(separator + 1).trim();
  }
  return null;
}

function sessionCookie(token, secure, maxAge) {
  const name = secure ? '__Host-voice_session' : 'voice_session';
  const attributes = [
    `${name}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}

function isSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function sendJson(response, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  response.end(body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    let rejected = false;
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      if (rejected) return;
      size += Buffer.byteLength(chunk);
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(Object.assign(new Error('Request body is too large'), { status: 413 }));
        return;
      }
      body += chunk;
    });
    request.on('end', () => {
      if (rejected) return;
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });
    request.on('error', reject);
  });
}

function makeSessionToken(secret) {
  const nonce = randomBytes(16).toString('base64url');
  const expiresAt = Date.now() + SESSION_DURATION_SECONDS * 1000;
  const payload = Buffer.from(
    JSON.stringify({
      expiresAt,
      nonce,
    }),
  ).toString('base64url');
  return { token: `${payload}.${sign(payload, secret)}`, nonce, expiresAt };
}

function readSession(request, secret, cookieName) {
  const token = getCookie(request, cookieName);
  if (!token) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return null;
  if (!safeEqual(signature, sign(payload, secret))) return null;

  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number.isFinite(session.expiresAt) && session.expiresAt > Date.now() &&
      typeof session.nonce === 'string'
      ? session
      : null;
  } catch {
    return null;
  }
}

function isInsideDirectory(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

function parseRecordingName(filename) {
  const match = filename.match(/^(\d{2}\.\d{2}\.\d{4})-(.+)\.mp3$/i);
  return {
    date: match?.[1] ?? '',
    displayName: match?.[2]?.replace(/-(\d{2,})$/, ' · hissə $1').replace(/-/g, ' ') ?? filename,
  };
}

async function listRecordings(rootDirectory, excludedChannelIds) {
  const recordings = [];
  let guilds;
  try {
    guilds = await readdir(rootDirectory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return recordings;
    throw error;
  }

  for (const guild of guilds) {
    if (!guild.isDirectory() || guild.name.startsWith('.')) continue;
    const guildPath = path.join(rootDirectory, guild.name);
    const channels = await readdir(guildPath, { withFileTypes: true });

    for (const channel of channels) {
      if (!channel.isDirectory() || channel.name.startsWith('.')) continue;
      if (excludedChannelIds.some((id) => channel.name.startsWith(`${id}-`))) continue;
      const channelPath = path.join(guildPath, channel.name);
      const files = await readdir(channelPath, { withFileTypes: true });
      const channelName = channel.name.replace(/^\d+-/, '').replace(/-/g, ' ');

      for (const file of files) {
        if (!file.isFile() || !file.name.toLowerCase().endsWith('.mp3')) continue;
        const absolutePath = path.join(channelPath, file.name);
        const details = await stat(absolutePath);
        if (!details.isFile()) continue;
        const relativePath = path.relative(rootDirectory, absolutePath);
        const parsed = parseRecordingName(file.name);
        recordings.push({
          id: Buffer.from(relativePath).toString('base64url'),
          name: file.name,
          date: parsed.date,
          channel: channelName,
          displayChannel: parsed.displayName,
          size: details.size,
          modifiedAt: details.mtime.toISOString(),
        });
      }
    }
  }

  recordings.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
  return recordings;
}

async function resolveRecording(rootDirectory, id, excludedChannelIds) {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(id)) return null;
  const relative = Buffer.from(id, 'base64url').toString('utf8');
  if (Buffer.from(relative).toString('base64url') !== id) return null;
  const parts = relative.split(path.sep);
  if (parts.length !== 3 || parts.some((part) => !part || part.startsWith('.'))) return null;
  if (excludedChannelIds.some((channelId) => parts[1].startsWith(`${channelId}-`))) return null;
  if (!parts[2].toLowerCase().endsWith('.mp3')) return null;

  const absolutePath = path.resolve(rootDirectory, relative);
  if (!isInsideDirectory(rootDirectory, absolutePath)) return null;

  try {
    const actualRoot = await realpath(rootDirectory);
    const actualPath = await realpath(absolutePath);
    if (!isInsideDirectory(actualRoot, actualPath)) return null;
    const details = await stat(actualPath);
    return details.isFile() ? { filePath: actualPath, details, name: path.basename(actualPath) } : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

function getByteRange(header, size) {
  if (!header) return null;
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return false;

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return false;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return false;
  return { start, end: Math.min(end, size - 1) };
}

export function createWebServer({
  username,
  password,
  sessionSecret,
  recordingsDirectory,
  idleChannelId = DEFAULT_IDLE_CHANNEL_ID,
  excludedChannelIds = DEFAULT_EXCLUDED_CHANNEL_IDS,
  secureCookies = false,
  trustProxy = false,
  logger = console,
}) {
  if (!username || !password || password.length < 12) {
    throw new Error('WEB_ADMIN_USERNAME and a WEB_ADMIN_PASSWORD of at least 12 characters are required');
  }
  if (!sessionSecret || Buffer.byteLength(sessionSecret) < 32) {
    throw new Error('WEB_SESSION_SECRET must contain at least 32 bytes');
  }

  const rootDirectory = path.resolve(recordingsDirectory);
  const excludedIds = parseExcludedChannelIds(idleChannelId, excludedChannelIds.join(','));
  const cookieName = secureCookies ? '__Host-voice_session' : 'voice_session';
  const secret = Buffer.from(sessionSecret);
  const salt = createHmac('sha256', secret).update('voice-recorder-admin-password').digest();
  const expectedUsername = createHmac('sha256', secret).update(username).digest();
  const loginAttempts = new Map();
  const activeSessions = new Map();
  const configuredPasswordHash = scrypt(password, salt, 64);
  const getActiveSession = (request) => {
    const session = readSession(request, secret, cookieName);
    if (!session || activeSessions.get(session.nonce) !== session.expiresAt) return null;
    return session;
  };

  return createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; media-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:",
    );

    try {
      const url = new URL(request.url, 'http://localhost');
      const pathname = url.pathname;

      if (pathname === '/api/session' && request.method === 'GET') {
        return sendJson(response, 200, { authenticated: Boolean(getActiveSession(request)) });
      }

      if (pathname === '/api/login' && request.method === 'POST') {
        if (!isSameOrigin(request)) return sendJson(response, 403, { error: 'Origin yoxlamasi ugursuz oldu.' });
        const remoteAddress = request.socket.remoteAddress ?? 'unknown';
        const isLoopbackProxy = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress);
        const forwardedAddress = trustProxy && isLoopbackProxy
          ? request.headers['x-forwarded-for']?.split(',')[0]?.trim()
          : null;
        const address = forwardedAddress || remoteAddress;
        const now = Date.now();
        const attempts = (loginAttempts.get(address) ?? []).filter((time) => now - time < LOGIN_WINDOW_MS);
        if (attempts.length >= LOGIN_ATTEMPT_LIMIT) {
          loginAttempts.set(address, attempts);
          if (loginAttempts.size > 10_000) {
            for (const [ip, times] of loginAttempts) {
              if (times.every((time) => now - time >= LOGIN_WINDOW_MS)) loginAttempts.delete(ip);
            }
          }
          return sendJson(response, 429, { error: 'Cox sayda cehd. 15 deqiqe sonra yeniden yoxlayin.' });
        }
        attempts.push(now);
        loginAttempts.set(address, attempts);

        const input = await readJson(request);
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          return sendJson(response, 400, { error: 'Yanlis giris melumati.' });
        }
        const suppliedUsername = typeof input.username === 'string' ? input.username : '';
        const suppliedPassword = typeof input.password === 'string' ? input.password : '';
        const suppliedUsernameHash = createHmac('sha256', secret).update(suppliedUsername).digest();
        const [actualPasswordHash, validPasswordHash] = await Promise.all([
          scrypt(suppliedPassword, salt, 64),
          configuredPasswordHash,
        ]);
        if (!safeEqual(suppliedUsernameHash, expectedUsername) || !safeEqual(actualPasswordHash, validPasswordHash)) {
          return sendJson(response, 401, { error: 'Istifadeci adi ve ya parol yanlisdir.' });
        }

        loginAttempts.delete(address);
        const session = makeSessionToken(secret);
        if (activeSessions.size >= 10_000) {
          for (const [nonce, expiresAt] of activeSessions) {
            if (expiresAt <= now) activeSessions.delete(nonce);
          }
          if (activeSessions.size >= 10_000) {
            activeSessions.delete(activeSessions.keys().next().value);
          }
        }
        activeSessions.set(session.nonce, session.expiresAt);
        return sendJson(response, 200, { authenticated: true }, {
          'Set-Cookie': sessionCookie(session.token, secureCookies, SESSION_DURATION_SECONDS),
        });
      }

      if (pathname.startsWith('/api/')) {
        const session = getActiveSession(request);
        if (!session) {
          return sendJson(response, 401, { error: 'Davam etmek ucun daxil olun.' });
        }

        if (pathname === '/api/logout' && request.method === 'POST') {
          if (!isSameOrigin(request)) return sendJson(response, 403, { error: 'Origin yoxlamasi ugursuz oldu.' });
          activeSessions.delete(session.nonce);
          return sendJson(response, 200, { authenticated: false }, {
            'Set-Cookie': sessionCookie('', secureCookies, 0),
          });
        }

        if (pathname === '/api/recordings' && request.method === 'GET') {
          const allRecordings = await listRecordings(rootDirectory, excludedIds);
          const search = (url.searchParams.get('q') ?? '').trim().toLocaleLowerCase();
          const channel = url.searchParams.get('channel') ?? '';
          const date = url.searchParams.get('date') ?? '';
          const filtered = allRecordings.filter((recording) =>
            (!search || `${recording.name} ${recording.channel}`.toLocaleLowerCase().includes(search)) &&
            (!channel || recording.channel === channel) &&
            (!date || recording.date === date),
          );
          const page = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
          const pageSize = Math.min(
            MAX_RECORDINGS_PER_PAGE,
            Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '25', 10) || 25),
          );
          const start = (page - 1) * pageSize;
          const channels = [...new Set(allRecordings.map((recording) => recording.channel))]
            .sort((left, right) => left.localeCompare(right));
          return sendJson(response, 200, {
            recordings: filtered.slice(start, start + pageSize),
            total: filtered.length,
            page,
            pageSize,
            channels,
            stats: {
              count: allRecordings.length,
              bytes: allRecordings.reduce((sum, item) => sum + item.size, 0),
              channels: channels.length,
            },
          });
        }

        const deleteRoute = pathname.match(/^\/api\/recordings\/([A-Za-z0-9_-]+)$/);
        if (deleteRoute && request.method === 'DELETE') {
          if (!request.headers.origin || !isSameOrigin(request)) {
            return sendJson(response, 403, { error: 'Origin yoxlamasi ugursuz oldu.' });
          }
          const recording = await resolveRecording(rootDirectory, deleteRoute[1], excludedIds);
          if (!recording) return sendJson(response, 404, { error: 'Audio fayli tapilmadi.' });

          try {
            await unlink(recording.filePath);
          } catch (error) {
            if (error.code === 'ENOENT') return sendJson(response, 404, { error: 'Audio fayli tapilmadi.' });
            throw error;
          }
          return sendJson(response, 200, { deleted: true });
        }

        const recordingRoute = pathname.match(/^\/api\/recordings\/([A-Za-z0-9_-]+)\/audio$/);
        if (recordingRoute && ['GET', 'HEAD'].includes(request.method)) {
          const recording = await resolveRecording(rootDirectory, recordingRoute[1], excludedIds);
          if (!recording) return sendJson(response, 404, { error: 'Audio fayli tapilmadi.' });

          const range = getByteRange(request.headers.range, recording.details.size);
          if (range === false) {
            response.writeHead(416, { 'Content-Range': `bytes */${recording.details.size}`, 'Cache-Control': 'no-store' });
            return response.end();
          }
          const start = range?.start ?? 0;
          const end = range?.end ?? recording.details.size - 1;
          const download = url.searchParams.get('download') === '1';
          const safeFilename = recording.name.replace(/["\r\n]/g, '_');
          response.writeHead(range ? 206 : 200, {
            'Content-Type': 'audio/mpeg',
            'Content-Length': Math.max(0, end - start + 1),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, no-store',
            'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(safeFilename)}`,
            ...(range ? { 'Content-Range': `bytes ${start}-${end}/${recording.details.size}` } : {}),
          });
          if (request.method === 'HEAD') return response.end();
          const stream = createReadStream(recording.filePath, { start, end });
          stream.on('error', (error) => {
            logger.error(`[web] Audio stream failed: ${error.stack ?? error}`);
            if (!response.headersSent) sendJson(response, 500, { error: 'Audio oxunmadi.' });
            else response.destroy(error);
          });
          return stream.pipe(response);
        }

        return sendJson(response, 404, { error: 'API endpoint tapilmadi.' });
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return sendJson(response, 405, { error: 'Method desteklenmir.' }, { Allow: 'GET, HEAD' });
      }
      const staticFile = STATIC_FILES.get(pathname);
      if (!staticFile) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return response.end('Sehife tapilmadi');
      }
      const filePath = path.join(WEB_DIRECTORY, staticFile[0]);
      await access(filePath);
      const details = await stat(filePath);
      response.writeHead(200, {
        'Content-Type': staticFile[1],
        'Content-Length': details.size,
        'Cache-Control': 'no-cache',
      });
      if (request.method === 'HEAD') return response.end();
      return createReadStream(filePath).pipe(response);
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      logger.error(`[web] Request failed: ${error.stack ?? error}`);
      return sendJson(response, error.status ?? 500, {
        error: error.status ? error.message : 'Server xetasi bas verdi.',
      });
    }
  });
}

function getConfig() {
  const port = Number.parseInt(process.env.WEB_PORT ?? '3000', 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WEB_PORT must be between 1 and 65535');
  const secureCookies = process.env.WEB_COOKIE_SECURE === 'true';
  const recordingsDirectory = process.env.RECORDINGS_DIR?.trim() || './recordings';
  return {
    username: process.env.WEB_ADMIN_USERNAME,
    password: process.env.WEB_ADMIN_PASSWORD,
    sessionSecret: process.env.WEB_SESSION_SECRET,
    recordingsDirectory,
    secureCookies,
    trustProxy: process.env.WEB_TRUST_PROXY === 'true',
    idleChannelId: process.env.IDLE_CHANNEL_ID?.trim() || DEFAULT_IDLE_CHANNEL_ID,
    excludedChannelIds: parseExcludedChannelIds(
      process.env.IDLE_CHANNEL_ID?.trim() || DEFAULT_IDLE_CHANNEL_ID,
      process.env.EXCLUDED_CHANNEL_IDS ?? '',
    ),
    port,
    host: process.env.WEB_HOST?.trim() || '0.0.0.0',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const config = getConfig();
    const server = createWebServer(config);
    server.listen(config.port, config.host, () => {
      console.info(`Voice recordings web panel listening on ${config.host}:${config.port}`);
      if (!config.secureCookies) {
        console.warn('WEB_COOKIE_SECURE is false. Put this server behind HTTPS before exposing it to the internet.');
      }
    });
    const shutdown = () => server.close(() => process.exit(0));
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    console.error(error.stack ?? error);
    process.exitCode = 1;
  }
}

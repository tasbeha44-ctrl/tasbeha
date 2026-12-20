/**
 * Tasbeha Unified Backend Core
 * Shared across local Node.js server (serve.js) and Vercel Serverless Function (api/index.js).
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PRODUCTS_JSON_PATH = path.join(ROOT, 'products.json');
const INDEX_HTML_PATH = path.join(ROOT, 'index.html');
const PRODUCTS_DIR = path.join(ROOT, 'products');

const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
const DEFAULT_SALT = 'tasbeha_salt_2026_@_sec_!';
const DEFAULT_ADMIN_HASH = '';
const ADMIN_SALT = process.env.ADMIN_PASSWORD_SALT || DEFAULT_SALT;
const SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || (
  IS_VERCEL ? '' : crypto.createHash('sha256').update(DEFAULT_ADMIN_HASH + '_session_key').digest('hex')
);

const MAX_JSON_BODY_SIZE = 7 * 1024 * 1024; // 7 MB (supports base64 image uploads up to 5 MB)
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const SESSION_TTL_MS = 30 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 5;

function hashPassword(password, salt = ADMIN_SALT) {
  if (typeof password !== 'string') return '';
  return crypto.createHash('sha256').update(password + salt).digest('hex');
}

const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || (
  process.env.ADMIN_PASSWORD
    ? hashPassword(process.env.ADMIN_PASSWORD, ADMIN_SALT)
    : (IS_VERCEL ? '' : DEFAULT_ADMIN_HASH)
);

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.tailwindcss.com https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self';"
};

function verifyPassword(password, storedHash = ADMIN_PASSWORD_HASH, salt = ADMIN_SALT) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const computedHex = hashPassword(password, salt);
  const normalizedStored = storedHash.trim().toLowerCase();
  const bufA = Buffer.from(computedHex, 'utf8');
  const bufB = Buffer.from(normalizedStored, 'utf8');

  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function signSessionToken(token, expMs) {
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`${token}:${expMs}`).digest('hex');
  return `${expMs}.${sig}`;
}

function verifySessionSignature(token, sigCookie) {
  if (!token || !sigCookie || typeof sigCookie !== 'string') return null;
  const parts = sigCookie.split('.');
  if (parts.length !== 2) return null;
  const expMs = parseInt(parts[0], 10);
  const providedSig = parts[1];
  if (!Number.isFinite(expMs) || Date.now() > expMs) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(`${token}:${expMs}`).digest('hex');
  const bufA = Buffer.from(providedSig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length) return null;
  if (!crypto.timingSafeEqual(bufA, bufB)) return null;
  return Math.max(0, Math.ceil((expMs - Date.now()) / 1000));
}

// ==========================================
// RATE LIMITER & SESSION MANAGER
// ==========================================
const failedLoginAttempts = new Map();

const rateLimiter = {
  isLocked(ip, now = Date.now()) {
    const timestamps = failedLoginAttempts.get(ip);
    if (!timestamps || timestamps.length === 0) {
      return { locked: false, remainingAttempts: RATE_LIMIT_MAX_FAILURES };
    }
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    const recent = timestamps.filter(t => t > cutoff);
    if (recent.length === 0) {
      failedLoginAttempts.delete(ip);
      return { locked: false, remainingAttempts: RATE_LIMIT_MAX_FAILURES };
    }
    failedLoginAttempts.set(ip, recent);
    if (recent.length >= RATE_LIMIT_MAX_FAILURES) {
      const timeRemainingMs = (recent[0] + RATE_LIMIT_WINDOW_MS) - now;
      return {
        locked: true,
        retryAfterSeconds: Math.max(1, Math.ceil(timeRemainingMs / 1000)),
        remainingAttempts: 0
      };
    }
    return { locked: false, remainingAttempts: RATE_LIMIT_MAX_FAILURES - recent.length };
  },
  recordFailure(ip, now = Date.now()) {
    const timestamps = failedLoginAttempts.get(ip) || [];
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    const recent = timestamps.filter(t => t > cutoff);
    recent.push(now);
    failedLoginAttempts.set(ip, recent);
    return Math.max(0, RATE_LIMIT_MAX_FAILURES - recent.length);
  },
  clearFailures(ip) {
    failedLoginAttempts.delete(ip);
  }
};

const activeSessions = new Map();
const revokedTokens = new Set();

const sessionManager = {
  createSession(ip) {
    const token = generateSessionToken();
    const now = Date.now();
    activeSessions.set(token, { token, createdAt: now, lastActivity: now, ip });
    return token;
  },
  validateSession(token, touch = false, sigCookie = null) {
    if (!token || typeof token !== 'string' || revokedTokens.has(token)) return null;
    const session = activeSessions.get(token);
    if (session) {
      const now = Date.now();
      if (now - session.lastActivity > SESSION_TTL_MS) {
        activeSessions.delete(token);
        return null;
      }
      const remainingSeconds = Math.max(0, Math.ceil((session.lastActivity + SESSION_TTL_MS - now) / 1000));
      if (touch) session.lastActivity = now;
      return { valid: true, remainingSeconds, session };
    }
    // Fallback for stateless Vercel serverless instances using signed companion cookie
    if (sigCookie) {
      const remainingSeconds = verifySessionSignature(token, sigCookie);
      if (remainingSeconds !== null) {
        return { valid: true, remainingSeconds, session: { token, stateless: true } };
      }
    }
    return null;
  },
  destroySession(token) {
    if (!token) return false;
    revokedTokens.add(token);
    return activeSessions.delete(token);
  }
};

// ==========================================
// SANITIZATION & VALIDATION
// ==========================================
function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeInput(input) {
  if (typeof input === 'string') return escapeHtml(input);
  if (Array.isArray(input)) return input.map(item => sanitizeInput(item));
  if (input !== null && typeof input === 'object') {
    const cleanObj = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      cleanObj[escapeHtml(key)] = sanitizeInput(value);
    }
    return cleanObj;
  }
  return input;
}

const VALID_CATEGORIES = ['dresses', 'abayas', 'scarves', 'accessories'];
const CATEGORY_AR_MAP = {
  dresses: 'فساتين مرسومة',
  abayas: 'عبايات فنية',
  scarves: 'إسكارفات مطرزة',
  accessories: 'إكسسوارات وحقائب'
};

function sanitizeProduct(raw, fallbackId) {
  const cat = VALID_CATEGORIES.includes(String(raw.category || '').trim())
    ? String(raw.category).trim()
    : 'dresses';
  const priceNum = Number(raw.price);
  if (!Number.isFinite(priceNum) || priceNum <= 0) {
    return { error: 'السعر يجب أن يكون رقماً موجباً' };
  }
  const name = escapeHtml(String(raw.name || '').trim());
  if (!name) {
    return { error: 'اسم المنتج مطلوب' };
  }

  let safeImage = String(raw.image || 'products/product-57.jpg').trim();
  if (safeImage.startsWith('javascript:') || safeImage.includes('..')) {
    safeImage = 'products/product-57.jpg';
  }

  return {
    product: {
      id: Number.isInteger(Number(raw.id)) && Number(raw.id) > 0 ? Number(raw.id) : fallbackId,
      name,
      category: cat,
      category_ar: escapeHtml(String(raw.category_ar || CATEGORY_AR_MAP[cat] || 'أزياء').trim()),
      price: Math.round(priceNum),
      image: escapeHtml(safeImage),
      badge: raw.badge ? escapeHtml(String(raw.badge).trim()) : undefined,
      isHandmade: raw.isHandmade !== undefined ? Boolean(raw.isHandmade) : true,
      description: escapeHtml(String(raw.description || '').trim()),
      sizes: Array.isArray(raw.sizes) ? raw.sizes.map(s => escapeHtml(String(s).trim())).filter(Boolean) : [],
      hidden: Boolean(raw.hidden)
    }
  };
}

// ==========================================
// HTTP HELPERS
// ==========================================
function getClientIp(req) {
  let ip = '';
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded && typeof forwarded === 'string') {
    ip = forwarded.split(',')[0].trim();
  } else if (req.headers['x-real-ip'] && typeof req.headers['x-real-ip'] === 'string') {
    ip = req.headers['x-real-ip'].trim();
  } else if (req.socket && req.socket.remoteAddress) {
    ip = req.socket.remoteAddress;
  }
  if (!ip) ip = '127.0.0.1';
  if (ip.startsWith('::ffff:')) ip = ip.substring(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

function parseCookies(req) {
  const list = {};
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader || typeof cookieHeader !== 'string') return list;
  for (const rawPair of cookieHeader.split(';')) {
    const pair = rawPair.trim();
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) {
      list[pair] = '';
    } else {
      const k = pair.slice(0, eqIdx).trim();
      const v = pair.slice(eqIdx + 1).trim();
      try { list[k] = decodeURIComponent(v); } catch (_) { list[k] = v; }
    }
  }
  return list;
}

function getSessionAuth(req) {
  const cookies = parseCookies(req);
  const sigCookie = cookies['tasbeha_sig'] || null;
  const authHeader = req.headers['authorization'];
  if (authHeader && typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (match) return { token: match[1], sigCookie };
  }
  if (cookies['tasbeha_session']) {
    return { token: cookies['tasbeha_session'], sigCookie };
  }
  return { token: null, sigCookie };
}

function applySecurityHeaders(res, isApi = false) {
  for (const [header, val] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(header, val);
  }
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
}

function handleCors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  applySecurityHeaders(res, true);
  for (const [key, val] of Object.entries(extraHeaders)) {
    res.setHeader(key, val);
  }
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=UTF-8' });
  res.end(JSON.stringify(data));
}

function sendError(res, statusCode, message, extra = {}) {
  sendJson(res, statusCode, { error: message, ...extra });
}

function parseJsonBody(req, { maxBytes = MAX_JSON_BODY_SIZE } = {}) {
  // Support pre-parsed body on Vercel serverless requests
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const contentLength = parseInt(req.headers['content-length'], 10);
    if (!isNaN(contentLength) && contentLength > maxBytes) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      return reject(err);
    }
    let totalBytes = 0;
    const chunks = [];
    req.on('data', chunk => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.destroy();
        const err = new Error('Payload too large');
        err.statusCode = 413;
        return reject(err);
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

// ==========================================
// ATOMIC CATALOG PERSISTENCE + GITHUB SYNC
// ==========================================
function readCatalog() {
  const raw = fs.readFileSync(PRODUCTS_JSON_PATH, 'utf8');
  return JSON.parse(raw);
}

function writeCatalogAtomic(products) {
  const tmpPath = PRODUCTS_JSON_PATH + `.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(products, null, 2), 'utf8');
  fs.renameSync(tmpPath, PRODUCTS_JSON_PATH);

  // Also sync embedded array in index.html so static fallback stays identical
  try {
    let indexHtml = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
    const prodStart = indexHtml.indexOf('products: [');
    if (prodStart !== -1) {
      let depth = 0;
      let endIdx = -1;
      for (let i = prodStart + 10; i < indexHtml.length; i++) {
        if (indexHtml[i] === '[') depth++;
        else if (indexHtml[i] === ']') {
          if (depth === 0) {
            endIdx = i;
            break;
          }
          depth--;
        }
      }
      if (endIdx !== -1) {
        const formatted = JSON.stringify(products, null, 16).replace(/\n/g, '\n                ');
        const updatedHtml = indexHtml.slice(0, prodStart + 10) + formatted + indexHtml.slice(endIdx + 1);
        const tmpHtml = INDEX_HTML_PATH + `.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpHtml, updatedHtml, 'utf8');
        fs.renameSync(tmpHtml, INDEX_HTML_PATH);
      }
    }
  } catch (e) {
    // Non-fatal in read-only environments
  }
}

function resolveGithubToken(bodyToken) {
  if (bodyToken && typeof bodyToken === 'string' && bodyToken.trim()) {
    return bodyToken.trim();
  }
  if (process.env.GITHUB_TOKEN) {
    return process.env.GITHUB_TOKEN.trim();
  }
  return '';
}

function githubApiRequest(method, apiPath, ghToken, payloadObj = null) {
  return new Promise((resolve, reject) => {
    const bodyStr = payloadObj ? JSON.stringify(payloadObj) : null;
    const headers = {
      'User-Agent': 'Tasbeha-Admin-Sync',
      'Authorization': `Bearer ${ghToken}`,
      'Accept': 'application/vnd.github.v3+json'
    };
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const req = https.request({
      hostname: 'api.github.com',
      path: apiPath,
      method,
      headers
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, data: JSON.parse(data || '{}') });
        } catch (_) {
          resolve({ statusCode: res.statusCode, data: {} });
        }
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function catalogBranch() { if (!IS_VERCEL || process.env.VERCEL_ENV === 'production') return 'main'; const branch = process.env.CATALOG_GITHUB_BRANCH || process.env.VERCEL_GIT_COMMIT_REF; if (!branch || branch === 'main') throw new Error('Preview catalog branch missing or unsafe'); return branch; }
async function syncFileToGithub(repoPath, base64Content, commitMsg, ghToken) {
  const repo = 'tasbeha44-ctrl/tasbeha';
  const apiPath = `/repos/${repo}/contents/${repoPath}`;
  const branch = catalogBranch(); const existing = await githubApiRequest('GET', `${apiPath}?ref=${encodeURIComponent(branch)}`, ghToken);
  const sha = existing.statusCode === 200 ? existing.data.sha : undefined;
  return githubApiRequest('PUT', apiPath, ghToken, {
    message: commitMsg,
    content: base64Content,
    sha, branch
  });
}

async function readCatalogFromGithubOrLocal(ghToken) {
  if (IS_VERCEL && ghToken) {
    try {
      const res = await githubApiRequest('GET', `/repos/tasbeha44-ctrl/tasbeha/contents/products.json?ref=${encodeURIComponent(catalogBranch())}`, ghToken);
      if (res.statusCode === 200 && res.data.content) {
        return JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
      }
    } catch (_) {}
  }
  return readCatalog();
}

async function persistCatalog(products, ghToken = '') {
  if (!IS_VERCEL) {
    writeCatalogAtomic(products);
    return { persistedLocally: true, syncedGithub: false };
  }
  // On Vercel serverless, persist directly to GitHub repo to trigger rebuild
  if (!ghToken) {
    throw new Error('GITHUB_TOKEN is required to save changes on Vercel');
  }
  const b64 = Buffer.from(JSON.stringify(products, null, 2), 'utf8').toString('base64');
  const putRes = await syncFileToGithub('products.json', b64, 'Update products.json via Tasbeha Admin', ghToken);
  if (putRes.statusCode !== 200 && putRes.statusCode !== 201) {
    throw new Error('GitHub API rejected catalog update (' + putRes.statusCode + ')');
  }
  return { persistedLocally: false, syncedGithub: true };
}

// ==========================================
// IMAGE VALIDATION (MAGIC BYTES)
// ==========================================
function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return '.jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return '.png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return '.webp';
  return null;
}

// ==========================================
// API ROUTER
// ==========================================
async function handleApiRequest(req, res, pathname) {
  handleCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Content-Length': '0' });
    res.end();
    return;
  }

  const clientIp = getClientIp(req);

  // 1. POST /api/admin/login
  if (pathname === '/api/admin/login') {
    if (req.method !== 'POST') return sendError(res, 405, 'Method Not Allowed');
    if (!ADMIN_PASSWORD_HASH || !SESSION_SECRET) {
      return sendError(res, 503, 'إعدادات تسجيل الدخول غير مكتملة');
    }

    const lockout = rateLimiter.isLocked(clientIp);
    if (lockout.locked) {
      return sendJson(res, 429, {
        error: 'تم تجميد تسجيل الدخول مؤقتاً',
        retryAfterSeconds: lockout.retryAfterSeconds
      }, { 'Retry-After': String(lockout.retryAfterSeconds) });
    }

    let body;
    try {
      body = await parseJsonBody(req);
    } catch (err) {
      return sendError(res, err.statusCode || 400, err.message || 'بيانات الدخول غير صالحة');
    }

    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.password !== 'string' || body.password.length === 0 || body.password.length > 1024) {
      return sendError(res, 400, 'كلمة المرور مطلوبة');
    }

    if (!verifyPassword(body.password, ADMIN_PASSWORD_HASH, ADMIN_SALT)) {
      const remaining = rateLimiter.recordFailure(clientIp);
      return sendJson(res, 401, {
        error: 'كلمة المرور غير صحيحة',
        remainingAttempts: remaining
      });
    }

    rateLimiter.clearFailures(clientIp);
    const token = sessionManager.createSession(clientIp);
    const expMs = Date.now() + SESSION_TTL_MS;
    const sigVal = signSessionToken(token, expMs);
    const secureFlag = IS_VERCEL ? '; Secure' : '';

    return sendJson(res, 200, {
      success: true,
      token,
      expiresIn: 1800
    }, {
      'Set-Cookie': [
        `tasbeha_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=1800${secureFlag}`,
        `tasbeha_sig=${sigVal}; Path=/; HttpOnly; SameSite=Strict; Max-Age=1800${secureFlag}`
      ]
    });
  }

  // 2. POST /api/admin/logout
  if (pathname === '/api/admin/logout') {
    if (req.method !== 'POST') return sendError(res, 405, 'Method Not Allowed');
    const { token } = getSessionAuth(req);
    if (token) sessionManager.destroySession(token);
    return sendJson(res, 200, { success: true }, {
      'Set-Cookie': [
        'tasbeha_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
        'tasbeha_sig=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT'
      ]
    });
  }

  // 3. GET /api/admin/check-session
  if (pathname === '/api/admin/check-session') {
    if (req.method !== 'GET') return sendError(res, 405, 'Method Not Allowed');
    const { token, sigCookie } = getSessionAuth(req);
    const sessionResult = sessionManager.validateSession(token, false, sigCookie);
    if (sessionResult && sessionResult.valid) {
      return sendJson(res, 200, { authenticated: true, remainingSeconds: sessionResult.remainingSeconds });
    }
    return sendJson(res, 401, { authenticated: false });
  }

  // 4. GET & POST /api/products
  if (pathname === '/api/products') {
    const { token, sigCookie } = getSessionAuth(req);
    const sessionResult = sessionManager.validateSession(token, true, sigCookie);
    const isAuthenticated = Boolean(sessionResult && sessionResult.valid);

    if (req.method === 'GET') {
      try {
        let products = await readCatalogFromGithubOrLocal(resolveGithubToken());
        if (!isAuthenticated) {
          products = products.filter(p => p.hidden !== true);
        }
        return sendJson(res, 200, products);
      } catch (e) {
        return sendError(res, 500, 'Failed to read catalog');
      }
    }

    if (req.method === 'POST') {
      if (!isAuthenticated) return sendError(res, 401, 'Unauthorized');
      let body;
      try {
        body = await parseJsonBody(req);
      } catch (err) {
        return sendError(res, err.statusCode || 400, err.message);
      }

      try {
        const products = await readCatalogFromGithubOrLocal(resolveGithubToken(body.githubToken));
        const maxId = products.reduce((max, p) => Math.max(max, Number(p.id) || 0), 0);
        const { product, error } = sanitizeProduct(body, maxId + 1);
        if (error) return sendError(res, 400, error);
        product.id = maxId + 1;
        products.push(product);
        await persistCatalog(products, resolveGithubToken(body.githubToken));
        return sendJson(res, 201, { success: true, product });
      } catch (e) {
        return sendError(res, 500, e.message || 'فشل في إضافة المنتج');
      }
    }

    return sendError(res, 405, 'Method Not Allowed');
  }

  // 5. PUT / PATCH / DELETE /api/products/:id
  const productIdMatch = pathname.match(/^\/api\/products\/(\d+)$/);
  if (productIdMatch) {
    const targetId = parseInt(productIdMatch[1], 10);
    const { token, sigCookie } = getSessionAuth(req);
    const sessionResult = sessionManager.validateSession(token, true, sigCookie);
    if (!sessionResult || !sessionResult.valid) {
      return sendError(res, 401, 'Unauthorized');
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      let body;
      try {
        body = await parseJsonBody(req);
      } catch (err) {
        return sendError(res, err.statusCode || 400, err.message);
      }

      try {
        const ghToken = resolveGithubToken(body.githubToken);
        const products = await readCatalogFromGithubOrLocal(ghToken);
        const idx = products.findIndex(p => Number(p.id) === targetId);
        if (idx === -1) return sendError(res, 404, 'المنتج غير موجود');

        const merged = req.method === 'PATCH'
          ? { ...products[idx], ...body, id: targetId }
          : { ...body, id: targetId };

        const { product, error } = sanitizeProduct(merged, targetId);
        if (error) return sendError(res, 400, error);

        products[idx] = product;
        await persistCatalog(products, ghToken);
        return sendJson(res, 200, { success: true, product });
      } catch (e) {
        return sendError(res, 500, e.message || 'فشل في تحديث المنتج');
      }
    }

    if (req.method === 'DELETE') {
      try {
        const ghToken = resolveGithubToken();
        const products = await readCatalogFromGithubOrLocal(ghToken);
        const idx = products.findIndex(p => Number(p.id) === targetId);
        if (idx === -1) return sendError(res, 404, 'المنتج غير موجود');

        products.splice(idx, 1);
        await persistCatalog(products, ghToken);
        return sendJson(res, 200, { success: true, deletedId: targetId });
      } catch (e) {
        return sendError(res, 500, e.message || 'فشل في حذف المنتج');
      }
    }

    return sendError(res, 405, 'Method Not Allowed');
  }

  // 6. POST /api/admin/products (Bulk save/update from Admin UI)
  if (pathname === '/api/admin/products') {
    if (req.method !== 'POST') return sendError(res, 405, 'Method Not Allowed');
    const { token, sigCookie } = getSessionAuth(req);
    const sessionResult = sessionManager.validateSession(token, true, sigCookie);
    if (!sessionResult || !sessionResult.valid) return sendError(res, 401, 'Unauthorized');

    let body;
    try {
      body = await parseJsonBody(req);
    } catch (err) {
      return sendError(res, err.statusCode || 400, err.message || 'بيانات غير صالحة');
    }

    if (!body || !Array.isArray(body.products)) {
      return sendError(res, 400, 'مصفوفة المنتجات مطلوبة');
    }

    const cleanProducts = [];
    for (let i = 0; i < body.products.length; i++) {
      const { product, error } = sanitizeProduct(body.products[i], i + 1);
      if (error) return sendError(res, 400, `المنتج رقم ${i + 1}: ${error}`);
      cleanProducts.push(product);
    }

    try {
      const result = await persistCatalog(cleanProducts, resolveGithubToken(body.githubToken));
      return sendJson(res, 200, {
        success: true,
        count: cleanProducts.length,
        synced: result.syncedGithub,
        message: result.syncedGithub
          ? 'تم حفظ ونشر المنتجات على GitHub و Vercel بنجاح!'
          : 'تم حفظ المنتجات بنجاح في قاعدة البيانات والمتجر'
      });
    } catch (e) {
      return sendError(res, 500, e.message || 'فشل في حفظ التعديلات');
    }
  }

  // 7. POST /api/upload-image (Base64 image upload with magic-byte verification)
  if (pathname === '/api/upload-image') {
    if (req.method !== 'POST') return sendError(res, 405, 'Method Not Allowed');
    const { token, sigCookie } = getSessionAuth(req);
    const sessionResult = sessionManager.validateSession(token, true, sigCookie);
    if (!sessionResult || !sessionResult.valid) return sendError(res, 401, 'Unauthorized');

    let body;
    try {
      body = await parseJsonBody(req);
    } catch (err) {
      return sendError(res, err.statusCode || 400, err.message);
    }

    if (!body || typeof body.data !== 'string' || !body.data) {
      return sendError(res, 400, 'بيانات الصورة مطلوبة');
    }

    const base64Clean = body.data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buf = Buffer.from(base64Clean, 'base64');
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
      return sendError(res, 400, 'حجم الصورة غير صالح (الحد الأقصى 5 ميجابايت)');
    }

    const detectedExt = detectImageType(buf);
    if (!detectedExt) {
      return sendError(res, 400, 'صيغة الملف غير مدعومة. يرجى رفع صورة JPG أو PNG أو WEBP صحيحة');
    }

    const rawBase = path.basename(String(body.filename || 'upload'), path.extname(String(body.filename || '')))
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 40) || 'product';
    const finalName = `${rawBase}-${Date.now()}${detectedExt}`;
    const relPath = `products/${finalName}`;

    try {
      if (!IS_VERCEL) {
        if (!fs.existsSync(PRODUCTS_DIR)) fs.mkdirSync(PRODUCTS_DIR, { recursive: true });
        fs.writeFileSync(path.join(PRODUCTS_DIR, finalName), buf);
      } else {
        const ghToken = resolveGithubToken(body.githubToken);
        if (!ghToken) {
          return sendError(res, 400, 'GITHUB_TOKEN مطلوب لرفع الصور على الاستضافة السحابية');
        }
        const putRes = await syncFileToGithub(relPath, buf.toString('base64'), `Upload image ${finalName}`, ghToken);
        if (putRes.statusCode !== 200 && putRes.statusCode !== 201) {
          return sendError(res, 500, 'فشل رفع الصورة إلى GitHub');
        }
      }
      return sendJson(res, 200, { success: true, imagePath: relPath });
    } catch (e) {
      return sendError(res, 500, 'فشل في حفظ الصورة');
    }
  }

  // 8. POST /api/sync and POST /api/admin/sync
  if (pathname === '/api/sync' || pathname === '/api/admin/sync') {
    if (req.method !== 'POST') return sendError(res, 405, 'Method Not Allowed');
    const { token, sigCookie } = getSessionAuth(req);
    const sessionResult = sessionManager.validateSession(token, true, sigCookie);
    if (!sessionResult || !sessionResult.valid) return sendError(res, 401, 'Unauthorized');

    let body = {};
    try { body = await parseJsonBody(req); } catch (_) {}
    const ghToken = resolveGithubToken(body.githubToken);

    if (!ghToken) {
      return sendJson(res, 200, {
        success: true,
        synced: false,
        message: 'لم يتم ضبط GitHub Token على السيرفر. يمكنك إدخال التوكن أو تصدير ملف التحديث يدوياً.'
      });
    }

    try {
      const products = readCatalog();
      const b64 = Buffer.from(JSON.stringify(products, null, 2), 'utf8').toString('base64');
      const putRes = await syncFileToGithub('products.json', b64, 'Update products catalog via Tasbeha Admin', ghToken);
      if (putRes.statusCode === 200 || putRes.statusCode === 201) {
        return sendJson(res, 200, {
          success: true,
          synced: true,
          message: 'تم رفع التحديث بنجاح إلى GitHub! سيتم تحديث موقع Vercel خلال ثوانٍ.'
        });
      }
      return sendJson(res, 200, {
        success: true,
        synced: false,
        message: 'تعذر المزامنة التلقائية مع GitHub. تأكد من صلاحية التوكن (repo scope).'
      });
    } catch (e) {
      return sendJson(res, 200, {
        success: true,
        synced: false,
        message: 'تعذر الاتصال بـ GitHub: ' + e.message
      });
    }
  }

  return sendError(res, 404, 'Endpoint not found');
}

module.exports = {
  ROOT,
  SECURITY_HEADERS,
  DEFAULT_SALT,
  DEFAULT_ADMIN_HASH,
  ADMIN_SALT,
  ADMIN_PASSWORD_HASH,
  hashPassword,
  verifyPassword,
  generateSessionToken,
  rateLimiter,
  sessionManager,
  escapeHtml,
  sanitizeInput,
  parseJsonBody,
  parseCookies,
  getClientIp,
  applySecurityHeaders,
  handleCors,
  sendJson,
  sendError,
  handleApiRequest,
  failedLoginAttempts,
  activeSessions
};

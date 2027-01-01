/**
 * Tasbeha Unified Backend Core
 * Shared across local Node.js server (serve.js) and Vercel Serverless Function (api/index.js).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PRODUCTS_JSON_PATH = path.join(ROOT, 'products.json');
const INDEX_HTML_PATH = path.join(ROOT, 'index.html');
const PRODUCTS_DIR = path.join(ROOT, 'products');

const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
const DEFAULT_SALT = 'tasbeha_salt_2026_@_sec_!';
const DEFAULT_ADMIN_HASH = '';
const ADMIN_SALT = process.env.ADMIN_PASSWORD_SALT || DEFAULT_SALT;
const configuredSessionSecret = process.env.ADMIN_SESSION_SECRET || '';
const SESSION_SECRET = configuredSessionSecret.length >= 32 ? configuredSessionSecret : '';

const MAX_JSON_BODY_SIZE = 3 * 1024 * 1024; // Supports base64 images up to 2 MB
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const SESSION_TTL_MS = 30 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 5;

function hashPassword(password, salt = ADMIN_SALT) {
  if (typeof password !== 'string') return '';
  return crypto.createHash('sha256').update(password + salt).digest('hex');
}

const derivedSalt = crypto.randomBytes(16).toString('hex');
function modernHash(password,salt){return 'scrypt:'+salt+':'+crypto.scryptSync(password,salt,64).toString('hex');}
const ADMIN_PASSWORD_HASH=process.env.ADMIN_PASSWORD_HASH||(process.env.ADMIN_PASSWORD?modernHash(process.env.ADMIN_PASSWORD,derivedSalt):'');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self';"
};

function verifyPassword(password, storedHash = ADMIN_PASSWORD_HASH, salt = ADMIN_SALT) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  let computedHex;
  if(storedHash.startsWith('scrypt:')){const parts=storedHash.split(':');if(parts.length!==3||!/^([0-9a-f]{32,64})$/i.test(parts[1]))return false;computedHex=modernHash(password,parts[1]);}else{computedHex=hashPassword(password,salt);}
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
    if (!SESSION_SECRET || !token || typeof token !== 'string' || revokedTokens.has(token)) return null;
    const session = activeSessions.get(token);
    if (session) {
      const now = Date.now();
      if (now - session.createdAt > SESSION_TTL_MS) {
        activeSessions.delete(token);
        return null;
      }
      const remainingSeconds = Math.max(0, Math.ceil((session.createdAt + SESSION_TTL_MS - now) / 1000));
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

function cleanText(value,max){return String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,max);}
function sanitizeProduct(raw, fallbackId) {
  if(!raw || typeof raw!=='object' || Array.isArray(raw))return {error:'Invalid product'};
  if(raw.stock!==undefined&&raw.stock!==null&&(!Number.isInteger(raw.stock)||raw.stock<0||raw.stock>100000))return {error:'Invalid stock'};
  const cat = VALID_CATEGORIES.includes(String(raw.category || '').trim())
    ? String(raw.category).trim()
    : 'dresses';
  const priceNum = Number(raw.price);
  if (!Number.isFinite(priceNum) || priceNum <= 0) {
    return { error: 'السعر يجب أن يكون رقماً موجباً' };
  }
  const name = cleanText(raw.name,180);
  if (!name) {
    return { error: 'اسم المنتج مطلوب' };
  }

  let safeImage = String(raw.image || '').trim();
  if(!/^(?:products\/[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp)|api\/catalog-image\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|png|webp))$/i.test(safeImage))return {error:'Invalid product image path'};

  return {
    product: {
      id: Number.isInteger(Number(raw.id)) && Number(raw.id) > 0 ? Number(raw.id) : fallbackId,
      name,
      category: cat,
      category_ar: CATEGORY_AR_MAP[cat],
      price: Math.round(priceNum),
      image: safeImage,
      badge: raw.badge ? cleanText(raw.badge,60) : undefined,
      isHandmade: raw.isHandmade !== undefined ? Boolean(raw.isHandmade) : true,
      description: cleanText(raw.description,2000),
      sizes: Array.isArray(raw.sizes) ? [...new Set(raw.sizes.map(s=>cleanText(s,45)).filter(Boolean))].slice(0,30) : [],
      stock: raw.stock==null?null:raw.stock,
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

function handleCors(req,res) {const origin=req.headers.origin;if(!origin)return true;try{const u=new URL(origin);return u.host===req.headers.host && (u.protocol==='https:' || (!IS_VERCEL && u.protocol==='http:'));}catch{return false;}}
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
// CATALOG PERSISTENCE
// ==========================================
function readCatalog() {
  const raw = fs.readFileSync(PRODUCTS_JSON_PATH, 'utf8');
  return JSON.parse(raw);
}

function writeCatalogAtomic(products) {
  const tmpPath = PRODUCTS_JSON_PATH + `.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(products, null, 2), 'utf8');
  fs.renameSync(tmpPath, PRODUCTS_JSON_PATH);

}

const catalogStore = require('./catalog-store').store;
function catalogRevision(products) { return require('./catalog-store').revision(products); }
async function readCurrentCatalog(strict = false) {
  if (!IS_VERCEL) return readCatalog();
  try {
    const row = await catalogStore.read();
    return row ? row.products : readCatalog();
  } catch (e) {
    // A deployment without a configured DB can show the checked-in public snapshot,
    // but it must never pretend that an admin save is durable.
    if (!strict && e.statusCode === 503) return readCatalog();
    throw e.statusCode ? e : Object.assign(new Error('تعذر الوصول لقاعدة بيانات الكتالوج'), { statusCode: 503 });
  }
}
async function persistCatalog(products, expectedRevision) {
  if (!expectedRevision) throw Object.assign(new Error('Catalog revision required'), { statusCode: 409 });
  if (!IS_VERCEL) {
    if (catalogRevision(readCatalog()) !== expectedRevision)
      throw Object.assign(new Error('Catalog changed; reload before saving'), { statusCode: 409 });
    writeCatalogAtomic(products);
    return { cloud: false };
  }
  await catalogStore.save(products, expectedRevision, readCatalog());
  return { cloud: true };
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
  if(!handleCors(req,res))return sendError(res,403,"Cross-origin request denied");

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
        let products = await readCurrentCatalog(isAuthenticated);
        if (!isAuthenticated) {
          products = products.filter(p => p.hidden !== true);
        }
        return sendJson(res, 200, products, isAuthenticated?{"X-Catalog-Revision":catalogRevision(products)}:{});
      } catch (e) {
        return sendError(res, e.statusCode || 503, e.statusCode ? e.message : 'تعذر قراءة الكتالوج');
      }
    }

    return sendError(res,405,'Use /api/admin/products with catalog revision');
  }
  if (/^\/api\/products\/\d+$/.test(pathname)) return sendError(res,405,'Use /api/admin/products');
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

    if(body.products.length>1000)return sendError(res,400,"Too many products");
    const cleanProducts = [], ids=new Set();
    for (let i = 0; i < body.products.length; i++) {
      const { product, error } = sanitizeProduct(body.products[i], i + 1);
      if (error) return sendError(res, 400, `المنتج رقم ${i + 1}: ${error}`);
      if(ids.has(product.id))return sendError(res,400,"Duplicate product ID");ids.add(product.id);cleanProducts.push(product);
    }

    try {
      const result = await persistCatalog(cleanProducts,body.revision);
      return sendJson(res, 200, {
        success: true,
        count: cleanProducts.length,
        revision:catalogRevision(cleanProducts),
        synced: result.cloud,
        message: result.cloud
          ? 'تم حفظ المنتجات في قاعدة البيانات.'
          : 'تم حفظ الكتالوج المحلي'
      });
    } catch (e) {
      return sendError(res, e.statusCode||500, e.message || 'فشل في حفظ التعديلات');
    }
  }

  // Private local supplier review gallery; never available on public hosting.
  if(pathname==='/api/admin/supplier-drafts'||pathname.startsWith('/api/admin/supplier-drafts/photo/')){
    if(IS_VERCEL)return sendError(res,404,'Supplier review is local only');
    const {token,sigCookie}=getSessionAuth(req);
    if(!sessionManager.validateSession(token,false,sigCookie))return sendError(res,401,'Unauthorized');
    try{
      const drafts=require('./supplier-drafts');
      if(pathname.startsWith('/api/admin/supplier-drafts/photo/')){
        if(req.method!=='GET')return sendError(res,405,'Method Not Allowed');
        const bytes=drafts.photo(pathname.split('/').pop());
        res.setHeader('Content-Type','image/jpeg');res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cross-Origin-Resource-Policy','same-origin');res.writeHead(200);return res.end(bytes);
      }
      if(req.method==='GET')return sendJson(res,200,drafts.list());
      if(req.method==='PATCH'){const body=await parseJsonBody(req,{maxBytes:10000});if(!body)return sendError(res,400,'Invalid review');return sendJson(res,200,drafts.update(body.id,body.review));}
      return sendError(res,405,'Method Not Allowed');
    }catch(e){return sendError(res,e.statusCode||500,e.statusCode?e.message:'Draft review unavailable');}
  }

  // Private order ledger, only manually confirmed WhatsApp orders. Never GitHub.
  if(pathname==='/api/admin/orders'){
    const {token,sigCookie}=getSessionAuth(req);
    if(!sessionManager.validateSession(token,false,sigCookie))return sendError(res,401,'Unauthorized');
    try{
      const orders=require('./orders');
      if(req.method==='GET')return sendJson(res,200,await orders.list());
      if(req.method==='POST'){const body=await parseJsonBody(req,{maxBytes:10000});return sendJson(res,201,await orders.add(body));}
      if(req.method==='PATCH'){const body=await parseJsonBody(req,{maxBytes:10000});if(!body)return sendError(res,400,'Invalid order');return sendJson(res,200,await orders.update(body.id,body.expected,body.next));}
      return sendError(res,405,'Method Not Allowed');
    }catch(e){return sendError(res,e.statusCode||503,e.statusCode?e.message:'Orders database unavailable');}
  }

  // Dynamic product pages and sitemap stay in sync with the live catalog.
  const productPage = pathname.match(/^\/api\/product-page\/(\d+)$/);
  if (productPage || pathname === '/api/sitemap') {
    if (!['GET', 'HEAD'].includes(req.method)) return sendError(res, 405, 'Method Not Allowed');
    try {
      const products = await readCurrentCatalog(false);
      const renderer = require('./product-page');
      let content, type;
      if (productPage) {
        const product = products.find(p => p.id === Number(productPage[1]) && !p.hidden);
        if (!product) return sendError(res, 404, 'Product not found');
        content = renderer.renderProductPage(product);
        type = 'text/html; charset=utf-8';
      } else {
        content = renderer.renderSitemap(products);
        type = 'application/xml; charset=utf-8';
      }
      applySecurityHeaders(res);
      res.setHeader('Content-Type', type);
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15');
      res.writeHead(200);
      return res.end(req.method === 'HEAD' ? undefined : content);
    } catch (_) { return sendError(res, 503, 'Catalog unavailable'); }
  }

  // Uploaded images are private until referenced by a visible catalog product.
  const imageMatch = pathname.match(/^\/api\/catalog-image\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|png|webp))$/i);
  if (imageMatch) {
    if (req.method !== 'GET') return sendError(res, 405, 'Method Not Allowed');
    if (!IS_VERCEL) return sendError(res, 404, 'Image not found');
    const filename = imageMatch[1];
    const { token, sigCookie } = getSessionAuth(req);
    const authenticated = Boolean(sessionManager.validateSession(token, false, sigCookie));
    try {
      const catalog = await readCurrentCatalog(true);
      const visible = catalog.some(p => !p.hidden && p.image === 'api/catalog-image/' + filename);
      if (!authenticated && !visible) return sendError(res, 404, 'Image not found');
      const image = await catalogStore.getImage(filename);
      if (!image) return sendError(res, 404, 'Image not found');
      res.setHeader('Content-Type', image.mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', visible ? 'public, max-age=60' : 'private, no-store');
      res.writeHead(200);
      return res.end(image.content);
    } catch (_) { return sendError(res, 503, 'تعذر قراءة الصورة'); }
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
      return sendError(res, 400, 'حجم الصورة غير صالح (الحد الأقصى 2 ميجابايت)');
    }

    const detectedExt = detectImageType(buf);
    if (!detectedExt) {
      return sendError(res, 400, 'صيغة الملف غير مدعومة. يرجى رفع صورة JPG أو PNG أو WEBP صحيحة');
    }

    const extension = detectedExt;
    const mime = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[extension];
    try {
      let relPath;
      if (IS_VERCEL) {
        relPath = await catalogStore.putImage(buf, extension, mime);
      } else {
        const finalName = 'upload-' + crypto.randomUUID() + extension;
        if (!fs.existsSync(PRODUCTS_DIR)) fs.mkdirSync(PRODUCTS_DIR, { recursive: true });
        fs.writeFileSync(path.join(PRODUCTS_DIR, finalName), buf);
        relPath = 'products/' + finalName;
      }
      return sendJson(res, 200, { success: true, imagePath: relPath });
    } catch (e) {
      return sendError(res, e.statusCode || 503, e.statusCode ? e.message : 'فشل في حفظ الصورة');
    }
  }

  if(pathname==='/api/sync'||pathname==='/api/admin/sync')return sendError(res,410,'Use versioned catalog save; no manual token sync');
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

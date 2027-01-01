function siteOrigin() {
  const configured = process.env.SITE_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL || 'https://tasbeha.vercel.app';
  const url = new URL(configured.includes('://') ? configured : 'https://' + configured);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('SITE_URL must be an HTTPS origin without credentials, path or query');
  return url.origin;
}
module.exports = { siteOrigin };

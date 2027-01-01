const { handleApiRequest } = require('../lib/backend');
module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const product = /^\/p\/(\d+)\/?$/.exec(url.pathname);
  const id = product?.[1] || url.searchParams.get('productPageId');
  if (id && /^\d+$/.test(id)) return handleApiRequest(req, res, '/api/product-page/' + id);
  if (url.pathname === '/sitemap.xml' || url.searchParams.get('sitemap') === '1')
    return handleApiRequest(req, res, '/api/sitemap');
  return handleApiRequest(req, res, url.pathname);
};

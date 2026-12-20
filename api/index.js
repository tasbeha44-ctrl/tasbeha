/**
 * Vercel Serverless API Catch-All Handler
 * Routes all /api/* requests through the unified Tasbeha backend.
 */
const { handleApiRequest } = require('../lib/backend');

module.exports = async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  return handleApiRequest(req, res, parsedUrl.pathname);
};

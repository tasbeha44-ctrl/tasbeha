const fs = require('node:fs'), path = require('node:path');
const { siteOrigin } = require('./lib/site-url');
function generate(out) {
  fs.writeFileSync(path.join(out, 'robots.txt'), 'User-agent: *\nDisallow: /admin\nDisallow: /tasbeha-admin\nDisallow: /api/admin/\nSitemap: ' + siteOrigin() + '/sitemap.xml\n');
}
module.exports = { generate };

const { siteOrigin } = require('./site-url');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function renderProductPage(p) {
  const base = siteOrigin(), url = base + '/p/' + p.id, image = base + '/' + p.image;
  const schema = { '@context':'https://schema.org', '@type':'Product', name:p.name, description:p.description,
    image:[image], sku:String(p.id), url, offers:{ '@type':'Offer', url, priceCurrency:'EGP', price:p.price,
      ...(p.stock == null ? {} : { availability:p.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' }) } };
  const ld = JSON.stringify(schema).replace(/</g, '\\u003c');
  return '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(p.name) + ' | تسبيحة</title><meta name="description" content="' + esc(p.description) + '">' +
    '<link rel="canonical" href="' + esc(url) + '"><meta property="og:type" content="product"><meta property="og:title" content="' + esc(p.name) + ' | تسبيحة">' +
    '<meta property="og:description" content="' + esc(p.description) + '"><meta property="og:url" content="' + esc(url) + '"><meta property="og:image" content="' + esc(image) + '">' +
    '<meta name="twitter:card" content="summary_large_image"><link rel="icon" href="/logo.jpg"><script type="application/ld+json">' + ld + '</script>' +
    '<style>body{margin:0;background:#faf7f2;color:#22201e;font:16px/1.75 system-ui,sans-serif}header,footer{max-width:1100px;margin:auto;padding:16px}header{display:flex;justify-content:space-between;align-items:center}header img{width:64px;height:64px;object-fit:contain}a{color:#97482d}main{max-width:1100px;margin:20px auto;padding:16px;display:grid;grid-template-columns:1fr 1fr;gap:32px;align-items:center}.product{width:100%;max-height:620px;object-fit:contain;border-radius:22px;background:white}h1{font-size:clamp(26px,4vw,46px);line-height:1.4}b{font-size:26px;color:#97482d}.cta{display:inline-block;background:#97482d;color:white;padding:14px 22px;border-radius:30px;text-decoration:none;font-weight:bold}.sizes span{display:inline-block;margin:4px;padding:5px 12px;border:1px solid #e8b598;border-radius:10px;background:white}@media(max-width:720px){main{grid-template-columns:1fr;gap:12px;margin:0 auto}.product{max-height:420px}.cta{display:block;text-align:center}}</style></head>' +
    '<body><header><a href="/#products">كل التشكيلات</a><a href="/"><img src="/logo.jpg" alt="تسبيحة"></a></header><main>' +
    '<img class="product" src="/' + esc(p.image) + '" alt="' + esc(p.name) + '" fetchpriority="high"><section><small>' + esc(p.category_ar) + ' • قطعة رقم ' + esc(p.id) + '</small>' +
    '<h1>' + esc(p.name) + '</h1><b>' + esc(p.price) + ' ج.م</b><p>' + esc(p.description) + '</p><div class="sizes">' +
    (p.sizes || []).map(s => '<span>' + esc(s) + '</span>').join('') + '</div><p>' +
    (p.stock === 0 ? 'غير متاحة حالياً' : 'التوفر والسعر النهائي عند التأكيد') + '</p><a class="cta" href="/?product=' + p.id + '#products">عرض المقاسات والطلب</a></section></main><footer>تسبيحة • الطلب والتأكيد عبر واتساب</footer></body></html>';
}
function renderSitemap(products) {
  const base = siteOrigin();
  const urls = products.filter(p => !p.hidden && Number.isInteger(p.id) && p.id > 0).map(p => '<url><loc>' + esc(base + '/p/' + p.id) + '</loc></url>').join('');
  return '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + esc(base + '/') + '</loc></url>' + urls + '</urlset>';
}
module.exports = { renderProductPage, renderSitemap };

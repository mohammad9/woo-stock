// Runs on GitHub Actions: reads products + variant stock from WooCommerce and writes site/stock.json.
// Needs WC_SITE (store address) and secret WOOCOMMERCE = "ck_...:cs_..." (a READ-only WooCommerce REST API key).
import { writeFileSync, mkdirSync } from 'node:fs';

const SITE = (process.env.WC_SITE || '').replace(/\/+$/, '');
const [KEY, SECRET] = (process.env.WOOCOMMERCE || '').trim().split(/\s*[:\s]\s*/);
const AUTH = 'Basic ' + Buffer.from(`${KEY}:${SECRET}`).toString('base64');
const OUT = process.argv[2] || 'site/stock.json';
if (!SITE || !/^ck_/.test(KEY || '') || !/^cs_/.test(SECRET || '')) {
  console.error('Secret WOOCOMMERCE must be the consumer key and secret as  ck_xxx:cs_xxx  (got ' + (KEY ? KEY.slice(0, 3) + '…' : 'nothing') + (SECRET ? ' + ' + SECRET.slice(0, 3) + '…' : ', no second part') + ')');
  process.exit(1);
}

const unent = s => String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#8211;/g, '–');

async function api(path, tries = 3) {
  const res = await fetch(`${SITE}/wp-json/${path}`, { headers: { Authorization: AUTH } });
  if (!res.ok) {
    if (tries > 1 && res.status >= 500) { await new Promise(r => setTimeout(r, 3000)); return api(path, tries - 1); }
    throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  return { data: await res.json(), pages: +res.headers.get('X-WP-TotalPages') || 1 };
}
async function getAll(path) {
  const sep = path.includes('?') ? '&' : '?';
  const first = await api(`${path}${sep}per_page=100&page=1`);
  const rest = await Promise.all(Array.from({ length: first.pages - 1 }, (_, i) => api(`${path}${sep}per_page=100&page=${i + 2}`)));
  return first.data.concat(...rest.map(r => r.data));
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } }));
}

const cats = await getAll('wc/v3/products/categories?hide_empty=false');
const raw = await getAll('wc/v3/products?status=any&orderby=title&order=asc');
const products = raw.map(p => ({
  id: p.id, type: p.type, name: unent(p.name), sku: p.sku || '', link: p.permalink,
  img: p.images?.[0]?.src || '',
  cats: (p.categories || []).map(c => c.id),
  status: p.status,
  vars: [],
  own: { qty: p.stock_quantity, manage: p.manage_stock, st: p.stock_status },
}));
await pool(products.filter(p => p.type === 'variable'), 10, async p => {
  const vs = await getAll(`wc/v3/products/${p.id}/variations`);
  p.vars = vs.map(v => ({
    label: (v.attributes || []).map(a => a.option).join(' / ') || v.sku || ('#' + v.id),
    qty: v.manage_stock ? (v.stock_quantity || 0) : (v.stock_status === 'instock' ? null : 0),
    sku: v.sku || '',
  }));
});

mkdirSync(OUT.replace(/[^/]+$/, '') || '.', { recursive: true });
writeFileSync(OUT, JSON.stringify({
  updated: new Date().toISOString(),
  site: SITE,
  categories: cats.map(c => ({ id: c.id, name: unent(c.name), parent: c.parent })),
  products,
}));
console.log(`Wrote ${products.length} products to ${OUT}`);

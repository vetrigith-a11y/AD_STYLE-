import { useEffect, useMemo, useRef, useState } from 'react';
import { ITEMS, STORE } from '../data/store.js';
import { ASKP, NOPHOTO } from '../data/catalog.js';
import { inr } from '../scripts/core/utils.js';
import { openProduct } from '../scripts/shop/productViewer.js';
import { viewsOf, hasPrice, SECL } from '../scripts/shop/products.js';

const CATEGORY_ALIASES = {
  shirts: ['shirt', 'shirts', 'check', 'checks', 'stripe', 'stripes', 'linen', 'cotton', 'printed', 'plain', 'formal', 'casual'],
  tshirts: ['tshirt', 'tshirts', 't-shirt', 'tee', 'tees', 'polo', 'knit', 'oversized', 'roundneck', 'collar', 'striker'],
  pants: ['pant', 'pants', 'trouser', 'trousers', 'cargo', 'chino', 'chinos', 'straight', 'cotton', 'denim', 'bottom', 'bottoms'],
  jeans: ['jean', 'jeans', 'denim', 'wash', 'charcoal', 'blue', 'pant', 'pants', 'bottom', 'bottoms'],
  shoes: ['shoe', 'shoes', 'footwear', 'sandal', 'sandals', 'slipper', 'slippers', 'chappal', 'leather', 'loafer', 'oxford', 'derby', 'sneaker', 'boot'],
};

const QUICK_CHIPS = [
  { label: 'Shirts', q: 'shirt' },
  { label: 'T-Shirts', q: 't-shirt' },
  { label: 'Cargo Pant', q: 'cargo pant' },
  { label: 'Denim', q: 'denim' },
  { label: 'Shoes', q: 'shoes' },
];

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function isSubsequence(needle, haystack) {
  if (needle.length < 3 || haystack.length < needle.length) return false;
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (haystack[j] === needle[i]) i += 1;
  }
  return i === needle.length;
}

function editDistanceAtMostOne(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      diffs += 1;
      if (diffs > 1) return false;
      if (a.length > b.length) i += 1;
      else if (b.length > a.length) j += 1;
      else { i += 1; j += 1; }
    }
  }
  return diffs + (a.length - i) + (b.length - j) <= 1;
}

function scoreProduct(item, rawQuery, queryTokens) {
  const name = String(item.name || '').toLowerCase();
  const catLabel = String(SECL[item.cat] || item.cat || '').toLowerCase();
  const aliases = CATEGORY_ALIASES[item.cat] || [];
  const colours = (item.cols || []).map((c) => c.n || '').join(' ').toLowerCase();
  const searchable = [
    name,
    catLabel,
    item.cat,
    item.kind,
    item.sub,
    item.fabric,
    item.fit,
    item.desc,
    item.badge,
    colours,
    aliases.join(' '),
  ].join(' ').toLowerCase();
  const wordSet = tokenize(searchable);

  if (!queryTokens.length) return 1;

  let total = 0;
  if (name.includes(rawQuery)) total += 100;
  else if (searchable.includes(rawQuery)) total += 45;

  let matchedTokens = 0;
  for (const tok of queryTokens) {
    if (name.includes(tok)) {
      total += 32;
      matchedTokens += 1;
    } else if (catLabel.includes(tok) || aliases.some((a) => a.startsWith(tok) || tok.startsWith(a))) {
      total += 22;
      matchedTokens += 1;
    } else if (colours.includes(tok) || String(item.fabric || '').toLowerCase().includes(tok) || String(item.kind || '').toLowerCase().includes(tok)) {
      total += 18;
      matchedTokens += 1;
    } else if (searchable.includes(tok)) {
      total += 12;
      matchedTokens += 1;
    } else if (tok.length >= 4 && wordSet.some((w) => editDistanceAtMostOne(tok, w) || isSubsequence(tok, w))) {
      total += 8;
      matchedTokens += 1;
    }
  }

  if (matchedTokens === 0) return 0;
  // Boost when all query words match (e.g. "cargo pant").
  if (matchedTokens === queryTokens.length) total += 30;
  // Penalize partial multi-word misses slightly while keeping helpful related items visible!
  return total;
}

function getAllLiveProducts() {
  const fromItems = Object.values(ITEMS || {});
  if (fromItems.length) return fromItems;
  return ['shirts', 'tshirts', 'pants', 'jeans', 'shoes'].flatMap((k) => STORE[k] || []);
}

export default function SearchModal() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [catalogTick, setCatalogTick] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => {
    const openSearch = () => {
      setCatalogTick((n) => n + 1);
      setOpen(true);
    };
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
        return;
      }
      if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    const onCatalogReady = () => setCatalogTick((n) => n + 1);
    const buttons = document.querySelectorAll('#search-open, [data-search-open]');
    buttons.forEach((b) => b.addEventListener('click', openSearch));
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('catalog:ready', onCatalogReady);
    return () => {
      buttons.forEach((b) => b.removeEventListener('click', openSearch));
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('catalog:ready', onCatalogReady);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    document.body.classList.add('search-open');
    const timer = setTimeout(() => inputRef.current?.focus(), 40);
    return () => {
      clearTimeout(timer);
      document.body.classList.remove('search-open');
    };
  }, [open]);

  const { results, matchedCategories } = useMemo(() => {
    void catalogTick;
    const all = getAllLiveProducts();
    const raw = query.trim().toLowerCase();
    const tokens = tokenize(raw);
    if (!raw) {
      return { results: all.slice(0, 10), matchedCategories: [] };
    }
    const scored = all
      .map((item) => ({ item, score: scoreProduct(item, raw, tokens) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));

    const cats = [...new Set(scored.map((s) => s.item.cat))].slice(0, 3);
    return { results: scored.map((s) => s.item), matchedCategories: cats };
  }, [query, catalogTick]);

  function closeModal() {
    setOpen(false);
  }

  function jumpToCategory(cat) {
    setOpen(false);
    const target = cat === 'shoes' ? '/shoes' : `#sec-${cat}`;
    const navBtn = document.querySelector(`[data-go="${cat === 'shoes' ? 'sec-shoes' : `sec-${cat}`}"]`);
    if (navBtn) {
      navBtn.click();
      return;
    }
    window.location.href = target;
  }

  function openResult(item) {
    setOpen(false);
    if (item.cat === 'shoes') {
      const targetUrl = `/shoes?item=${encodeURIComponent(item.id)}`;
      window.location.href = targetUrl;
      return;
    }
    if (document.body.classList.contains('page-shoes')) {
      document.body.classList.remove('page-shoes');
      window.history.pushState({ page: 'home' }, '', '/');
      window.dispatchEvent(new Event('resize'));
    }
    requestAnimationFrame(() => openProduct(item, 0, false));
  }

  if (!open) return null;

  return (
    <div className="srch-overlay" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && closeModal()}>
      <section className="srch-panel" role="dialog" aria-modal="true" aria-label="Search products">
        <div className="srch-bar">
          <svg className="srch-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2.1" />
            <path d="m20 20-3.6-3.6" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search shirts, cargo pant, denim, shoes…"
            aria-label="Search products"
            autoComplete="off"
          />
          {query && (
            <button type="button" className="srch-clear" onClick={() => { setQuery(''); inputRef.current?.focus(); }} aria-label="Clear search">
              Clear
            </button>
          )}
          <button type="button" className="srch-x" onClick={closeModal} aria-label="Close search">&times;</button>
        </div>

        <div className="srch-chips" role="group" aria-label="Quick search">
          {QUICK_CHIPS.map((chip) => (
            <button key={chip.q} type="button" onClick={() => setQuery(chip.q)} aria-pressed={query.trim().toLowerCase() === chip.q}>
              {chip.label}
            </button>
          ))}
        </div>

        {matchedCategories.length > 0 && (
          <div className="srch-cats">
            {matchedCategories.map((cat) => (
              <button key={cat} type="button" className="srch-catbtn" onClick={() => jumpToCategory(cat)}>
                View {SECL[cat] || cat} section &rarr;
              </button>
            ))}
          </div>
        )}

        <div className="srch-body">
          {results.length === 0 ? (
            <div className="srch-empty">
              <p>No exact match for &ldquo;{query}&rdquo;.</p>
              <small>Try broader words like <strong>pant</strong>, <strong>shirt</strong>, <strong>t-shirt</strong>, <strong>denim</strong>, or <strong>shoes</strong>.</small>
            </div>
          ) : (
            <ul className="srch-list">
              {results.map((item) => {
                const img = viewsOf(item, 0)[0]?.f || NOPHOTO;
                const colourNames = (item.cols || []).map((c) => c.n).filter(Boolean).slice(0, 3).join(', ');
                return (
                  <li key={item.id}>
                    <button type="button" className="srch-item" onClick={() => openResult(item)}>
                      <span className="srch-thumb">
                        <img
                          src={img}
                          alt=""
                          loading="lazy"
                          onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = NOPHOTO; }}
                        />
                      </span>
                      <span className="srch-meta">
                        <span className="srch-cat">{SECL[item.cat] || item.cat}{item.sub ? ` · ${item.sub}` : ''}</span>
                        <strong>{item.name}</strong>
                        <small>{colourNames ? `${colourNames} · ` : ''}{hasPrice(item) ? inr(item.price) : ASKP}</small>
                      </span>
                      <span className="srch-go">View &rarr;</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

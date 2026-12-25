import { reduce } from '../core/utils.js';

/* ---------- 3D AD STYLES paper shopping bag collect animation ----------
   Triggered when a shopper adds a product to their bag. Zero changes to any
   existing card, viewer, or page layout; overlays temporarily with pointer-events:none. */

let activeRoot = null;
let cleanupTimer = 0;

function flashButton(btn) {
  if (!btn || btn.dataset.bcBusy === '1') return;
  const orig = btn.textContent;
  btn.dataset.bcBusy = '1';
  btn.classList.add('bc-btn-added');
  btn.textContent = 'Added \u2713';
  setTimeout(() => {
    btn.classList.remove('bc-btn-added');
    btn.textContent = orig;
    delete btn.dataset.bcBusy;
  }, 1350);
}

function pulseNavBag() {
  const bagBtn = document.getElementById('bag-open');
  if (!bagBtn) return;
  bagBtn.classList.remove('bc-bag-pop');
  void bagBtn.offsetWidth;
  bagBtn.classList.add('bc-bag-pop');
  setTimeout(() => bagBtn.classList.remove('bc-bag-pop'), 520);
}

export function playBagCollect(imageSrc, triggerEl) {
  pulseNavBag();
  if (triggerEl && triggerEl.tagName === 'BUTTON' && !triggerEl.classList.contains('done')) {
    flashButton(triggerEl);
  }
  if (reduce) return;

  if (cleanupTimer) {
    clearTimeout(cleanupTimer);
    cleanupTimer = 0;
  }
  if (activeRoot && activeRoot.parentNode) {
    activeRoot.parentNode.removeChild(activeRoot);
    activeRoot = null;
  }

  const root = document.createElement('div');
  root.className = 'bc-stage';
  root.setAttribute('aria-hidden', 'true');

  const safeSrc = typeof imageSrc === 'string' ? imageSrc : '';
  const bag = document.createElement('div');
  bag.className = 'bc-bag';

  const shadow = document.createElement('i');
  shadow.className = 'bc-shadow';

  const body = document.createElement('div');
  body.className = 'bc-body';

  const backHandle = document.createElement('span');
  backHandle.className = 'bc-handle bc-handle-back';

  const backWall = document.createElement('span');
  backWall.className = 'bc-back';

  const mouth = document.createElement('span');
  mouth.className = 'bc-mouth';

  const gusset = document.createElement('span');
  gusset.className = 'bc-gusset';

  const itemWrap = document.createElement('div');
  itemWrap.className = 'bc-item';
  if (safeSrc) {
    const img = document.createElement('img');
    img.src = safeSrc;
    img.alt = '';
    img.decoding = 'async';
    itemWrap.appendChild(img);
  }

  const front = document.createElement('div');
  front.className = 'bc-front';
  const lip = document.createElement('i');
  lip.className = 'bc-lip';
  const logo = document.createElement('div');
  logo.className = 'bc-logo';
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 692 180');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(svgNS, 'use');
  use.setAttribute('href', '#lg-full');
  svg.appendChild(use);
  logo.appendChild(svg);
  front.appendChild(lip);
  front.appendChild(logo);

  const frontHandle = document.createElement('span');
  frontHandle.className = 'bc-handle bc-handle-front';

  body.appendChild(backHandle);
  body.appendChild(backWall);
  body.appendChild(mouth);
  body.appendChild(gusset);
  body.appendChild(itemWrap);
  body.appendChild(front);
  body.appendChild(frontHandle);
  bag.appendChild(shadow);
  bag.appendChild(body);
  root.appendChild(bag);
  document.body.appendChild(root);
  activeRoot = root;

  // Kick animation on next paint so CSS transitions/keyframes always play smoothly.
  requestAnimationFrame(() => {
    root.classList.add('bc-run');
  });

  cleanupTimer = setTimeout(() => {
    cleanupTimer = 0;
    if (root.parentNode) root.parentNode.removeChild(root);
    if (activeRoot === root) activeRoot = null;
  }, 2150);
}

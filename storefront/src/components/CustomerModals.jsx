import { useEffect, useRef, useState } from 'react';
import { customerRequest, getCustomer, saveCustomer } from '../data/customerAuth.js';
import { ITEMS } from '../data/store.js';
import { catalogAvailable, catalogReady } from '../data/catalog.js';

const GOOGLE_AUTH_ERRORS = {
  not_configured: 'Google Sign-In is not configured on the server yet. Use email sign-in or add GOOGLE_CLIENT_SECRET in Railway.',
  state_mismatch: 'Your Google sign-in session expired. Please try again.',
  missing_code: 'Google did not return a sign-in code. Please try again.',
  no_id_token: 'Google could not complete sign-in. Please try again.',
  exchange_failed: 'Google could not verify this sign-in. Please check the redirect URI and try again.',
  unverified_account: 'Use a Google account with a verified email address.',
};

function cartRows() {
  try {
    return JSON.parse(localStorage.getItem('adsBag2') || '[]')
      .filter((row) => ITEMS[row.id] && ITEMS[row.id].cols[row.ci])
      .map((row) => ({
        productId: row.id,
        color: ITEMS[row.id].cols[row.ci].n,
        size: row.size,
        quantity: row.q,
        name: ITEMS[row.id].name,
        price: ITEMS[row.id].price || 0,
      }));
  } catch {
    return [];
  }
}

function cartForStore(items) {
  return items.flatMap((item) => {
    const product = ITEMS[item.productId];
    if (!product) return [];
    const colorIndex = product.cols.findIndex((color) => color.n.toLowerCase() === item.color.toLowerCase());
    if (colorIndex < 0) return [];
    return [{ id: item.productId, ci: colorIndex, size: item.size, q: item.quantity }];
  });
}

function storeCart(items) {
  localStorage.setItem('adsBag2', JSON.stringify(cartForStore(items)));
  window.dispatchEvent(new CustomEvent('cart:changed'));
}

function apiCart(rows) {
  return rows.map(({ productId, color, size, quantity }) => ({ productId, color, size, quantity }));
}

let checkoutConfigCache = null;
let checkoutConfigCacheAt = 0;
const CHECKOUT_CONFIG_TTL_MS = 60_000;

function preloadRazorpayScript() {
  if (typeof window === 'undefined' || window.Razorpay) return null;
  const existing = document.querySelector('script[data-razorpay]');
  if (existing) return existing;
  const script = document.createElement('script');
  script.src = 'https://checkout.razorpay.com/v1/checkout.js';
  script.async = true;
  script.dataset.razorpay = 'true';
  document.head.appendChild(script);
  return script;
}

export default function CustomerModals() {
  const [authOpen, setAuthOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [mode, setMode] = useState('login');
  const [customer, setCustomer] = useState(getCustomer());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [payment, setPayment] = useState(null);
  const [checkoutConfig, setCheckoutConfig] = useState(null);
  const [orders, setOrders] = useState([]);
  const [showPassword, setShowPassword] = useState(false);
  const returnToCheckout = useRef(false);
  const cartSyncQueue = useRef(Promise.resolve());
  const [form, setForm] = useState({
    name: '', email: '', password: '', confirmPassword: '',
    phone: '', address: '', line2: '', city: '', state: '', pincode: '', notes: '',
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const googleAuth = params.get('googleAuth');
    const googleReason = params.get('reason') || '';
    if (googleAuth) {
      params.delete('googleAuth');
      params.delete('reason');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', nextUrl);
      if (googleAuth === 'cancelled') {
        setMessage('Google sign-in was cancelled. You can try again or use email sign-in.');
        setAuthOpen(true);
      } else if (googleAuth === 'error') {
        setMessage(GOOGLE_AUTH_ERRORS[googleReason] || 'Google sign-in failed. Please try again or use email sign-in.');
        setAuthOpen(true);
      } else if (googleAuth === 'ok') {
        setMessage('Signed in with Google.');
      }
    }
    const onAuth = () => setAuthOpen(true);
    const onCheckout = () => setCheckoutOpen(true);
    const onChanged = (event) => setCustomer(event.detail);
    document.querySelectorAll('[data-account-open], #account-open').forEach((button) => button.addEventListener('click', onAuth));
    window.addEventListener('checkout:open', onCheckout);
    window.addEventListener('customer:changed', onChanged);
    return () => {
      document.querySelectorAll('[data-account-open], #account-open').forEach((button) => button.removeEventListener('click', onAuth));
      window.removeEventListener('checkout:open', onCheckout);
      window.removeEventListener('customer:changed', onChanged);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const waitForCatalogReady = () => new Promise((resolve) => {
      if (catalogReady) {
        resolve();
        return;
      }
      const onReady = () => resolve();
      window.addEventListener('catalog:ready', onReady, { once: true });
    });

    // Fetch session immediately in parallel with the catalogue load (only cart merge waits for catalogue).
    customerRequest('/api/public/customer/auth/session')
      .then(async (session) => {
        if (!active || !session.signedIn) return;
        setCustomer(session.customer);
        saveCustomer(session.customer);
        setForm((current) => ({ ...current, name: current.name || session.customer.name, phone: current.phone || session.customer.phone || '' }));
        await waitForCatalogReady();
        if (!active || !catalogAvailable) return;
        const localRows = cartRows();
        const saved = localRows.length
          ? await customerRequest('/api/public/customer/cart/merge', { method: 'POST', body: JSON.stringify({ items: apiCart(localRows) }) })
          : await customerRequest('/api/public/customer/cart');
        if (active) storeCart(saved.items || []);
      })
      .catch((error) => console.warn('[customer] Could not restore customer session:', error.message));

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const button = document.querySelector('#account-open');
    if (button) button.textContent = customer ? (customer.name?.split(' ')[0] || 'Account') : 'Sign in';
  }, [customer]);

  useEffect(() => {
    if (!customer) return undefined;
    let syncTimer = 0;
    let pendingItems = null;
    const flushCart = () => {
      syncTimer = 0;
      if (!pendingItems) return;
      const items = pendingItems;
      pendingItems = null;
      cartSyncQueue.current = cartSyncQueue.current
        .then(() => customerRequest('/api/public/customer/cart', { method: 'PUT', body: JSON.stringify({ items }) }))
        .catch((error) => console.warn('[customer] Could not sync customer cart:', error.message));
    };
    const onCartUpdated = (event) => {
      pendingItems = apiCart((event.detail || []).filter((row) => ITEMS[row.id] && ITEMS[row.id].cols[row.ci]).map((row) => ({
        productId: row.id,
        color: ITEMS[row.id].cols[row.ci].n,
        size: row.size,
        quantity: row.q,
      })));
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(flushCart, 350);
    };
    window.addEventListener('cart:updated', onCartUpdated);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      flushCart();
      window.removeEventListener('cart:updated', onCartUpdated);
    };
  }, [customer]);

  useEffect(() => {
    if (!customer || !authOpen) return;
    customerRequest('/api/public/customer/orders')
      .then((result) => setOrders(result.orders || []))
      .catch((error) => setMessage(error.message));
  }, [customer, authOpen]);

  useEffect(() => {
    if (!checkoutOpen) return;
    // Start downloading Razorpay Checkout script in the background when the modal opens
    // so clicking Pay Now never hits an extra script-load waterfall.
    preloadRazorpayScript();
    let active = true;
    if (checkoutConfigCache && Date.now() - checkoutConfigCacheAt < CHECKOUT_CONFIG_TTL_MS) {
      setCheckoutConfig(checkoutConfigCache);
      return () => { active = false; };
    }
    customerRequest('/api/public/customer/checkout/config', { timeoutMs: 8000 })
      .then((cfg) => {
        checkoutConfigCache = cfg;
        checkoutConfigCacheAt = Date.now();
        if (active) setCheckoutConfig(cfg);
      })
      .catch(() => { if (active) setCheckoutConfig(checkoutConfigCache); });
    return () => { active = false; };
  }, [checkoutOpen]);

  function updateField(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
  }

  async function acceptSession(result) {
    setCustomer(result.customer);
    setForm((current) => ({ ...current, name: current.name || result.customer.name, phone: current.phone || result.customer.phone || '' }));
    saveCustomer(result.customer);
    const localRows = cartRows();
    if (catalogAvailable) {
      const saved = localRows.length
        ? await customerRequest('/api/public/customer/cart/merge', { method: 'POST', body: JSON.stringify({ items: apiCart(localRows) }) })
        : await customerRequest('/api/public/customer/cart');
      storeCart(saved.items || []);
    }
    setAuthOpen(false);
    setCheckoutOpen(returnToCheckout.current);
    returnToCheckout.current = false;
  }

  async function emailSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      if (mode === 'register' && form.password !== form.confirmPassword) {
        throw new Error('The passwords do not match.');
      }
      const path = mode === 'register'
        ? '/api/public/customer/auth/register'
        : '/api/public/customer/auth/login';
      const body = mode === 'register'
        ? { name: form.name, email: form.email, password: form.password }
        : { email: form.email, password: form.password };
      const result = await customerRequest(path, { method: 'POST', body: JSON.stringify(body) });
      if (mode === 'register') {
        setMode('login');
        setMessage(result.message);
      } else {
        await acceptSession(result);
      }
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  function startGoogle() {
    setBusy(true);
    setMessage('');
    const returnTo = `${window.location.pathname}${window.location.search}` || '/';
    window.location.assign(`/api/public/customer/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`);
  }

  async function logout() {
    setBusy(true);
    setMessage('');
    try {
      await customerRequest('/api/public/customer/auth/logout', { method: 'POST', body: '{}' });
      setCustomer(null);
      saveCustomer(null);
      setOrders([]);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function forgotPassword() {
    setBusy(true);
    setMessage('');
    try {
      const result = await customerRequest('/api/public/customer/auth/password/forgot', {
        method: 'POST',
        body: JSON.stringify({ email: form.email }),
      });
      setMessage(result.message || 'If an account exists, password reset instructions will be sent.');
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  function openRazorpayCheckout(result) {
    const launch = () => {
      if (!window.Razorpay) {
        setMessage('Razorpay checkout could not load.');
        return;
      }
      let verifiedOrFailed = false;
      const checkout = new window.Razorpay({
        key: result.keyId,
        amount: result.amount,
        currency: result.currency,
        name: 'AD STYLES',
        description: `Order ${result.orderNumber}`,
        order_id: result.providerOrderId,
        theme: { color: '#b30f1c' },
        prefill: {
          name: form.name || customer?.name || '',
          email: customer?.email || '',
          contact: form.phone,
        },
        notes: {
          orderNumber: result.orderNumber,
          city: form.city,
        },
        modal: {
          ondismiss: () => {
            if (verifiedOrFailed) return;
            customerRequest('/api/public/customer/payments/cancel', {
              method: 'POST',
              body: JSON.stringify({ providerOrderId: result.providerOrderId, reason: 'customer_dismissed' }),
            }).catch(() => {});
            setMessage('Payment cancelled. Your bag is still saved so you can try again anytime.');
          },
        },
        handler: async (response) => {
          verifiedOrFailed = true;
          setBusy(true);
          try {
            const verified = await customerRequest('/api/public/customer/payments/verify', {
              method: 'POST',
              timeoutMs: 45000,
              body: JSON.stringify(response),
            });
            localStorage.removeItem('adsBag2');
            window.dispatchEvent(new CustomEvent('cart:changed'));
            customerRequest('/api/public/customer/cart', { method: 'PUT', body: JSON.stringify({ items: [] }) })
              .catch((error) => console.warn('[customer] Could not clear saved cart:', error.message));
            setPayment((current) => ({
              ...current,
              completed: true,
              order: verified?.order || null,
              paymentId: response.razorpay_payment_id,
            }));
            setMessage('Payment verified. Your order is confirmed.');
          } catch (error) {
            setMessage(error.message);
          } finally {
            setBusy(false);
          }
        },
      });
      checkout.on('payment.failed', (failure) => {
        verifiedOrFailed = true;
        const reason = failure?.error?.description || 'Payment was not completed.';
        customerRequest('/api/public/customer/payments/cancel', {
          method: 'POST',
          body: JSON.stringify({ providerOrderId: result.providerOrderId, reason: failure?.error?.code || 'payment_failed' }),
        }).catch(() => {});
        setMessage(`${reason} Please try again.`);
      });
      checkout.open();
    };
    if (window.Razorpay) {
      launch();
      return;
    }
    const existing = preloadRazorpayScript();
    if (existing) {
      if (window.Razorpay) {
        launch();
        return;
      }
      existing.addEventListener('load', launch, { once: true });
      existing.addEventListener('error', () => setMessage('Razorpay checkout could not load.'), { once: true });
      return;
    }
  }

  async function createPayment(event) {
    event.preventDefault();
    if (!customer) {
      returnToCheckout.current = true;
      setCheckoutOpen(false);
      setAuthOpen(true);
      setMessage('');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await customerRequest('/api/public/customer/payments/orders', {
        method: 'POST',
        timeoutMs: 45000,
        body: JSON.stringify({
          items: apiCart(cartRows()),
          shippingAddress: {
            fullName: form.name || customer.name,
            phone: form.phone,
            line1: form.address,
            line2: form.line2,
            city: form.city,
            state: form.state,
            postalCode: form.pincode,
            country: 'India',
          },
          notes: form.notes,
        }),
      });
      setPayment(result);
      setMessage(`Order ${result.orderNumber} · Server total ₹${Number(result.total).toFixed(2)}${result.testMode ? ' · Razorpay test mode' : ''}`);
      openRazorpayCheckout(result);
    } catch (error) {
      setPayment(null);
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  function closeAll() {
    setAuthOpen(false);
    setCheckoutOpen(false);
  }

  const estimate = cartRows().reduce((sum, row) => sum + row.price * row.quantity, 0);

  return (
    <>
      {authOpen && (
        <div className="customer-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && closeAll()}>
          <section className="customer-modal" role="dialog" aria-modal="true" aria-label="Customer account">
            <button className="customer-close" type="button" onClick={closeAll} aria-label="Close">&times;</button>
            {customer ? (
              <div className="customer-account">
                <p className="customer-kicker">Your account</p>
                <h2>{customer.name || 'AD STYLES customer'}</h2>
                <p>{customer.email}</p>
                <h3 className="customer-orders-title">Your orders</h3>
                {orders.length ? (
                  <ul className="customer-orders">
                    {orders.map((order) => (
                      <li key={order._id}>
                        <strong>{order.orderNumber}</strong>
                        <span>{order.status} · payment {order.payment?.status}{order.payment?.method ? ` (${order.payment.method.toUpperCase()})` : ''}</span>
                        <span>₹{Number(order.total).toFixed(2)}</span>
                        {order.payment?.details?.vpa && <small>UPI: {order.payment.details.vpa}</small>}
                        {order.payment?.transactionId && <small>Ref: {order.payment.transactionId}</small>}
                        {order.shippingAddress?.city && <small>Ship to: {order.shippingAddress.line1}, {order.shippingAddress.city} {order.shippingAddress.postalCode}</small>}
                        <small>{(order.items || []).map((item) => `${item.name} (${item.size}) × ${item.quantity}`).join(', ')}</small>
                      </li>
                    ))}
                  </ul>
                ) : <p>No orders yet.</p>}
                {message && <p className="customer-message" role="alert">{message}</p>}
                <button className="customer-primary" type="button" onClick={logout} disabled={busy}>{busy ? 'Please wait...' : 'Sign out'}</button>
              </div>
            ) : (
              <>
                <p className="customer-kicker">{mode === 'register' ? 'Create account' : 'Welcome back'}</p>
                <h2>{mode === 'register' ? 'Join AD STYLES' : 'Customer sign in'}</h2>
                <button className="customer-google" type="button" onClick={startGoogle} disabled={busy}>
                  <span aria-hidden="true">G</span> Continue with Google
                </button>
                <div className="customer-divider"><span>or use email</span></div>
                <form className="customer-form" onSubmit={emailSubmit}>
                  {mode === 'register' && <label>Full name<input name="name" autoComplete="name" value={form.name} onChange={updateField} required /></label>}
                  <label>Email address<input name="email" type="email" autoComplete="email" value={form.email} onChange={updateField} required /></label>
                  <label>Password
                    <span className="customer-password">
                      <input name="password" type={showPassword ? 'text' : 'password'} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength="10" value={form.password} onChange={updateField} required />
                      <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? 'Hide' : 'Show'}</button>
                    </span>
                  </label>
                  {mode === 'register' && <label>Confirm password<input name="confirmPassword" type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength="10" value={form.confirmPassword} onChange={updateField} required /></label>}
                  {message && <p className="customer-message" role="alert">{message}</p>}
                  <button className="customer-primary" type="submit" disabled={busy}>{busy ? 'Please wait...' : mode === 'register' ? 'Create account' : 'Sign in'}</button>
                </form>
                {mode === 'login' && <button className="customer-switch" type="button" onClick={forgotPassword} disabled={busy}>Forgot password?</button>}
                <button className="customer-switch" type="button" onClick={() => { setMode(mode === 'register' ? 'login' : 'register'); setMessage(''); }}>
                  {mode === 'register' ? 'Already have an account? Sign in' : 'New customer? Create an account'}
                </button>
              </>
            )}
          </section>
        </div>
      )}

      {checkoutOpen && (
        <div className="customer-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && closeAll()}>
          <section className="customer-modal checkout-modal" role="dialog" aria-modal="true" aria-label="Checkout">
            <button className="customer-close" type="button" onClick={closeAll} aria-label="Close">&times;</button>
            <p className="customer-kicker">Secure checkout</p>
            <h2>{payment?.completed ? 'Order confirmed' : 'Delivery details'}</h2>
            {!customer ? (
              <div className="checkout-login">
                <p>Sign in or create an account to continue. Your bag will be preserved and you will return here afterwards.</p>
                <button className="customer-primary" type="button" onClick={() => {
                  returnToCheckout.current = true;
                  setCheckoutOpen(false);
                  setAuthOpen(true);
                }}>Sign in to continue</button>
              </div>
            ) : payment?.completed ? (
              <div className="checkout-summary">
                <p className="customer-message success">Thank you. Your payment was verified and your order is confirmed.</p>
                <div><span>Order number</span><strong>{payment.order?.orderNumber || payment.orderNumber}</strong></div>
                <div><span>Total paid</span><strong>₹{Number(payment.order?.total ?? payment.total).toFixed(2)}</strong></div>
                {payment.order?.payment?.method && <div><span>Payment method</span><strong>{payment.order.payment.method.toUpperCase()}{payment.order.payment.details?.vpa ? ` (${payment.order.payment.details.vpa})` : ''}</strong></div>}
                {(payment.order?.payment?.transactionId || payment.paymentId) && <div><span>Payment ID</span><small>{payment.order?.payment?.transactionId || payment.paymentId}</small></div>}
                {payment.order?.shippingAddress?.line1 && (
                  <small>Delivering to: {payment.order.shippingAddress.fullName}, {payment.order.shippingAddress.line1}{payment.order.shippingAddress.line2 ? `, ${payment.order.shippingAddress.line2}` : ''}, {payment.order.shippingAddress.city}, {payment.order.shippingAddress.state} {payment.order.shippingAddress.postalCode} · {payment.order.shippingAddress.phone}</small>
                )}
                <button className="customer-primary" type="button" onClick={() => { setPayment(null); setMessage(''); closeAll(); }}>Done</button>
              </div>
            ) : (
              <form className="customer-form checkout-form" onSubmit={createPayment}>
                <div className="checkout-summary">
                  <strong>Order summary</strong>
                  {cartRows().map((row, index) => (
                    <div key={`${row.productId}-${row.color}-${row.size}-${index}`}>
                      <span>{row.name} · {row.color} · {row.size} × {row.quantity}</span>
                      <span>₹{(row.price * row.quantity).toFixed(2)}</span>
                    </div>
                  ))}
                  {checkoutConfig && (
                    <div>
                      <span>Shipping{checkoutConfig.freeShippingThreshold > 0 ? ` (free over ₹${checkoutConfig.freeShippingThreshold})` : ''}</span>
                      <span>{checkoutConfig.freeShippingThreshold > 0 && estimate >= checkoutConfig.freeShippingThreshold ? 'Free' : checkoutConfig.shippingFee > 0 ? `₹${Number(checkoutConfig.shippingFee).toFixed(2)}` : 'Free'}</span>
                    </div>
                  )}
                  <div className="checkout-estimate"><strong>Estimated subtotal</strong><strong>₹{estimate.toFixed(2)}</strong></div>
                  <small>Pay securely with UPI (GPay, PhonePe, Paytm), Cards, Net banking or Wallets via Razorpay. Final price and live stock are verified before payment.</small>
                </div>
                {checkoutConfig && checkoutConfig.onlinePaymentsAvailable === false && (
                  <p className="customer-message" role="alert">Online payment gateway is being activated. Please check back shortly or order via WhatsApp.</p>
                )}
                <label>Email address<input type="email" value={customer.email || ''} readOnly disabled /></label>
                <label>Recipient name<input name="name" autoComplete="name" value={form.name} onChange={updateField} required /></label>
                <label>Phone number<input name="phone" type="tel" autoComplete="tel" value={form.phone} onChange={updateField} required /></label>
                <label>Delivery address<input name="address" autoComplete="address-line1" value={form.address} onChange={updateField} required /></label>
                <label>Address line 2 / Landmark (optional)<input name="line2" autoComplete="address-line2" value={form.line2} onChange={updateField} /></label>
                <div className="checkout-grid">
                  <label>City<input name="city" autoComplete="address-level2" value={form.city} onChange={updateField} required /></label>
                  <label>State<input name="state" autoComplete="address-level1" value={form.state} onChange={updateField} required /></label>
                  <label>PIN code<input name="pincode" autoComplete="postal-code" value={form.pincode} onChange={updateField} required /></label>
                </div>
                <label>Delivery note (optional)<input name="notes" placeholder="Calling instructions, preferred time…" value={form.notes} onChange={updateField} maxLength={1000} /></label>
                {message && <p className={`customer-message ${payment?.completed ? 'success' : ''}`} role="alert">{message}</p>}
                <button className="customer-primary" type="submit" disabled={busy || cartRows().length === 0 || (checkoutConfig?.onlinePaymentsAvailable === false)}>
                  {busy ? 'Creating payment...' : checkoutConfig?.testMode ? 'Pay now (test mode)' : 'Pay now (UPI / Card / Netbanking)'}
                </button>
              </form>
            )}
          </section>
        </div>
      )}
    </>
  );
}

import { useEffect, useState } from 'react';
import { customerRequest, getCustomer, saveCustomer } from '../data/customerAuth.js';

function loadGoogleScript() {
  if (document.querySelector('script[data-google-identity]')) return;
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.async = true;
  script.defer = true;
  script.dataset.googleIdentity = 'true';
  document.head.appendChild(script);
}

export default function CustomerModals() {
  const [authOpen, setAuthOpen] = useState(false);
  const [mode, setMode] = useState('login');
  const [customer, setCustomer] = useState(getCustomer());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [form, setForm] = useState({
    name: '', email: '', password: '', confirmPassword: '',
  });

  useEffect(() => {
    loadGoogleScript();
    const onAuth = () => setAuthOpen(true);
    const onChanged = (event) => setCustomer(event.detail);
    document.querySelectorAll('[data-account-open], #account-open').forEach((button) => button.addEventListener('click', onAuth));
    window.addEventListener('customer:changed', onChanged);
    return () => {
      document.querySelectorAll('[data-account-open], #account-open').forEach((button) => button.removeEventListener('click', onAuth));
      window.removeEventListener('customer:changed', onChanged);
    };
  }, []);

  useEffect(() => {
    let active = true;
    customerRequest('/api/public/customer/auth/session')
      .then((session) => {
        if (!active || !session.signedIn) return;
        setCustomer(session.customer);
        setForm((current) => ({ ...current, name: current.name || session.customer.name }));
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

  function updateField(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
  }

  function acceptSession(result) {
    setCustomer(result.customer);
    setForm((current) => ({ ...current, name: current.name || result.customer.name }));
    saveCustomer(result.customer);
    setAuthOpen(false);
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
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    if (!clientId) {
      setMessage('Google Sign-In is not configured. Add VITE_GOOGLE_CLIENT_ID and restart the site.');
      return;
    }
    if (!window.google?.accounts?.id) {
      setMessage('Google Sign-In is still loading. Please try again.');
      return;
    }
    window.google.accounts.id.initialize({
      client_id: clientId,
      callback: async (response) => {
        setBusy(true);
        setMessage('');
        try {
          const result = await customerRequest('/api/public/customer/auth/google', {
            method: 'POST',
            body: JSON.stringify({ credential: response.credential }),
          });
          await acceptSession(result);
        } catch (error) {
          setMessage(error.message);
        } finally {
          setBusy(false);
        }
      },
    });
    window.google.accounts.id.prompt((notification) => {
      if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
        setMessage('Google sign-in was cancelled or is unavailable. Try email sign-in instead.');
      }
    });
  }

  async function logout() {
    setBusy(true);
    setMessage('');
    try {
      await customerRequest('/api/public/customer/auth/logout', { method: 'POST', body: '{}' });
      setCustomer(null);
      saveCustomer(null);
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

  function closeAll() {
    setAuthOpen(false);
  }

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
                <p>Order history is unavailable while SQL commerce is being completed.</p>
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

    </>
  );
}

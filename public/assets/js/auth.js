document.getElementById('auth-brand').innerHTML = RydoLogo.lockup({ wordClass: 'brand-word brand-word-dark' });

const params = new URLSearchParams(location.search);
const intendsDriver = params.get('mode') === 'driver';
if (intendsDriver) {
  document.getElementById('signup-lede').textContent =
    "Create your account, verify it, and you'll go straight into the driver application.";
}

let pendingUserId = null;

// --- View switching -------------------------------------------------
function showView(name) {
  document.querySelectorAll('.auth-view').forEach((v) => v.classList.toggle('active', v.dataset.view === name));
  document.getElementById('main-tabs').style.display = name === 'login' || name === 'signup' ? 'flex' : 'none';
  if (name === 'login' || name === 'signup') {
    document.querySelectorAll('#main-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  }
}
document.querySelectorAll('#main-tabs button').forEach((btn) => btn.addEventListener('click', () => showView(btn.dataset.view)));
document.querySelectorAll('[data-goto]').forEach((link) =>
  link.addEventListener('click', (e) => {
    e.preventDefault();
    showView(link.dataset.goto);
  })
);
if (intendsDriver) showView('signup');

function afterAuthRedirect(user) {
  if (user.is_admin) return (location.href = '/admin');
  if (intendsDriver && !user.is_driver_enabled) return (location.href = '/rider?apply=driver');
  location.href = '/rider';
}

// --- Login ------------------------------------------------------------
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    const { token, user } = await api.post('/auth/login', {
      email: form.get('email'),
      password: form.get('password'),
    });
    Auth.setSession(token, user);
    afterAuthRedirect(user);
  } catch (err) {
    if (err.data?.needsVerification) {
      pendingUserId = err.data.userId;
      showOtpHint(err.data.demoOtp);
      showView('otp');
      toast('Verify your account to continue.', { type: 'info' });
    } else {
      toastError(err);
    }
  }
});

// --- Signup -------------------------------------------------------------
document.getElementById('signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  const errorEl = document.getElementById('signup-error');
  errorEl.style.display = 'none';

  if (form.get('password') !== form.get('confirmPassword')) {
    errorEl.textContent = 'Passwords do not match.';
    errorEl.style.display = 'block';
    return;
  }

  try {
    const res = await api.post('/auth/register', {
      name: form.get('name'),
      email: form.get('email'),
      phone: form.get('phone'),
      password: form.get('password'),
    });
    pendingUserId = res.userId;
    showOtpHint(res.demoOtp);
    showView('otp');
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.style.display = 'block';
  }
});

// --- OTP verification ----------------------------------------------------
const otpInputs = [...document.querySelectorAll('.otp-inputs input')];
otpInputs.forEach((input, i) => {
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '');
    if (input.value && otpInputs[i + 1]) otpInputs[i + 1].focus();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Backspace' && !input.value && otpInputs[i - 1]) otpInputs[i - 1].focus();
  });
});

function showOtpHint(demoOtp) {
  const hint = document.getElementById('otp-demo-hint');
  hint.textContent = demoOtp
    ? `Demo mode — your code is ${demoOtp} (no real SMS/email is sent in this project).`
    : 'Check the server console for your code.';
}

document.getElementById('otp-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = otpInputs.map((i) => i.value).join('');
  if (code.length !== 6) return toast('Enter all 6 digits.', { type: 'error' });
  try {
    const { token, user } = await api.post('/auth/verify-otp', { userId: pendingUserId, code });
    Auth.setSession(token, user);
    afterAuthRedirect(user);
  } catch (err) {
    toastError(err);
  }
});

document.getElementById('resend-otp').addEventListener('click', async (e) => {
  e.preventDefault();
  if (!pendingUserId) return;
  const res = await api.post('/auth/resend-otp', { userId: pendingUserId });
  showOtpHint(res.demoOtp);
  toast('A new code has been generated.', { type: 'success' });
});

// --- Forgot / reset password ---------------------------------------------
let pendingResetUserId = null;

document.getElementById('forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    const res = await api.post('/auth/forgot-password', { email: form.get('email') });
    pendingResetUserId = res.demoUserId || null;
    document.getElementById('reset-demo-hint').textContent = res.demoResetToken
      ? `Demo mode — your reset code is ${res.demoResetToken}.`
      : 'If that account exists, check the server console for a reset code.';
    showView('reset');
  } catch (err) {
    toastError(err);
  }
});

document.getElementById('reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    await api.post('/auth/reset-password', {
      userId: pendingResetUserId,
      token: form.get('token'),
      newPassword: form.get('newPassword'),
    });
    toast('Password updated. Please log in.', { type: 'success' });
    showView('login');
  } catch (err) {
    toastError(err);
  }
});

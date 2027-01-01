// Sign-in, sign-up and password pages.
(() => {
  const params = new URLSearchParams(window.location.search);
  const show = (kind, text) => {
    const box = document.createElement('div');
    box.className = kind;
    box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    box.textContent = text;
    document.getElementById('message').replaceChildren(box);
  };

  const sent = {
    '/verify-email': 'Check your inbox. The link in our email takes you to the last step.',
    '/forgot-password': 'Check your inbox for a link to set a new password.'
  };
  if (params.get('sent') === 'true' && sent[window.location.pathname]) show('success', sent[window.location.pathname]);
  if (params.get('success')) show('success', params.get('success'));
  if (params.get('error')) show('error', params.get('error'));

  // Sign-up and password links carry a token, which the form sends back.
  const token = params.get('token');
  document.querySelectorAll('input[name="token"]').forEach(input => { input.value = token || ''; });
  document.querySelectorAll('input[type="hidden"][name="email"]').forEach(input => { input.value = params.get('email') || ''; });
  if (window.location.pathname === '/reset-password' && !token) show('error', 'This link is incomplete. Ask for a new one.');
  if (['sent', 'success', 'error'].some(key => params.has(key))) {
    ['sent', 'success', 'error'].forEach(key => params.delete(key));
    window.history.replaceState({}, document.title, window.location.pathname + (params.size ? `?${params}` : ''));
  }

  // Without an answer the text keeps saying "part of our profit".
  const share = document.getElementById('donationShare');
  if (share) fetch('/api/rules').then(reply => reply.json()).then(({ rules }) => { share.textContent = `${rules.donationPercent}%`; }).catch(() => {});

  document.querySelectorAll('.check-row input').forEach(box => {
    const password = box.closest('.form-group').querySelector('input[name="password"]');
    box.addEventListener('change', () => { password.type = box.checked ? 'text' : 'password'; });
  });

  document.querySelectorAll('.tab-button').forEach(tab => tab.addEventListener('click', () => {
    document.querySelectorAll('.tab-button').forEach(t => t.classList.toggle('active', t === tab));
    document.getElementById('customerForm').hidden = tab.id !== 'customerTab';
    document.getElementById('vendorForm').hidden = tab.id !== 'vendorTab';
  }));
})();

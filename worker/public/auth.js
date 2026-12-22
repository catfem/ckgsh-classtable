// Shared by /login and /register.
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('form');

  function show(message, kind) {
    $('msg').textContent = message;
    $('msg').className = `msg ${kind}`;
  }

  async function post(button, busyText, path, body) {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = busyText;
    show('', '');
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return data;
      show(data.error || '發生錯誤，請稍後再試', 'bad');
    } catch {
      show('連線失敗，請檢查網路後再試', 'bad');
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = { email: $('email').value, password: $('password').value };
    if (await post($('submitBtn'), '請稍候…', `/api/auth/${form.dataset.mode}`, body)) location.href = '/settings';
  };

  if ($('magicBtn')) {
    $('magicBtn').onclick = async () => {
      if (!$('email').reportValidity()) return;
      const data = await post($('magicBtn'), '寄送中…', '/api/auth/magic-link', { email: $('email').value });
      if (data) show(data.message, 'ok');
    };
  }

  if (new URLSearchParams(location.search).get('error') === 'link') show('登入連結無效或已過期，請重新寄送', 'bad');
  fetch('/api/auth/me').then((r) => r.json()).then((d) => d.user && location.replace('/settings')).catch(() => {});
})();

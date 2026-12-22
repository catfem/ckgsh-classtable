(() => {
  const $ = (id) => document.getElementById(id);
  const LISTS = { class: ['classes', '班級'], teacher: ['teachers', '教師'], room: ['rooms', '教室'] };
  let user = null;
  let meta = null;

  async function api(method, path, body) {
    let response;
    try {
      response = await fetch(path, {
        method,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error('連線失敗，請檢查網路後再試');
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && !path.startsWith('/api/auth/')) location.href = '/login';
    if (!response.ok) throw new Error(data.error || '發生錯誤，請稍後再試');
    return data;
  }

  function show(id, message, kind = '') {
    $(id).textContent = message;
    $(id).className = `msg ${kind}`;
  }

  /** Runs an action with its button disabled, reporting the outcome in a message line. */
  async function run(button, messageId, success, action) {
    button.disabled = true;
    show(messageId, '處理中…');
    try {
      await action();
      show(messageId, success, 'ok');
    } catch (e) {
      show(messageId, e.message, 'bad');
    } finally {
      button.disabled = false;
    }
  }

  // ── Account ──
  async function loadUser() {
    ({ user } = await api('GET', '/api/auth/me'));
    if (!user) return location.replace('/login');
    $('userEmail').textContent = user.email;
    $('loginMethod').textContent = user.hasPassword ? '目前使用密碼登入' : '目前使用登入連結；設定密碼後也可以用密碼登入';
    $('currentField').hidden = $('removePwBtn').hidden = !user.hasPassword;
    $('csnStatus').textContent = user.hasCsnBinding ? '已綁定學生帳號' : '尚未綁定學生帳號';
    $('csnForm').hidden = user.hasCsnBinding;
    $('unbindBtn').hidden = !user.hasCsnBinding;
    $('content').hidden = false;
  }

  $('passwordForm').onsubmit = (e) => {
    e.preventDefault();
    if ($('newPw').value !== $('confirmPw').value) return show('pwMsg', '兩次輸入的新密碼不同', 'bad');
    run($('savePwBtn'), 'pwMsg', '密碼已儲存', async () => {
      if (user.hasPassword) {
        await api('POST', '/api/auth/change-password', { currentPassword: $('curPw').value, newPassword: $('newPw').value });
      } else {
        await api('POST', '/api/auth/set-password', { password: $('newPw').value });
      }
      e.target.reset();
      await loadUser();
    });
  };

  $('removePwBtn').onclick = (e) => {
    if (!confirm('確定要移除密碼嗎？之後只能使用登入連結登入。')) return;
    run(e.target, 'pwMsg', '密碼已移除', async () => {
      await api('DELETE', '/api/auth/password');
      await loadUser();
    });
  };

  $('csnForm').onsubmit = (e) => {
    e.preventDefault();
    run(e.submitter, 'csnMsg', '綁定成功', async () => {
      await api('POST', '/api/auth/bind-csn', { studentId: $('csnId').value.trim(), password: $('csnPw').value.trim() });
      e.target.reset();
      await loadUser();
    });
  };

  $('unbindBtn').onclick = (e) => {
    if (!confirm('確定要解除學生帳號綁定嗎？')) return;
    run(e.target, 'csnMsg', '已解除綁定', async () => {
      await api('DELETE', '/api/auth/bind-csn');
      await loadUser();
    });
  };

  $('logoutBtn').onclick = async () => {
    await api('POST', '/api/auth/logout').catch(() => {});
    location.href = '/';
  };

  // ── Subscriptions ──
  function drawItems() {
    const [list, name] = LISTS[$('aType').value];
    $('aItem').replaceChildren(new Option(`選擇${name}`, ''), ...meta[list].map((o) => new Option(o.label, o.value)));
    $('aItem').disabled = false;
  }

  async function loadMeta(term) {
    $('aItem').disabled = true;
    try {
      meta = await api('GET', '/api/bootstrap' + (term ? `?term=${encodeURIComponent(term)}` : ''));
      $('aTerm').replaceChildren(...meta.terms.map((o) => new Option(o.label, o.value)));
      $('aTerm').value = meta.term;
      $('aTerm').disabled = false;
      drawItems();
    } catch (e) {
      show('subMsg', e.message, 'bad');
    }
  }

  function button(text, className, onclick) {
    const element = document.createElement('button');
    Object.assign(element, { type: 'button', textContent: text, className: `pill ${className}`, onclick });
    return element;
  }

  async function loadSubscriptions() {
    const { subscriptions } = await api('GET', '/api/subscriptions');
    $('subList').replaceChildren(
      ...subscriptions.map((s) => {
        const change = (success, action) => (e) =>
          run(e.target, 'subMsg', success, async () => {
            await action();
            await loadSubscriptions();
          });
        const row = document.createElement('div');
        const info = document.createElement('div');
        const label = document.createElement('b');
        const detail = document.createElement('span');
        const actions = document.createElement('div');
        row.className = 'sub-item';
        actions.className = 'actions';
        label.textContent = s.label;
        detail.textContent = `${meta?.terms.find((t) => t.value === s.term)?.label || s.term} · ${s.frequency === 'weekly' ? '每週一' : '每日'}`;
        info.append(label, detail);
        actions.append(
          button('立即寄送', '', change('已寄出，請檢查信箱', () => api('POST', `/api/subscriptions/${s.id}/resend`))),
          button(s.enabled ? '啟用中' : '已停用', s.enabled ? 'on' : '', change(s.enabled ? '已停用' : '已啟用', () => api('PATCH', `/api/subscriptions/${s.id}/toggle`, { enabled: s.enabled ? 0 : 1 }))),
          button('刪除', 'danger', change('已刪除', () => api('DELETE', `/api/subscriptions/${s.id}`)))
        );
        row.append(info, actions);
        return row;
      })
    );
  }

  $('aTerm').onchange = (e) => loadMeta(e.target.value);
  $('aType').onchange = drawItems;
  $('addForm').onsubmit = (e) => {
    e.preventDefault();
    run(e.submitter, 'subMsg', '已新增訂閱', async () => {
      await api('POST', '/api/subscriptions', { type: $('aType').value, code: $('aItem').value, term: $('aTerm').value, frequency: $('aFreq').value });
      await loadSubscriptions();
    });
  };
  $('testBtn').onclick = (e) => run(e.target, 'testMsg', '已寄出，請檢查信箱', () => api('POST', '/api/test-email'));

  Promise.all([loadUser(), loadMeta()])
    .then(() => user && loadSubscriptions())
    .catch((e) => {
      $('userEmail').textContent = e.message;
    });
})();

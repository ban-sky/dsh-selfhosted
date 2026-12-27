const STRINGS = {
  zh: {
    docTitle: '登录 · DeepSeek Harness',
    title: '登录',
    subtitle: '使用管理员账号登录你的私有工作区。',
    username: '用户名',
    usernamePlaceholder: '输入用户名',
    password: '密码',
    passwordPlaceholder: '输入密码',
    showPassword: '显示密码',
    hidePassword: '隐藏密码',
    submit: '登录',
    submitting: '正在登录…',
    errorInvalid: '用户名或密码不正确。',
    errorMissing: '请输入用户名和密码。',
    errorRate: '尝试次数过多，请在 {seconds} 秒后再试。',
    errorGeneric: '暂时无法登录，请稍后重试。',
    loggedOut: '你已安全退出登录。',
    footerNote: '此页面由自托管登录网关保护。',
    footerMeta: 'dsh-selfhosted v{version} · DeepSeek Harness {version}',
    logoutDocTitle: '退出登录 · DeepSeek Harness',
    logoutTitle: '退出登录',
    logoutSubtitle: '退出后需要重新输入用户名和密码。',
    logoutSubmit: '退出登录',
    logoutBack: '返回工作区',
  },
  en: {
    docTitle: 'Sign in · DeepSeek Harness',
    title: 'Sign in',
    subtitle: 'Use your administrator account to access your private workspace.',
    username: 'Username',
    usernamePlaceholder: 'Enter your username',
    password: 'Password',
    passwordPlaceholder: 'Enter your password',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    submit: 'Sign in',
    submitting: 'Signing in…',
    errorInvalid: 'That username or password is incorrect.',
    errorMissing: 'Enter your username and password.',
    errorRate: 'Too many attempts. Try again in {seconds} seconds.',
    errorGeneric: 'Sign-in is temporarily unavailable. Try again shortly.',
    loggedOut: 'You have been signed out.',
    footerNote: 'Protected by your self-hosted sign-in gateway.',
    footerMeta: 'dsh-selfhosted v{version} · DeepSeek Harness {version}',
    logoutDocTitle: 'Sign out · DeepSeek Harness',
    logoutTitle: 'Sign out',
    logoutSubtitle: 'You will need to enter your username and password again.',
    logoutSubmit: 'Sign out',
    logoutBack: 'Back to workspace',
  },
};

export function pickLocale(acceptLanguage) {
  const header = String(acceptLanguage ?? '');
  if (!header) return 'zh';
  for (const part of header.split(',')) {
    const tag = part.split(';')[0].trim().toLowerCase();
    if (tag.startsWith('zh')) return 'zh';
    if (tag.startsWith('en')) return 'en';
  }
  return 'zh';
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

export function formatError(locale, code, params = {}) {
  const strings = STRINGS[locale] ?? STRINGS.zh;
  const template = strings[code] ?? strings.errorGeneric;
  return template.replace(/\{(\w+)\}/g, (_, key) => String(params[key] ?? ''));
}

export function renderLoginPage({
  locale = 'zh',
  error = '',
  notice = '',
  username = '',
  next = '/',
  version = '0.0.0',
} = {}) {
  const strings = STRINGS[locale] ?? STRINGS.zh;
  const meta = strings.footerMeta.replaceAll('{version}', escapeHtml(version));
  const invalid = error ? ' aria-invalid="true"' : '';
  const describedBy = error ? ' aria-describedby="login-error"' : '';
  return `<!doctype html>
<html lang="${locale === 'zh' ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#f5f5f7" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(strings.docTitle)}</title>
  <link rel="icon" href="/login/assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/login/assets/login.css">
  <script src="/login/assets/login.js" defer></script>
</head>
<body>
  <main class="auth">
    <section class="card" aria-labelledby="login-title">
      <div class="brand">
        <img class="brand-mark" src="/login/assets/favicon.svg" alt="" width="32" height="32">
        <span class="brand-name">DeepSeek Harness</span>
      </div>
      <div class="heading">
        <h1 id="login-title">${escapeHtml(strings.title)}</h1>
        <p class="subtitle">${escapeHtml(strings.subtitle)}</p>
      </div>
      <form class="form" method="post" action="/login" data-loading-label="${escapeHtml(strings.submitting)}">
        <input type="hidden" name="next" value="${escapeHtml(next)}">
        <div class="field">
          <label for="username">${escapeHtml(strings.username)}</label>
          <input id="username" name="username" type="text" value="${escapeHtml(username)}"
            placeholder="${escapeHtml(strings.usernamePlaceholder)}" autocomplete="username"
            autocapitalize="none" autocorrect="off" spellcheck="false" required maxlength="64"
            ${username ? '' : 'autofocus'}${invalid}${describedBy}>
        </div>
        <div class="field">
          <label for="password">${escapeHtml(strings.password)}</label>
          <div class="password-control">
            <input id="password" name="password" type="password"
              placeholder="${escapeHtml(strings.passwordPlaceholder)}" autocomplete="current-password"
              required maxlength="1024" ${username ? 'autofocus' : ''}${invalid}${describedBy}>
            <button class="password-toggle" type="button"
              aria-controls="password"
              aria-label="${escapeHtml(strings.showPassword)}" aria-pressed="false"
              data-show-label="${escapeHtml(strings.showPassword)}"
              data-hide-label="${escapeHtml(strings.hidePassword)}">${escapeHtml(strings.showPassword)}</button>
          </div>
        </div>
        <p id="login-error" class="message message-error" role="alert">${escapeHtml(error)}</p>
        <p id="login-notice" class="message message-success" role="status">${escapeHtml(notice)}</p>
        <button class="button button-primary" type="submit">${escapeHtml(strings.submit)}</button>
      </form>
      <footer class="footer">
        <p>${escapeHtml(strings.footerNote)}</p>
        <p class="meta">${meta}</p>
      </footer>
    </section>
  </main>
</body>
</html>
`;
}

export function renderLogoutPage({ locale = 'zh', version = '0.0.0', username = '' } = {}) {
  const strings = STRINGS[locale] ?? STRINGS.zh;
  const meta = strings.footerMeta.replaceAll('{version}', escapeHtml(version));
  const userLine = username
    ? `<p class="subtitle">${escapeHtml(locale === 'zh' ? `当前账号：${username}` : `Signed in as ${username}`)}</p>`
    : '';
  return `<!doctype html>
<html lang="${locale === 'zh' ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#f5f5f7" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(strings.logoutDocTitle)}</title>
  <link rel="icon" href="/login/assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/login/assets/login.css">
</head>
<body>
  <main class="auth">
    <section class="card" aria-labelledby="logout-title">
      <div class="brand">
        <img class="brand-mark" src="/login/assets/favicon.svg" alt="" width="32" height="32">
        <span class="brand-name">DeepSeek Harness</span>
      </div>
      <div class="heading">
        <h1 id="logout-title">${escapeHtml(strings.logoutTitle)}</h1>
        ${userLine}
        <p class="subtitle">${escapeHtml(strings.logoutSubtitle)}</p>
      </div>
      <form class="form" method="post" action="/logout">
        <button class="button button-primary" type="submit">${escapeHtml(strings.logoutSubmit)}</button>
        <a class="button button-quiet" href="/">${escapeHtml(strings.logoutBack)}</a>
      </form>
      <footer class="footer">
        <p class="meta">${meta}</p>
      </footer>
    </section>
  </main>
</body>
</html>
`;
}

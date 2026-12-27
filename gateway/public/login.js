(() => {
  for (const toggle of document.querySelectorAll('.password-toggle')) {
    const input = document.getElementById(toggle.getAttribute('aria-controls') || 'password');
    if (!input) continue;
    toggle.addEventListener('click', () => {
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(reveal));
      toggle.textContent = reveal ? toggle.dataset.hideLabel : toggle.dataset.showLabel;
      toggle.setAttribute('aria-label', reveal ? toggle.dataset.hideLabel : toggle.dataset.showLabel);
      input.focus();
    });
  }

  const form = document.querySelector('form[data-loading-label]');
  if (!form) return;
  const button = form.querySelector('button[type="submit"]');
  form.addEventListener('submit', () => {
    if (form.dataset.submitting === 'true') return;
    form.dataset.submitting = 'true';
    form.setAttribute('aria-busy', 'true');
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      const label = form.dataset.loadingLabel;
      if (label) button.textContent = label;
    }
  });
})();

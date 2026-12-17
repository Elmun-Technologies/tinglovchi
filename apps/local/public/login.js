// Kirish va (yoqilgan bo'lsa) ro'yxatdan o'tish sahifasi.
const forms = {
  login: document.getElementById('login'),
  signup: document.getElementById('signup'),
};

function show(name) {
  for (const [key, form] of Object.entries(forms)) form.hidden = key !== name;
  forms[name].querySelector('input')?.focus();
}

async function submit(form, url, payload) {
  const err = form.querySelector('.login-err');
  const button = form.querySelector('button[type="submit"]');
  err.hidden = true;
  button.disabled = true;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => null);
    if (res && res.ok) return location.replace('/');
    const data = res ? await res.json().catch(() => ({})) : {};
    err.textContent = data.error || 'Server bilan aloqa yo‘q';
    err.hidden = false;
  } finally {
    button.disabled = false;
  }
}

forms.login.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = forms.login;
  submit(f, '/api/login', { username: f.username.value, password: f.password.value });
});

forms.signup.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = forms.signup;
  submit(f, '/api/signup', {
    name: f.name.value,
    company: f.company.value,
    username: f.username.value.trim().toLowerCase(),
    password: f.password.value,
  });
});

for (const link of document.querySelectorAll('[data-show]'))
  link.addEventListener('click', (e) => {
    e.preventDefault();
    show(link.dataset.show);
  });

fetch('/api/signup-info')
  .then((r) => (r.ok ? r.json() : null))
  .then((info) => {
    if (!info?.signup) return;
    document.querySelector('[data-signup-link]').hidden = false;
    const free = document.querySelector('[data-free]');
    free.textContent = info.freeMeetings
      ? `Dastlabki ${info.freeMeetings} ta suhbatni yozib olish va tahlil qilish — bepul.`
      : 'Hisob oching va ishni boshlang.';
    if (location.hash === '#signup') show('signup');
  })
  .catch(() => {});

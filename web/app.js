const loginScreen = document.querySelector('#login-screen');
const appShell = document.querySelector('#app-shell');
const loginForm = document.querySelector('#login-form');
const loginError = document.querySelector('#login-error');
const recordingsList = document.querySelector('#recordings-list');
const searchInput = document.querySelector('#search-input');
const channelFilter = document.querySelector('#channel-filter');
const dateFilter = document.querySelector('#date-filter');
const dateClear = document.querySelector('#clear-date');
const template = document.querySelector('#recording-template');
const deleteDialog = document.querySelector('#delete-dialog');
const confirmDeleteButton = document.querySelector('#confirm-delete');
const pageSize = 25;
let currentPage = 1;
let currentTotal = 0;
let searchTimer;
let requestSequence = 0;
let recordingToDelete;

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / (1024 ** index);
  return `${new Intl.NumberFormat('az-AZ', { maximumFractionDigits: index > 1 ? 1 : 0 }).format(value)} ${units[index]}`;
}

function formatDate(date) {
  if (!date) return 'Tarix göstərilməyib';
  const [day, month, year] = date.split('.');
  if (!day || !month || !year) return date;
  const months = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avqust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr'];
  return `${Number(day)} ${months[Number(month) - 1] ?? month} ${year}`;
}

function showLogin() {
  loginScreen.hidden = false;
  appShell.hidden = true;
  document.body.classList.add('login-mode');
}

function showApp() {
  loginScreen.hidden = true;
  appShell.hidden = false;
  document.body.classList.remove('login-mode');
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) {
    showLogin();
    throw new Error(body.error || 'Sessiyaniz bitib. Yeniden daxil olun.');
  }
  if (!response.ok) throw new Error(body.error || 'Sorğu uğursuz oldu.');
  return body;
}

function renderRecording(recording) {
  const fragment = template.content.cloneNode(true);
  const row = fragment.querySelector('.recording-row');
  const player = row.querySelector('.audio-player');
  const playButton = row.querySelector('.play-button');
  const audioUrl = `/api/recordings/${encodeURIComponent(recording.id)}/audio`;
  row.querySelector('.recording-name').textContent = recording.displayChannel || recording.name;
  row.querySelector('.channel-pill').textContent = recording.channel || 'Voice kanal';
  row.querySelector('.recording-date').textContent = formatDate(recording.date);
  row.querySelector('.recording-date').dateTime = recording.modifiedAt;
  row.querySelector('.recording-size').textContent = formatBytes(recording.size);
  player.src = audioUrl;
  playButton.addEventListener('click', async () => {
    player.hidden = false;
    playButton.hidden = true;
    try {
      await player.play();
    } catch {
      playButton.hidden = false;
    }
  });
  player.addEventListener('ended', () => {
    player.hidden = true;
    playButton.hidden = false;
  });
  player.addEventListener('error', () => {
    player.hidden = true;
    playButton.hidden = false;
    announce('Audio faylını oxumaq mümkün olmadı.');
  });
  const download = row.querySelector('.download-button');
  download.href = `${audioUrl}?download=1`;
  download.download = recording.name;
  row.querySelector('.delete-button').addEventListener('click', () => {
    recordingToDelete = recording;
    document.querySelector('#delete-dialog-name').textContent = recording.name;
    deleteDialog.showModal();
  });
  return fragment;
}

function announce(message) {
  let status = document.querySelector('#toast');
  if (!status) {
    status = document.createElement('div');
    status.id = 'toast';
    status.className = 'toast';
    status.setAttribute('role', 'status');
    document.body.append(status);
  }
  status.textContent = message;
  status.classList.add('toast-visible');
  clearTimeout(announce.timer);
  announce.timer = setTimeout(() => status.classList.remove('toast-visible'), 3500);
}

function renderLoading() {
  recordingsList.replaceChildren();
  for (let index = 0; index < 4; index += 1) {
    const skeleton = document.createElement('div');
    skeleton.className = 'recording-skeleton';
    skeleton.innerHTML = '<span></span><i><b></b><b></b></i><em></em>';
    recordingsList.append(skeleton);
  }
}

async function loadRecordings({ reset = false } = {}) {
  const sequence = ++requestSequence;
  if (reset) {
    currentPage = 1;
    renderLoading();
    document.querySelector('#error-state').hidden = true;
    document.querySelector('#empty-state').hidden = true;
  }

  const query = new URLSearchParams({
    page: String(currentPage),
    limit: String(pageSize),
    q: searchInput.value.trim(),
    channel: channelFilter.value,
    date: dateFilter.value ? dateFilter.value.split('-').reverse().join('.') : '',
  });
  try {
    const data = await requestJson(`/api/recordings?${query}`);
    if (sequence !== requestSequence) return;
    currentTotal = data.total;
    document.querySelector('#stat-recordings').textContent = new Intl.NumberFormat('az-AZ').format(data.stats.count);
    document.querySelector('#stat-channels').textContent = new Intl.NumberFormat('az-AZ').format(data.stats.channels);
    document.querySelector('#stat-storage').textContent = formatBytes(data.stats.bytes);
    document.querySelector('#nav-count').textContent = data.stats.count > 99 ? '99+' : String(data.stats.count);
    document.querySelector('#storage-count').textContent = `${data.stats.count} yazı`;
    document.querySelector('#storage-size').textContent = `${formatBytes(data.stats.bytes)} istifadə olunub`;
    document.querySelector('#results-caption').textContent = `${data.total} nəticə · Ən yenilər əvvəl`;
    document.querySelector('#footer-count').textContent = `${Math.min(currentPage * pageSize, data.total)} / ${data.total} yazı göstərilir`;
    dateClear.hidden = !dateFilter.value;
    document.querySelector('#load-more').hidden = currentPage * pageSize >= data.total;

    const selectedChannel = channelFilter.value;
    if (channelFilter.options.length !== data.channels.length + 1) {
      channelFilter.replaceChildren(new Option('Bütün kanallar', ''));
      for (const channel of data.channels) channelFilter.add(new Option(channel, channel));
      channelFilter.value = selectedChannel;
    }

    if (currentPage === 1) recordingsList.replaceChildren();
    for (const recording of data.recordings) recordingsList.append(renderRecording(recording));
    const noRecords = data.recordings.length === 0 && currentPage === 1;
    document.querySelector('#empty-state').hidden = !noRecords;
  } catch (error) {
    if (error.message && !loginScreen.hidden) return;
    document.querySelector('#error-state').hidden = false;
    document.querySelector('#empty-state').hidden = true;
    recordingsList.replaceChildren();
  }
}

async function initialize() {
  const dateParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Baku',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(new Date());
  const today = Object.fromEntries(dateParts.map(({ type, value }) => [type, value]));
  document.querySelector('#today-date').textContent = formatDate(`${today.day}.${today.month}.${today.year}`);

  try {
    const status = await requestJson('/api/session');
    if (!status.authenticated) return showLogin();
    showApp();
    await loadRecordings({ reset: true });
  } catch {
    showLogin();
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const button = loginForm.querySelector('button');
  button.disabled = true;
  button.querySelector('span').textContent = 'Yoxlanılır...';
  try {
    await requestJson('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        username: loginForm.elements.username.value,
        password: loginForm.elements.password.value,
      }),
    });
    loginForm.reset();
    showApp();
    await loadRecordings({ reset: true });
  } catch (error) {
    if (loginScreen.hidden) return;
    loginError.textContent = error.message;
    loginError.hidden = false;
  } finally {
    button.disabled = false;
    button.querySelector('span').textContent = 'Daxil ol';
  }
});

document.querySelector('#logout-button').addEventListener('click', async () => {
  try {
    await requestJson('/api/logout', { method: 'POST' });
  } finally {
    showLogin();
  }
});

searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadRecordings({ reset: true }), 250);
});
channelFilter.addEventListener('change', () => loadRecordings({ reset: true }));
dateFilter.addEventListener('change', () => loadRecordings({ reset: true }));
dateClear.addEventListener('click', () => {
  dateFilter.value = '';
  loadRecordings({ reset: true });
});
document.querySelector('#refresh-button').addEventListener('click', () => loadRecordings({ reset: true }));
document.querySelector('#retry-button').addEventListener('click', () => loadRecordings({ reset: true }));
document.querySelector('#load-more').addEventListener('click', () => {
  currentPage += 1;
  loadRecordings();
});
document.querySelector('#cancel-delete').addEventListener('click', () => deleteDialog.close());
confirmDeleteButton.addEventListener('click', async () => {
  if (!recordingToDelete || confirmDeleteButton.disabled) return;
  confirmDeleteButton.disabled = true;
  try {
    await requestJson(`/api/recordings/${encodeURIComponent(recordingToDelete.id)}`, { method: 'DELETE' });
    deleteDialog.close();
    announce('Səs yazısı arxivdən silindi.');
    recordingToDelete = null;
    await loadRecordings({ reset: true });
  } catch (error) {
    if (!loginScreen.hidden) deleteDialog.close();
    else announce(error.message);
  } finally {
    confirmDeleteButton.disabled = false;
  }
});
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !appShell.hidden) {
    event.preventDefault();
    searchInput.focus();
  }
});
window.setInterval(() => {
  if (!appShell.hidden && !document.hidden && currentPage === 1) loadRecordings({ reset: true });
}, 60_000);

initialize();

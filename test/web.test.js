import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWebServer } from '../web/server.js';

async function withWebServer(run) {
  const recordingsDirectory = await mkdtemp(path.join(os.tmpdir(), 'voice-vault-test-'));
  const server = createWebServer({
    username: 'owner',
    password: 'test-password-long-enough',
    sessionSecret: 'test-secret-that-is-long-enough-to-use-32-bytes',
    recordingsDirectory,
    logger: { error() {} },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`, recordingsDirectory);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(recordingsDirectory, { recursive: true, force: true });
  }
}

test('protects recording APIs and serves the dashboard without exposing audio', async () => {
  await withWebServer(async (baseUrl, root) => {
    const channelDirectory = path.join(root, '111111111111111111', '222222222222222222-lobby');
    await mkdir(channelDirectory, { recursive: true });
    const mp3Path = path.join(channelDirectory, '01.01.2027-lobby.mp3');
    await writeFile(mp3Path, 'fake mp3 bytes');
    const idleDirectory = path.join(root, '111111111111111111', '1547924314316083281-idle');
    await mkdir(idleDirectory, { recursive: true });
    await writeFile(path.join(idleDirectory, '01.01.2027-idle.mp3'), 'must stay hidden');
    const excludedDirectory = path.join(root, '111111111111111111', '1548061547593469973-afk');
    await mkdir(excludedDirectory, { recursive: true });
    await writeFile(path.join(excludedDirectory, '01.01.2027-afk.mp3'), 'must stay hidden');

    const unauthorized = await fetch(`${baseUrl}/api/recordings`);
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get('cache-control'), 'no-store');
    const recordingId = Buffer.from(path.relative(root, mp3Path)).toString('base64url');
    const unauthorizedAudio = await fetch(`${baseUrl}/api/recordings/${recordingId}/audio`);
    assert.equal(unauthorizedAudio.status, 401);
    const unauthorizedDelete = await fetch(`${baseUrl}/api/recordings/${recordingId}`, { method: 'DELETE' });
    assert.equal(unauthorizedDelete.status, 401);

    const dashboard = await fetch(baseUrl);
    assert.equal(dashboard.status, 200);
    assert.match(await dashboard.text(), /Voice Vault/);

    const login = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ username: 'owner', password: 'test-password-long-enough' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const list = await fetch(`${baseUrl}/api/recordings`, { headers: { Cookie: cookie } });
    const data = await list.json();
    assert.equal(list.status, 200);
    assert.equal(data.total, 1);
    assert.equal(data.recordings[0].channel, 'lobby');

    const excludedRecordingId = Buffer.from(path.relative(
      root,
      path.join(excludedDirectory, '01.01.2027-afk.mp3'),
    )).toString('base64url');
    const excludedDelete = await fetch(`${baseUrl}/api/recordings/${excludedRecordingId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Origin: baseUrl },
    });
    assert.equal(excludedDelete.status, 404);

    const audioUrl = `${baseUrl}/api/recordings/${data.recordings[0].id}/audio`;
    const range = await fetch(audioUrl, { headers: { Cookie: cookie, Range: 'bytes=0-3' } });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), 'fake');
    assert.equal(range.headers.get('content-range'), 'bytes 0-3/14');

    const csrfDelete = await fetch(`${baseUrl}/api/recordings/${recordingId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Origin: 'https://attacker.example' },
    });
    assert.equal(csrfDelete.status, 403);

    const remove = await fetch(`${baseUrl}/api/recordings/${recordingId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Origin: baseUrl },
    });
    assert.equal(remove.status, 200);
    assert.deepEqual(await remove.json(), { deleted: true });
    const missingAudio = await fetch(audioUrl, { headers: { Cookie: cookie } });
    assert.equal(missingAudio.status, 404);

    const logout = await fetch(`${baseUrl}/api/logout`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: baseUrl },
    });
    assert.equal(logout.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/recordings`, { headers: { Cookie: cookie } })).status, 401);
  });
});

test('rejects an invalid recording path even with a valid session', async () => {
  await withWebServer(async (baseUrl) => {
    const login = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ username: 'owner', password: 'test-password-long-enough' }),
    });
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const traversalId = Buffer.from('..\\outside\\secret.mp3').toString('base64url');
    const response = await fetch(`${baseUrl}/api/recordings/${traversalId}/audio`, {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 404);
  });
});

test('requires strong web login settings before starting', () => {
  assert.throws(
    () => createWebServer({
      username: 'owner',
      password: 'short',
      sessionSecret: 'this-secret-is-long-enough-to-pass-the-first-check',
      recordingsDirectory: 'recordings',
    }),
    /at least 12 characters/,
  );
});

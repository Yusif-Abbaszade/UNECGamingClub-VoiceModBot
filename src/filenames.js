import { access, readdir } from 'node:fs/promises';
import path from 'node:path';

const BAKU_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Baku',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export function formatBakuDate(timestamp) {
  const parts = Object.fromEntries(
    BAKU_DATE_FORMATTER.formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]),
  );

  return `${parts.day}.${parts.month}.${parts.year}`;
}

export function sanitizeChannelName(channelName) {
  const safeName = channelName
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[. -]+$/g, '');

  return safeName || 'voicekanal';
}

async function pathExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function allocateRecordingPath(directory, timestamp, channelName) {
  const date = formatBakuDate(timestamp);
  const prefix = `${date}-${sanitizeChannelName(channelName)}`;
  const names = await readdir(directory).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const partPattern = new RegExp(`^${escapedPrefix}-(\\d+)\\.mp3$`);
  let sequence = names.includes(`${prefix}.mp3`) ? 1 : 0;

  for (const name of names) {
    const match = name.match(partPattern);
    if (match) sequence = Math.max(sequence, Number(match[1]));
  }

  while (true) {
    sequence += 1;
    const suffix = sequence === 1 ? '' : `-${String(sequence).padStart(2, '0')}`;
    const candidate = path.join(directory, `${prefix}${suffix}.mp3`);
    if (!(await pathExists(candidate))) return candidate;
  }
}

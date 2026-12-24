import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '../src/clipboard.js';

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.execCommand;
});

const withClipboard = (clipboard) => vi.stubGlobal('navigator', { clipboard });

describe('copyText', () => {
  it('starts the copy before the text has arrived', async () => {
    const write = vi.fn(async ([item]) => {
      await item.data['text/plain'];
    });
    withClipboard({ write });
    vi.stubGlobal('ClipboardItem', class { constructor(data) { this.data = data; } });
    let arrive;
    const copying = copyText(new Promise((resolve) => { arrive = resolve; }));
    expect(write).toHaveBeenCalledTimes(1);
    arrive('hello');
    expect(await copying).toBe(true);
  });

  it('falls back to writeText, then to the selection copy', async () => {
    const writeText = vi.fn().mockResolvedValue();
    withClipboard({ writeText });
    expect(await copyText('one')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('one');

    // Plain HTTP: no clipboard API at all.
    withClipboard(undefined);
    let copied = null;
    document.execCommand = vi.fn(() => {
      copied = document.querySelector('textarea').value;
      return true;
    });
    expect(await copyText('two')).toBe(true);
    expect(copied).toBe('two');
    expect(document.querySelector('textarea')).toBe(null);
  });

  it('says no rather than throwing', async () => {
    withClipboard(undefined);
    expect(await copyText('text')).toBe(false);
    expect(await copyText(Promise.reject(new Error('refused')))).toBe(false);
  });
});

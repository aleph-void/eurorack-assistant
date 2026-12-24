import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { testGlobal } from '../setup.js';

vi.mock('../../src/api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

import { api } from '../../src/api.js';
import RacksView from '../../src/views/RacksView.vue';
import RackBuildPanel from '../../src/components/racks/RackBuildPanel.vue';

const options = {
  modules: [
    { module_id: 1, manufacturer: 'X', name: 'Filter', quantity: 2, manuals: [{ id: 5, name: 'manual', own: false }], default_manual_id: 5 },
    { module_id: 2, manufacturer: 'X', name: 'Osc', quantity: 1, manuals: [{ id: 6, name: 'scan', own: true }], default_manual_id: null },
  ],
  devices: [{ id: 9, name: 'Studio PC' }],
};
const waiting = {
  id: 3, status: 'waiting', state: null, finished: false, created_at: '2026-01-01', device: { name: 'Studio PC' }, pending_commands: [],
  items: [{ item_id: 'a', manufacturer: 'X', name: 'Filter', quantity: 2, state: 'waiting', warnings: [] }],
};
let batches;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  batches = [];
  api.get.mockImplementation(async (path) => {
    if (path === '/api/racks') return [{ id: 7, name: 'Studio', module_count: 2 }, { id: 8, name: 'Empty', module_count: 0 }];
    if (path === '/api/systems') return [];
    if (path.startsWith('/api/roboto/batches')) return batches;
    return structuredClone(options);
  });
});
afterEach(() => vi.useRealTimers());

const panel = async () => {
  const wrapper = mount(RackBuildPanel, { props: { recordId: 7, rackName: 'Studio' }, global: testGlobal() });
  await flushPromises();
  return wrapper;
};
const previewOf = (extra = {}) => ({
  counts: { physical_modules: 3, builds: 2, missing: 0, excluded: 0 }, can_submit: true, max_requests: null, items: [], digest: 'd1', ...extra,
});

describe('RackBuildPanel', () => {
  it('opens from the rack list', async () => {
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="build-7"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="build-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="build-8"]').element.disabled).toBe(true);
    // The same button puts it away again, like the row's other panels.
    expect(wrapper.find('[data-test="build-7"]').text()).toBe('Close builds');
    await wrapper.find('[data-test="build-7"]').trigger('click');
    expect(wrapper.find('[data-test="build-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('includes everything, and leaves own uploads for the user to pick', async () => {
    const wrapper = await panel();
    expect(wrapper.find('[data-test="include-1"]').element.checked).toBe(true);
    api.post.mockResolvedValue(previewOf());
    await wrapper.find('[data-test="preview"]').trigger('click');
    await flushPromises();
    const [path, body] = api.post.mock.calls[0];
    expect(path).toBe('/api/racks/7/build/preview');
    expect(body.items.map((i) => i.manual_id)).toEqual([5, null]);
    wrapper.unmount();
  });

  it('confirms only what was previewed, with the same id again after an error', async () => {
    const wrapper = await panel();
    expect(wrapper.find('[data-test="confirm"]').exists()).toBe(false);
    api.post.mockResolvedValue(previewOf());
    await wrapper.find('[data-test="preview"]').trigger('click');
    await flushPromises();
    await wrapper.find('[data-test="prompt-2"]').setValue('An oscillator');
    expect(wrapper.find('[data-test="confirm"]').exists()).toBe(false);
    await wrapper.find('[data-test="preview"]').trigger('click');
    await flushPromises();
    api.post.mockRejectedValueOnce(new Error('offline'));
    await wrapper.find('[data-test="confirm"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="build-error"]').text()).toBe('offline');
    batches = [waiting];
    await wrapper.find('[data-test="confirm"]').trigger('click');
    await flushPromises();
    const sent = api.post.mock.calls.filter(([path]) => path === '/api/racks/7/build').map(([, body]) => body);
    expect(sent).toHaveLength(2);
    expect(sent[0].submission_id).toMatch(/^[0-9a-f]{32}$/);
    expect(sent[1].submission_id).toBe(sent[0].submission_id);
    expect(sent[1].device_id).toBe(9);
    expect(sent[1].digest).toBe('d1');
    expect(sent[1].items[1].prompt).toBe('An oscillator');
    expect(wrapper.find('[data-test="batch-3"]').text()).toContain('Waiting for that computer');
    wrapper.unmount();
  });

  it('does not offer to confirm while something is missing', async () => {
    const wrapper = await panel();
    api.post.mockResolvedValue(previewOf({ can_submit: false, counts: { physical_modules: 3, builds: 1, missing: 1, excluded: 0 } }));
    await wrapper.find('[data-test="preview"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="confirm"]').element.disabled).toBe(true);
    wrapper.unmount();
  });

  it('follows a batch opened later, and retries only what failed', async () => {
    batches = [waiting];
    const wrapper = await panel();
    batches = [{
      ...waiting, status: 'delivered', state: 'partially_completed', finished: true,
      items: [
        { item_id: 'a', manufacturer: 'X', name: 'Filter', quantity: 2, state: 'completed', preset: 'X Filter', warnings: [] },
        { item_id: 'b', manufacturer: 'X', name: 'Osc', quantity: 1, state: 'failed', error: { message: 'No module.' }, warnings: [] },
      ],
    }];
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    const text = wrapper.find('[data-test="batch-3"]').text();
    expect(text).toContain('preset "X Filter"');
    expect(text).toContain('No module.');
    expect(wrapper.find('[data-test="cancel-3"]').exists()).toBe(false);
    api.post.mockResolvedValue({ ...batches[0], pending_commands: ['retryItems'] });
    await wrapper.find('[data-test="retry-3"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/roboto/batches/3/retry', { item_ids: ['b'] });
    expect(wrapper.find('[data-test="retry-3"]').text()).toContain('Retrying');
    const calls = api.get.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15000);
    expect(api.get.mock.calls.length).toBe(calls);
    wrapper.unmount();
  });

  it('drops a preview of choices that changed while it was made', async () => {
    const wrapper = await panel();
    let answer;
    api.post.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await wrapper.find('[data-test="preview"]').trigger('click');
    await wrapper.find('[data-test="include-2"]').setValue(false);
    answer(previewOf());
    await flushPromises();
    expect(wrapper.find('[data-test="build-preview"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('asks quietly, and stops once the page is left', async () => {
    batches = [waiting];
    const wrapper = await panel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.get).toHaveBeenLastCalledWith('/api/roboto/batches?rack_id=7', { quiet: true });
    // Left while an answer is on its way.
    let answer;
    api.get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(5000);
    wrapper.unmount();
    answer([waiting]);
    await flushPromises();
    const calls = api.get.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15000);
    expect(api.get.mock.calls.length).toBe(calls);
  });

  it('says how to link a computer when there is none, and names every control', async () => {
    const none = { ...structuredClone(options), devices: [] };
    api.get.mockImplementation(async (path) => (path.startsWith('/api/roboto') ? [] : none));
    const wrapper = await panel();
    expect(wrapper.find('[data-test="no-device"]').text()).toContain('RobotoService pair http');
    for (const control of ['include-1', 'manual-1', 'prompt-1']) {
      expect(wrapper.find(`[data-test="${control}"]`).attributes('aria-label')).toContain('X Filter');
    }
    api.post.mockResolvedValue(previewOf());
    await wrapper.find('[data-test="preview"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="confirm"]').element.disabled).toBe(true);
    expect(wrapper.find('[data-test="download"]').element.disabled).toBe(false);
    wrapper.unmount();
  });

  it('says why a download failed', async () => {
    const wrapper = await panel();
    api.post.mockResolvedValue(previewOf());
    await wrapper.find('[data-test="preview"]').trigger('click');
    await flushPromises();
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'Too large.' }) });
    vi.stubGlobal('fetch', fetchMock);
    await wrapper.find('[data-test="download"]').trigger('click');
    await flushPromises();
    vi.unstubAllGlobals();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/racks/7/build/manifest');
    expect(wrapper.find('[data-test="build-error"]').text()).toBe('Too large.');
    wrapper.unmount();
  });
});

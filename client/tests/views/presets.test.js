import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { testGlobal } from '../setup.js';

vi.mock('../../src/api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

import { api } from '../../src/api.js';
import { dialog } from '../../src/dialog.js';
import PresetsView from '../../src/views/PresetsView.vue';

const device = { id: 7, name: 'Studio PC', last_seen_at: null };
const maths = { id: 1, manufacturer: 'Make Noise', name: 'Maths' };
const plaits = { id: 2, manufacturer: 'Mutable', name: 'Plaits' };
const preset = (id, name, module, racked = true) => ({
  id, module_id: module.id, name, file_name: `${name}.json`, sha256: 'a'.repeat(64), bytes: 2048,
  device_name: 'Studio PC', created_at: '2026-01-02T10:00:00Z', updated_at: '2026-01-02T10:00:00Z',
  module: { ...module, racked },
});
const delivery = (extra = {}) => ({
  id: 5, preset_id: 1, preset_name: 'Slew', device: { ...device, revoked: false }, status: 'waiting',
  error: null, result_name: null, finished: false, created_at: '2026-01-02T10:00:00Z', delivered_at: null,
  ...extra,
});
const pageOf = (extra = {}) => ({
  presets: [preset(1, 'Slew', maths), preset(2, 'Clouds of sine', plaits)],
  modules: [maths, plaits],
  devices: [device],
  deliveries: [],
  ...extra,
});

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

// What the endpoint answers, one after the other; the last one is repeated.
const mountView = async (...given) => {
  const pages = given.length ? given : [pageOf()];
  api.get.mockImplementation(() => Promise.resolve(pages.length > 1 ? pages.shift() : pages[0]));
  const wrapper = mount(PresetsView, { global: testGlobal() });
  await flushPromises();
  return wrapper;
};

describe('PresetsView', () => {
  it('lists every preset with the module it belongs to', async () => {
    const wrapper = await mountView();
    expect(api.get).toHaveBeenCalledWith('/api/presets', undefined);
    const rows = wrapper.findAll('[data-test="presets-table"] tbody tr');
    expect(rows.map((r) => r.findAll('td')[1].text())).toEqual(['Slew', 'Clouds of sine']);
    expect(wrapper.find('[data-test="module-of-1"]').element.value).toBe('1');
    expect(wrapper.find('[data-test="module-of-2"]').element.value).toBe('2');
    expect(wrapper.find('[data-test="download-preset-2"]').attributes('href')).toBe('/api/presets/2/file');
    expect(wrapper.find('[data-test="open-module-1"]').exists()).toBe(true);
  });

  it('narrows the list by preset or module', async () => {
    const wrapper = await mountView();
    await wrapper.find('[data-test="preset-filter"]').setValue('plaits');
    expect(wrapper.findAll('[data-test="presets-table"] tbody tr')).toHaveLength(1);
    expect(wrapper.find('[data-test="preset-2"]').exists()).toBe(true);
  });

  it('says where presets come from when there are none', async () => {
    const wrapper = await mountView(pageOf({ presets: [] }));
    expect(wrapper.find('[data-test="presets-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="presets-table"]').exists()).toBe(false);
  });

  it('files a preset under another module, and goes back when that is refused', async () => {
    const wrapper = await mountView();
    api.put.mockResolvedValueOnce(preset(1, 'Slew', plaits));
    await wrapper.find('[data-test="module-of-1"]').setValue('2');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/presets/1', { module_id: 2 });
    expect(wrapper.find('[data-test="module-of-1"]').element.value).toBe('2');

    api.put.mockRejectedValueOnce(new Error('That module already keeps this preset'));
    await wrapper.find('[data-test="module-of-2"]').setValue('1');
    await flushPromises();
    expect(wrapper.find('[data-test="presets-error"]').text()).toContain('already keeps');
    expect(wrapper.find('[data-test="module-of-2"]').element.value).toBe('2');
  });

  it('still shows the module of a preset whose module left the racks', async () => {
    const gone = { id: 9, manufacturer: 'Old', name: 'Gone' };
    const wrapper = await mountView(pageOf({ presets: [preset(3, 'Relic', gone, false)] }));
    expect(wrapper.find('[data-test="module-of-3"]').text()).toContain('Old Gone (no longer racked)');
    expect(wrapper.find('[data-test="open-module-3"]').exists()).toBe(false);
  });

  it('deletes a preset once that is confirmed', async () => {
    const wrapper = await mountView(pageOf(), pageOf({ presets: [preset(2, 'Clouds of sine', plaits)] }));
    vi.spyOn(dialog, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await wrapper.find('[data-test="delete-preset-1"]').trigger('click');
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    api.delete.mockResolvedValue({ ok: true });
    await wrapper.find('[data-test="delete-preset-1"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/presets/1');
    expect(wrapper.find('[data-test="preset-1"]').exists()).toBe(false);
  });

  it('sends the ticked presets to the linked computer and follows them there', async () => {
    vi.useFakeTimers();
    const wrapper = await mountView(
      pageOf(),
      pageOf({ deliveries: [delivery()] }),
      pageOf({ deliveries: [delivery({ status: 'delivered', finished: true, result_name: 'Slew 2' })] })
    );
    expect(wrapper.find('[data-test="send-presets"]').attributes('disabled')).toBeDefined();
    await wrapper.find('[data-test="pick-1"]').setValue(true);
    api.post.mockResolvedValue([]);
    await wrapper.find('[data-test="send-presets"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/presets/send', { device_id: 7, preset_ids: [1] });
    expect(wrapper.find('[data-test="delivery-5"]').text()).toContain('Waiting for that computer');
    expect(wrapper.find('[data-test="pick-1"]').element.checked).toBe(false);

    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    expect(wrapper.find('[data-test="delivery-5"]').text()).toContain('as “Slew 2”');
    const calls = api.get.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(api.get.mock.calls.length).toBe(calls);
    wrapper.unmount();
  });

  it('ticks every preset shown at once, and withdraws a delivery', async () => {
    const wrapper = await mountView(pageOf({ deliveries: [delivery()] }));
    await wrapper.find('[data-test="pick-all"]').setValue(true);
    expect(wrapper.find('[data-test="send-presets"]').text()).toContain('Send 2 presets');
    api.post.mockResolvedValue({});
    await wrapper.find('[data-test="cancel-delivery-5"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/presets/deliveries/5/cancel');
    wrapper.unmount();
  });

  it('says how to link a computer when none is', async () => {
    const wrapper = await mountView(pageOf({ devices: [] }));
    expect(wrapper.find('[data-test="no-device"]').text()).toContain('RobotoService pair');
    expect(wrapper.find('[data-test="send-presets"]').exists()).toBe(false);
  });
});

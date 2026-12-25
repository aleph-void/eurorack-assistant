import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { testGlobal } from '../setup.js';

vi.mock('../../src/api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const push = vi.fn();
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useRouter: () => ({ push }), useRoute: () => ({ query: {}, path: '/presets/4' }) };
});

import { api } from '../../src/api.js';
import { dialog } from '../../src/dialog.js';
import PresetDetailView from '../../src/views/PresetDetailView.vue';

const device = { id: 7, name: 'Studio PC', last_seen_at: null };
const maths = { id: 1, manufacturer: 'Make Noise', name: 'Maths' };
const plaits = { id: 2, manufacturer: 'Mutable', name: 'Plaits' };
const note = (id, body, extra = {}) => ({
  id, preset_id: 4, body, created_at: '2026-01-02T10:00:00Z', updated_at: '2026-01-02T10:00:00Z', ...extra,
});
const record = (extra = {}) => ({
  id: 4, module_id: 1, name: 'Slew', file_name: 'Slew.json', sha256: 'a'.repeat(64), bytes: 2048,
  device_name: 'Studio PC', created_at: '2026-01-02T10:00:00Z', updated_at: '2026-01-02T10:00:00Z',
  module: { ...maths, racked: true },
  notes: [note(1, 'First attempt.\nToo slow.'), note(2, 'Better.')],
  modules: [maths, plaits],
  devices: [device],
  deliveries: [],
  ...extra,
});

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

// What the endpoint answers, one after the other; the last one is repeated.
const mountView = async (...given) => {
  const records = given.length ? given : [record()];
  api.get.mockImplementation(() => Promise.resolve(records.length > 1 ? records.shift() : records[0]));
  const wrapper = mount(PresetDetailView, { props: { id: '4' }, global: testGlobal() });
  await flushPromises();
  return wrapper;
};

describe('PresetDetailView', () => {
  it('shows the preset, its module and its notes in the order they were written', async () => {
    const wrapper = await mountView();
    expect(api.get).toHaveBeenCalledWith('/api/presets/4', undefined);
    expect(wrapper.find('[data-test="preset-name"]').text()).toBe('Slew');
    expect(wrapper.find('[data-test="preset-module"]').element.value).toBe('1');
    expect(wrapper.find('[data-test="preset-facts"]').text()).toContain('2.0 kB, from Studio PC');
    expect(wrapper.find('[data-test="download-preset"]').attributes('href')).toBe('/api/presets/4/file');
    expect(wrapper.find('[data-test="open-module"]').exists()).toBe(true);
    const notes = wrapper.findAll('[data-test="preset-notes"] li');
    expect(notes.map((n) => n.find('div').text())).toEqual(['First attempt.\nToo slow.', 'Better.']);
  });

  it('adds a note', async () => {
    const wrapper = await mountView(record({ notes: [] }), record({ notes: [note(3, 'Brand new.')] }));
    expect(wrapper.find('[data-test="notes-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="add-note"]').attributes('disabled')).toBeDefined();
    api.post.mockResolvedValue(note(3, 'Brand new.'));
    await wrapper.find('[data-test="note-body"]').setValue('  Brand new.  ');
    await wrapper.find('[data-test="note-form"]').trigger('submit');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/presets/4/notes', { body: 'Brand new.' });
    expect(wrapper.find('[data-test="note-3"]').text()).toContain('Brand new.');
    expect(wrapper.find('[data-test="note-body"]').element.value).toBe('');
  });

  it('keeps what was typed when a note is refused', async () => {
    const wrapper = await mountView();
    api.post.mockRejectedValue(new Error('A note can be at most 5000 characters'));
    await wrapper.find('[data-test="note-body"]').setValue('long');
    await wrapper.find('[data-test="note-form"]').trigger('submit');
    await flushPromises();
    expect(wrapper.find('[data-test="preset-error"]').text()).toContain('5000');
    expect(wrapper.find('[data-test="note-body"]').element.value).toBe('long');
  });

  it('corrects a note in place, and removes one once that is confirmed', async () => {
    const wrapper = await mountView();
    await wrapper.find('[data-test="edit-note-1"]').trigger('click');
    api.put.mockResolvedValue({});
    await wrapper.find('[data-test="edit-note-body-1"]').setValue('First attempt. Too fast.');
    await wrapper.find('[data-test="save-note-1"]').trigger('click');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/presets/4/notes/1', { body: 'First attempt. Too fast.' });
    expect(wrapper.find('[data-test="edit-note-body-1"]').exists()).toBe(false);

    vi.spyOn(dialog, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await wrapper.find('[data-test="remove-note-2"]').trigger('click');
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    api.delete.mockResolvedValue({ ok: true });
    await wrapper.find('[data-test="remove-note-2"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/presets/4/notes/2');
  });

  it('says when a note was edited', async () => {
    const wrapper = await mountView(record({ notes: [note(1, 'x', { updated_at: '2026-02-03T10:00:00Z' })] }));
    expect(wrapper.find('[data-test="note-1"]').text()).toContain('edited');
  });

  it('files the preset under another module', async () => {
    const wrapper = await mountView(record(), record({ module_id: 2, module: { ...plaits, racked: true } }));
    api.put.mockResolvedValue({});
    await wrapper.find('[data-test="preset-module"]').setValue('2');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/presets/4', { module_id: 2 });
    expect(wrapper.find('[data-test="preset-module"]').element.value).toBe('2');
  });

  it('deletes the preset and goes back to the list', async () => {
    const wrapper = await mountView();
    vi.spyOn(dialog, 'confirm').mockResolvedValue(true);
    api.delete.mockResolvedValue({ ok: true });
    await wrapper.find('[data-test="delete-preset"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/presets/4');
    expect(push).toHaveBeenCalledWith('/presets');
  });

  it('sends the preset to a linked computer and follows it there', async () => {
    vi.useFakeTimers();
    const waiting = {
      id: 5, preset_id: 4, preset_name: 'Slew', device: { ...device, revoked: false }, status: 'waiting',
      error: null, result_name: null, finished: false, created_at: '2026-01-02T10:00:00Z', delivered_at: null,
    };
    const wrapper = await mountView(
      record(),
      record({ deliveries: [waiting] }),
      record({ deliveries: [{ ...waiting, status: 'delivered', finished: true, result_name: 'Slew' }] })
    );
    api.post.mockResolvedValue([]);
    await wrapper.find('[data-test="send-preset"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/presets/send', { device_id: 7, preset_ids: [4] });
    expect(wrapper.find('[data-test="delivery-5"]').text()).toContain('Waiting for that computer');
    expect(wrapper.find('[data-test="send-preset"]').attributes('disabled')).toBeDefined();
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    expect(wrapper.find('[data-test="delivery-5"]').text()).toContain('In the RobotoRack library there');
    wrapper.unmount();
  });

  it('says so when the preset is not there', async () => {
    api.get.mockRejectedValue(new Error('Preset not found'));
    const wrapper = mount(PresetDetailView, { props: { id: '4' }, global: testGlobal() });
    await flushPromises();
    expect(wrapper.find('[data-test="preset-error"]').text()).toContain('Preset not found');
    expect(wrapper.find('[data-test="preset-name"]').exists()).toBe(false);
  });
});

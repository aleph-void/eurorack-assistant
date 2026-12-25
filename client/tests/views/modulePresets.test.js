import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { testGlobal } from '../setup.js';

vi.mock('../../src/api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useRouter: () => ({ push: vi.fn() }),
    useRoute: () => ({ query: {}, path: '/modules/1/presets' }),
  };
});

import { api } from '../../src/api.js';
import { dialog } from '../../src/dialog.js';
import ModulePresetsView from '../../src/views/ModulePresetsView.vue';
import { refreshRackModules } from '../../src/components/moduledetail/useModuleRecord.js';
import { mathsModule } from '../moduleFixtures.js';

const device = { id: 7, name: 'Studio PC', last_seen_at: null };
const preset = (id, name) => ({
  id, module_id: 1, name, file_name: `${name}.json`, sha256: 'a'.repeat(64), bytes: 2048,
  device_name: 'Studio PC', created_at: '2026-01-02T10:00:00Z', updated_at: '2026-01-02T10:00:00Z',
});
const asked = (extra = {}) => ({
  id: 3, module_id: 1, device: { ...device, revoked: false }, status: 'waiting', error: null, received: 0,
  skipped: [], finished: false, created_at: '2026-01-02T10:00:00Z', answered_at: null, ...extra,
});
const building = (extra = {}) => ({
  id: 9, rack_name: 'case', device: { ...device, revoked: false }, status: 'delivered', error: null,
  finished: false, whole: true, pending_commands: [], created_at: '2026-01-02T10:00:00Z',
  items: [{ item_id: 'rack-1-module-1', module_id: 1, state: 'running', stage: 'reading the manual', preset: null, error: null }],
  ...extra,
});
const pageOf = (extra = {}) => ({
  presets: [preset(1, 'Maths'), preset(2, 'Maths slow')],
  requests: [],
  builds: [],
  devices: [device],
  build: {
    racks: [{ id: 1, name: 'case', quantity: 1 }],
    manuals: [{ id: 11, name: 'manual', own: false }, { id: 12, name: 'my scan', own: true }],
    default_manual_id: 11,
  },
  ...extra,
});

let pages;

beforeEach(() => {
  refreshRackModules();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

// `pages` is what the presets endpoint answers, one after the other; the
// last one is repeated.
const mountView = async (...given) => {
  pages = given.length ? given : [pageOf()];
  api.get.mockImplementation((url) => {
    if (url === '/api/modules/1') return Promise.resolve(mathsModule);
    if (url === '/api/modules/1/presets') return Promise.resolve(pages.length > 1 ? pages.shift() : pages[0]);
    return Promise.resolve([]);
  });
  const wrapper = mount(ModulePresetsView, { props: { id: '1' }, global: testGlobal() });
  await flushPromises();
  return wrapper;
};

describe('ModulePresetsView', () => {
  it('lists the presets kept, each a download of its file', async () => {
    const wrapper = await mountView();
    const rows = wrapper.findAll('[data-test="presets-table"] tbody tr');
    expect(rows.map((r) => r.find('td').text())).toEqual(['Maths', 'Maths slow']);
    expect(rows[0].text()).toContain('2.0 kB');
    expect(rows[0].text()).toContain('Studio PC');
    const link = wrapper.find('[data-test="download-preset-2"]');
    expect(link.attributes('href')).toBe('/api/modules/1/presets/2/file');
    expect(link.attributes('download')).toBe('Maths slow.json');
  });

  it('says how to link a computer when none is, and offers nothing to ask of it', async () => {
    const wrapper = await mountView(pageOf({ presets: [], devices: [] }));
    expect(wrapper.find('[data-test="presets-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="no-device"]').text()).toContain('RobotoService pair');
    expect(wrapper.find('[data-test="request-presets"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="build-form"]').exists()).toBe(false);
  });

  it('deletes a preset once that is confirmed', async () => {
    const wrapper = await mountView();
    const confirm = vi.spyOn(dialog, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await wrapper.find('[data-test="delete-preset-1"]').trigger('click');
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    api.delete.mockResolvedValue({ ok: true });
    await wrapper.find('[data-test="delete-preset-1"]').trigger('click');
    await flushPromises();
    expect(confirm.mock.calls[0][0].message).toContain('Maths');
    expect(api.delete).toHaveBeenCalledWith('/api/modules/1/presets/1');
    expect(wrapper.find('[data-test="preset-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="preset-2"]').exists()).toBe(true);
  });

  it('asks the linked computer for its presets, and shows them when they arrive', async () => {
    vi.useFakeTimers();
    const wrapper = await mountView(
      pageOf({ presets: [] }),
      pageOf({ presets: [], requests: [asked()] }),
      pageOf({ presets: [preset(1, 'Maths')], requests: [asked({ status: 'done', finished: true, received: 1 })] })
    );
    api.post.mockResolvedValue(asked());
    await wrapper.find('[data-test="request-presets"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/modules/1/presets/requests', { device_id: 7 });
    expect(wrapper.find('[data-test="preset-request-3"]').text()).toContain('Waiting for that computer');
    expect(wrapper.find('[data-test="request-presets"]').attributes('disabled')).toBeDefined();

    // Nothing the page did brings them in: it asks again until they are here.
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    expect(wrapper.find('[data-test="preset-request-3"]').text()).toContain('1 preset received');
    expect(wrapper.find('[data-test="preset-1"]').exists()).toBe(true);
    const calls = api.get.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(api.get.mock.calls.length).toBe(calls);
    wrapper.unmount();
  });

  it('withdraws a request, and says what an answer left out', async () => {
    const answered = asked({
      id: 2, status: 'done', finished: true, received: 0,
      skipped: [{ name: 'Old', message: 'It was changed since it was built.' }],
    });
    const wrapper = await mountView(pageOf({ requests: [asked(), answered] }));
    expect(wrapper.find('[data-test="preset-request-2"]').text()).toContain('no presets built for this module');
    expect(wrapper.find('[data-test="preset-request-2"]').text()).toContain('Old: It was changed');
    expect(wrapper.find('[data-test="cancel-request-2"]').exists()).toBe(false);
    api.post.mockResolvedValue({});
    await wrapper.find('[data-test="cancel-request-3"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/modules/1/presets/requests/3/cancel');
    wrapper.unmount();
  });

  it('builds a preset from the manual chosen and the instructions typed', async () => {
    const wrapper = await mountView();
    // The shared manual is chosen; an own upload only when it is picked.
    expect(wrapper.find('[data-test="build-manual"]').element.value).toBe('11');
    expect(wrapper.find('[data-test="build-manual"]').text()).toContain('my scan (your upload)');
    api.post.mockResolvedValue({ id: 9 });
    await wrapper.find('[data-test="build-prompt"]').setValue(' only channel 1 ');
    await wrapper.find('[data-test="build-form"]').trigger('submit');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/modules/1/presets/builds', {
      device_id: 7,
      submission_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      manual_id: 11,
      prompt: 'only channel 1',
    });
    expect(wrapper.find('[data-test="build-prompt"]').element.value).toBe('');
  });

  it('sends a failed build again under the same id, and needs something to build from', async () => {
    const wrapper = await mountView();
    // "None" is the first choice.
    const manual = wrapper.find('[data-test="build-manual"]');
    manual.element.selectedIndex = 0;
    await manual.trigger('change');
    expect(wrapper.find('[data-test="build-preset"]').attributes('disabled')).toBeDefined();
    await wrapper.find('[data-test="build-prompt"]').setValue('a slew limiter');
    api.post.mockRejectedValueOnce(new Error('Request failed (502)')).mockResolvedValueOnce({ id: 9 });
    await wrapper.find('[data-test="build-form"]').trigger('submit');
    await flushPromises();
    expect(wrapper.find('[data-test="presets-error"]').text()).toContain('502');
    await wrapper.find('[data-test="build-form"]').trigger('submit');
    await flushPromises();
    const [first, second] = api.post.mock.calls.map(([, body]) => body);
    expect(second.submission_id).toBe(first.submission_id);
    expect(second.manual_id).toBe(null);
  });

  it('follows a build, and cancels one that is this module\'s alone', async () => {
    const rackBatch = building({ id: 8, whole: false, rack_name: 'big case' });
    const wrapper = await mountView(pageOf({ builds: [building(), rackBatch] }));
    expect(wrapper.find('[data-test="preset-build-9"]').text()).toContain('Building: reading the manual');
    expect(wrapper.find('[data-test="preset-build-8"]').text()).toContain('with the rest of big case');
    expect(wrapper.find('[data-test="cancel-build-8"]').exists()).toBe(false);
    api.post.mockResolvedValue({});
    await wrapper.find('[data-test="cancel-build-9"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/roboto/batches/9/cancel');
    wrapper.unmount();
  });

  it('names the preset a finished build made', async () => {
    const done = building({
      finished: true,
      items: [{ item_id: 'x', module_id: 1, state: 'succeeded', stage: null, preset: 'Maths', error: null }],
    });
    const wrapper = await mountView(pageOf({ builds: [done] }));
    expect(wrapper.find('[data-test="preset-build-9"]').text()).toContain('Built “Maths”');
    expect(wrapper.find('[data-test="cancel-build-9"]').exists()).toBe(false);
  });
});

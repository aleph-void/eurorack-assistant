import { describe, it, expect, vi, beforeEach } from 'vitest';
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
    useRoute: () => ({ query: {}, path: '/modules/1/firmware' }),
  };
});

import { api } from '../../src/api.js';
import { dialog } from '../../src/dialog.js';
import ModuleFirmwareView from '../../src/views/ModuleFirmwareView.vue';
import { refreshRackModules } from '../../src/components/moduledetail/useModuleRecord.js';
import { mathsModule } from '../moduleFixtures.js';

const history = [
  { id: 2, version: '1.2', installed_on: '2025-05-02', notes: 'new curve mode', created_at: '2025-05-02T10:00:00Z' },
  { id: 1, version: '1.0', installed_on: '2024-01-10', notes: null, created_at: '2024-01-10T10:00:00Z' },
];

beforeEach(() => {
  refreshRackModules();
  vi.clearAllMocks();
});

const mountView = async (firmware = history) => {
  api.get.mockImplementation((url) =>
    url === '/api/modules/1' ? Promise.resolve({ ...mathsModule, firmware }) : Promise.resolve([])
  );
  const wrapper = mount(ModuleFirmwareView, { props: { id: '1' }, global: testGlobal() });
  await flushPromises();
  return wrapper;
};

describe('ModuleFirmwareView', () => {
  it('shows the current version and the history, newest first', async () => {
    const wrapper = await mountView();
    expect(wrapper.find('[data-test="firmware-current"]').text()).toContain('1.2');
    expect(wrapper.find('[data-test="firmware-current"]').text()).toContain('2025-05-02');
    const rows = wrapper.findAll('[data-test="firmware-history"] tbody tr');
    expect(rows.map((r) => r.find('td').text())).toEqual(['1.2current', '1.0']);
    expect(wrapper.find('[data-test="firmware-2"]').text()).toContain('new curve mode');
    // The header names the running version on every module page.
    expect(wrapper.find('[data-test="module-firmware"]').text()).toContain('firmware 1.2');
  });

  it('says when nothing is recorded', async () => {
    const wrapper = await mountView([]);
    expect(wrapper.find('[data-test="firmware-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="firmware-history"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="module-firmware"]').exists()).toBe(false);
  });

  it('records a new version and reloads', async () => {
    const wrapper = await mountView();
    api.post.mockResolvedValue({ id: 3 });
    await wrapper.find('[data-test="firmware-version"]').setValue(' 1.3 ');
    await wrapper.find('[data-test="firmware-installed"]').setValue('2025-11-20');
    await wrapper.find('[data-test="firmware-notes"]').setValue('bug fixes');
    await wrapper.find('[data-test="firmware-form"]').trigger('submit');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/modules/1/firmware', {
      version: '1.3',
      installed_on: '2025-11-20',
      notes: 'bug fixes',
    });
    // Read back after the write.
    expect(api.get.mock.calls.filter(([url]) => url === '/api/modules/1')).toHaveLength(2);
  });

  it('corrects an entry in place', async () => {
    const wrapper = await mountView();
    api.put.mockResolvedValue({});
    await wrapper.find('[data-test="edit-firmware-1"]').trigger('click');
    await wrapper.find('[data-test="edit-firmware-version-1"]').setValue('1.0.1');
    await wrapper.find('[data-test="save-firmware-1"]').trigger('click');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/modules/1/firmware/1', {
      version: '1.0.1',
      installed_on: '2024-01-10',
      notes: '',
    });
  });

  it('removes an entry only once confirmed', async () => {
    const wrapper = await mountView();
    const confirm = vi.spyOn(dialog, 'confirm').mockResolvedValue(false);
    await wrapper.find('[data-test="remove-firmware-1"]').trigger('click');
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    api.delete.mockResolvedValue({ ok: true });
    await wrapper.find('[data-test="remove-firmware-1"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/modules/1/firmware/1');
  });
});

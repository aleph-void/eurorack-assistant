import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { connectScope, openPanels, testGlobal } from './setup.js';

vi.mock('../src/api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const route = { query: {} };
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useRouter: () => ({ push: vi.fn() }), useRoute: () => route };
});

import { api } from '../src/api.js';
import { dialog } from '../src/dialog.js';
import LinkDeviceView from '../src/views/LinkDeviceView.vue';
import DevicesView from '../src/views/DevicesView.vue';
import ScopePanel from '../src/components/ScopePanel.vue';
import PatchNotesPanel from '../src/components/PatchNotesPanel.vue';
import { useDevicesStore } from '../src/stores/devices.js';

const CONNECTION = {
  id: 3,
  token_id: 1,
  name: 'Bench scope',
  audio_device: { id: 'wasapi:es9', name: 'ES-9', channel_count: 2, sample_rate: 48000 },
  channels: [
    { index: 0, name: 'CH 1', signal_type: 'audio' },
    { index: 1, name: 'CH 2', signal_type: 'cv' },
  ],
};

const CHANNELS = [
  {
    id: 1,
    channel_index: 0,
    component_name: 'Input 1',
    label: 'Input 1 (unpatched)',
    signal_type: 'audio',
    source: 'auto',
  },
  {
    id: 2,
    channel_index: 1,
    component_name: 'Input 2',
    label: 'Make Noise Maths — EOR',
    signal_type: 'cv',
    source: 'auto',
  },
];

const PATCH_MODULES = [
  {
    id: 11,
    module_id: 101,
    manufacturer: 'Expert Sleepers',
    module_name: 'ES-9',
    components: [
      { id: 1, type: 'input_jack', name: 'Input 1' },
      { id: 2, type: 'input_jack', name: 'Input 2' },
      { id: 3, type: 'knob', name: 'Gain' },
    ],
  },
  {
    id: 12,
    module_id: 102,
    manufacturer: 'Make Noise',
    module_name: 'Maths',
    components: [{ id: 4, type: 'output_jack', name: 'EOR' }],
  },
  // An instance whose module record is gone: still in the patch, but not a
  // module a clip could be attached to.
  {
    id: 13,
    module_id: null,
    manufacturer: 'Bygone',
    module_name: 'Gone',
    components: [],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  route.query = {};
});

describe('LinkDeviceView', () => {
  it('looks up a code from the query string and approves it', async () => {
    route.query = { code: 'WDJB-MJHT' };
    api.get.mockResolvedValue({
      user_code: 'WDJB-MJHT',
      client_id: 'cvosc',
      client_name: 'CVOsc oscilloscope',
      device_name: 'CVOsc on STUDIO-PC',
      scopes: 'oscilloscope',
    });
    api.post.mockResolvedValue({ ok: true });

    const wrapper = mount(LinkDeviceView, { global: testGlobal() });
    await flushPromises();
    await openPanels(wrapper);
    expect(api.get).toHaveBeenCalledWith('/api/devices/authorizations/WDJB-MJHT');
    expect(wrapper.find('[data-test="pending"]').text()).toContain('CVOsc oscilloscope');
    expect(wrapper.find('[data-test="grant"]').text()).toContain('waveform captures');

    await wrapper.find('[data-test="device-name"]').setValue('Bench scope');
    await wrapper.find('[data-test="approve"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/devices/authorizations/WDJB-MJHT/approve', {
      name: 'Bench scope',
    });
    expect(wrapper.find('[data-test="done"]').text()).toContain('Approved');
  });

  it('says what approving RobotoService allows', async () => {
    route.query = { code: 'WDJB-MJHT' };
    api.get.mockResolvedValue({
      user_code: 'WDJB-MJHT',
      client_id: 'robotoservice',
      client_name: 'RobotoService (rack builds)',
      device_name: 'Studio PC',
      scopes: 'roboto-builds',
    });
    const wrapper = mount(LinkDeviceView, { global: testGlobal() });
    await flushPromises();
    expect(wrapper.findAll('[data-test="grant"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="grant"]').text()).toContain('rack builds you confirm');
  });

  it('shows why an unknown code did not work', async () => {
    api.get.mockRejectedValue(new Error('That code is not valid or has expired'));
    const wrapper = mount(LinkDeviceView, { global: testGlobal() });
    await wrapper.find('[data-test="code-input"]').setValue('AAAA-BBBB');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    await openPanels(wrapper);
    expect(wrapper.find('[data-test="error"]').text()).toContain('not valid');
    expect(wrapper.find('[data-test="pending"]').exists()).toBe(false);
  });
});

describe('DevicesView', () => {
  it('lists linked devices with what they are reading, and revokes one', async () => {
    api.get.mockResolvedValue([
      {
        id: 1,
        name: 'Bench scope',
        client_id: 'cvosc',
        created_at: '2026-08-12T10:00:00Z',
        connections: [CONNECTION],
      },
    ]);
    api.delete.mockResolvedValue({ ok: true });
    vi.spyOn(dialog, 'confirm').mockResolvedValue(true);

    const wrapper = mount(DevicesView, { global: testGlobal() });
    await flushPromises();
    await openPanels(wrapper);
    const panel = wrapper.find('[data-test="device-1"]');
    expect(panel.text()).toContain('Bench scope');
    expect(panel.text()).toContain('ES-9');
    expect(panel.find('[data-test="connected"]').exists()).toBe(true);

    await wrapper.find('[data-test="revoke-1"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/devices/1');
    expect(wrapper.find('[data-test="device-1"]').exists()).toBe(false);
  });

  it('does not call a program that only polls offline', async () => {
    api.get.mockResolvedValue([
      {
        id: 2,
        name: 'Studio PC',
        client_id: 'robotoservice',
        scopes: 'roboto-builds',
        created_at: '2026-08-12T10:00:00Z',
        last_seen_at: '2026-08-12T11:00:00Z',
        connections: [],
      },
    ]);
    const wrapper = mount(DevicesView, { global: testGlobal() });
    await flushPromises();
    const panel = wrapper.find('[data-test="device-2"]');
    expect(panel.find('[data-test="polls"]').exists()).toBe(true);
    expect(panel.text()).not.toContain('offline');
    expect(panel.text()).toContain('last seen');
  });
});

describe('ScopePanel', () => {
  // The scope has to be on the line BEFORE the panel is mounted: the panel
  // reads the device list as it mounts, and that answer replaces whatever a
  // test set afterwards.
  const mountPanel = (connections) => {
    const global_ = testGlobal();
    if (connections) connectScope(connections);
    return mount(ScopePanel, { props: { patchId: '7', modules: PATCH_MODULES }, global: global_ });
  };

  it('says nothing is connected when no scope is on the line', async () => {
    api.get.mockResolvedValue([]);
    const wrapper = mountPanel();
    await flushPromises();
    await openPanels(wrapper);
    expect(wrapper.find('[data-test="scope-disconnected"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="scope-automap"]').attributes('disabled')).toBeDefined();
  });

  // The live feed announces a scope CONNECTING; one that was already on the
  // line when the patch page was opened announces nothing, so the panel reads
  // the device list itself.
  it('finds a scope that connected before the page was opened', async () => {
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/api/scope')) return { patch_id: 7, channels: [], devices: [] };
      if (path === '/api/devices') return [{ id: 1, name: 'CVOsc', connections: [CONNECTION] }];
      return [];
    });

    const wrapper = mountPanel();
    await flushPromises();
    await openPanels(wrapper);

    expect(wrapper.find('[data-test="scope-disconnected"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="scope-automap"]').attributes('disabled')).toBeUndefined();
  });

  it('maps channels automatically and shows what each pane is watching', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: [], devices: [] } : []
    );
    api.post.mockResolvedValue({
      matched_by: 'device_name',
      interface: { manufacturer: 'Expert Sleepers', module_name: 'ES-9' },
      labels_pushed: true,
      channels: CHANNELS,
    });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="scope-automap"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/scope/patches/7/automap', { connection_id: 3 });
    expect(wrapper.find('[data-test="scope-channel-1"]').text()).toContain(
      'Make Noise Maths — EOR'
    );
    expect(wrapper.find('[data-test="scope-status"]').text()).toContain('pushed the names');
  });

  it('maps one channel by hand, offering only jacks', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.put.mockResolvedValue({ ...CHANNELS[0], component_name: 'Input 2', source: 'manual' });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="scope-override-module-0"]').setValue(11);
    const jacks = wrapper.find('[data-test="scope-override-jack-0"]').findAll('option');
    // The knob is not something a scope can watch.
    expect(jacks.map((o) => o.text())).toEqual(['Jack…', 'Input 1', 'Input 2']);

    await wrapper.find('[data-test="scope-override-jack-0"]').setValue(2);
    await wrapper.find('[data-test="scope-override-save-0"]').trigger('click');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/scope/patches/7/channels/0', {
      patch_module_id: 11,
      component_id: 2,
    });
    expect(wrapper.find('[data-test="scope-channel-0"]').text()).toContain('manual');
  });

  it('captures a waveform and renders it with its readings', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockResolvedValue({
      id: 5,
      title: 'Krell gate',
      image_hash: 'abc',
      captured_at: '2026-08-12T18:00:00Z',
      device_name: 'Bench scope',
      channels: [
        {
          id: 1,
          channel_index: 1,
          label: 'Make Noise Maths — EOR',
          signal_type: 'cv',
          source_description: 'patched from Make Noise Maths EOR',
          voltage: 1.75,
          note_name: 'A2',
          cents: 0,
        },
      ],
    });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="capture-title"]').setValue('Krell gate');
    await wrapper.find('[data-test="scope-capture"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/scope/patches/7/captures', {
      connection_id: 3,
      title: 'Krell gate',
      channels: [0, 1],
    });
    const capture = wrapper.find('[data-test="capture-5"]');
    expect(capture.find('[data-test="capture-image-5"]').attributes('src')).toBe(
      '/api/captures/5/image'
    );
    expect(capture.text()).toContain('A2 +0¢');
    expect(capture.text()).toContain('1.750 V');
    expect(wrapper.emitted('captured')).toBeTruthy();
  });

  it('captures only the channels that are ticked', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockResolvedValue({ id: 6, captured_at: '2026-08-12T18:00:00Z', channels: [] });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    // Every channel starts ticked, and each is named by what it is watching.
    expect(wrapper.find('[data-test="capture-channels"]').text()).toContain(
      'Make Noise Maths — EOR'
    );
    await wrapper.find('[data-test="capture-channel-0"]').setValue(false);
    await wrapper.find('[data-test="scope-capture"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/scope/patches/7/captures', {
      connection_id: 3,
      title: undefined,
      channels: [1],
    });
  });

  it('will not capture with every channel unticked', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="capture-channels-all"]').trigger('click');
    await wrapper.find('[data-test="scope-capture"]').trigger('click');
    await flushPromises();
    expect(api.post).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="scope-error"]').text()).toContain('at least one channel');
  });

  it('surfaces a device that did not answer', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockRejectedValue(new Error('device did not answer capture within 30000ms'));

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);
    await wrapper.find('[data-test="scope-capture"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="scope-error"]').text()).toContain('did not answer');
  });

  it('records a clip of the ticked panes and says whose Videos page it landed on', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockResolvedValue({
      id: 9,
      module_id: 102,
      title: null,
      captured_at: '2026-08-12T18:00:00Z',
      device_name: 'Bench scope',
      duration_seconds: 10,
      video_format: 'webm',
      channels: [],
    });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="capture-channel-0"]').setValue(false);
    await wrapper.find('[data-test="scope-record"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/scope/patches/7/clips', {
      connection_id: 3,
      channels: [1],
      duration_seconds: 10,
      display_mode: 'panes',
      module_id: undefined,
      title: undefined,
    });
    const clip = wrapper.find('[data-test="clip-9"]');
    expect(clip.find('[data-test="clip-video-9"]').attributes('src')).toBe('/api/clips/9/video');
    expect(clip.text()).toContain('10s');
    // The clip landed on the Maths, and the status says so by name.
    expect(wrapper.find('[data-test="scope-status"]').text()).toContain('Make Noise Maths');
  });

  it('records onto a chosen module for a chosen duration', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockResolvedValue({
      id: 10,
      module_id: 101,
      captured_at: '2026-08-12T18:00:00Z',
      duration_seconds: 5,
      channels: [],
    });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="clip-duration"]').setValue('5');
    await wrapper.find('[data-test="clip-module"]').setValue(101);
    await wrapper.find('[data-test="clip-title"]').setValue('EOR rising');
    await wrapper.find('[data-test="scope-record"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/scope/patches/7/clips', {
      connection_id: 3,
      channels: [0, 1],
      duration_seconds: 5,
      display_mode: 'panes',
      module_id: 101,
      title: 'EOR rising',
    });
  });

  it('will not record with every channel unticked', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="capture-channels-all"]').trigger('click');
    await wrapper.find('[data-test="scope-record"]').trigger('click');
    await flushPromises();
    expect(api.post).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="scope-error"]').text()).toContain('at least one channel');
  });

  it('records whatever the scope has when no channels are known, without inventing a duration', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: [], devices: [] } : []
    );
    api.post.mockResolvedValue({
      id: 11,
      // A module this patch has no instance of, so the status cannot name it.
      module_id: 999,
      captured_at: '2026-08-12T18:00:00Z',
      duration_seconds: 10,
      channels: [],
    });

    const wrapper = mountPanel([
      { ...CONNECTION, audio_device: { ...CONNECTION.audio_device, channel_count: 0 }, channels: [] },
    ]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="clip-duration"]').setValue('');
    await wrapper.find('[data-test="scope-record"]').trigger('click');
    await flushPromises();
    // With nothing to tick, the server picks the panes; an emptied duration
    // field is left to the server's default the same way.
    expect(api.post).toHaveBeenCalledWith('/api/scope/patches/7/clips', {
      connection_id: 3,
      channels: undefined,
      duration_seconds: undefined,
      display_mode: 'panes',
      module_id: undefined,
      title: undefined,
    });
    expect(wrapper.find('[data-test="scope-status"]').text()).toContain(
      'the module’s Videos page'
    );
  });

  it('surfaces a recording the device refused', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockRejectedValue(new Error('a recording is already in progress'));

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);
    await wrapper.find('[data-test="scope-record"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="scope-error"]').text()).toContain('already in progress');
  });

  it('keeps a clip when the delete is declined, and shows why one failed', async () => {
    const confirm = vi.spyOn(dialog, 'confirm').mockResolvedValue(false);
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/clips')
        ? [
            {
              id: 4,
              module_id: 102,
              title: 'EOR rising',
              captured_at: '2026-08-12T18:00:00Z',
              duration_seconds: 10,
              channels: [],
            },
          ]
        : path.startsWith('/api/scope')
          ? { patch_id: 7, channels: [], devices: [] }
          : []
    );
    api.delete.mockRejectedValue(new Error('Clip not found'));

    const wrapper = mountPanel();
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="clip-delete-4"]').trigger('click');
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="clip-4"]').exists()).toBe(true);

    confirm.mockResolvedValue(true);
    await wrapper.find('[data-test="clip-delete-4"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="clip-4"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="scope-error"]').text()).toContain('Clip not found');
  });

  it('records the panes overlaid on one grid when the mode says so', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockResolvedValue({
      id: 11,
      module_id: 102,
      captured_at: '2026-08-12T18:00:00Z',
      duration_seconds: 10,
      display_mode: 'overlay',
      channels: [],
    });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="clip-mode"]').setValue('overlay');
    await wrapper.find('[data-test="scope-record"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/scope/patches/7/clips', {
      connection_id: 3,
      channels: [0, 1],
      duration_seconds: 10,
      display_mode: 'overlay',
      module_id: undefined,
      title: undefined,
    });
    // The clip says which it is: a video of one grid is not a video of panes.
    expect(wrapper.find('[data-test="clip-mode-11"]').text()).toContain('overlaid');
  });

  it('offers panes only to a scope that cannot overlay, whatever was chosen', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    api.post.mockResolvedValue({ id: 12, module_id: 102, captured_at: '2026-08-12T18:00:00Z' });

    const wrapper = mountPanel([CONNECTION]);
    await flushPromises();
    await openPanels(wrapper);
    await wrapper.find('[data-test="clip-mode"]').setValue('overlay');

    // A scope that lists its capabilities without 'overlay' takes the option
    // away — and with it the mode chosen for the last one, or the record
    // would be refused with nothing on screen to explain it.
    useDevicesStore().connections = [
      { ...CONNECTION, id: 4, capabilities: ['capture', 'record'] },
    ];
    await flushPromises();
    expect(wrapper.find('[data-test="clip-mode"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-test="clip-overlay-unsupported"]').exists()).toBe(true);

    await wrapper.find('[data-test="scope-record"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith(
      '/api/scope/patches/7/clips',
      expect.objectContaining({ display_mode: 'panes' })
    );
  });

  it('hides the record controls from a scope that cannot record', async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: CHANNELS, devices: [] } : []
    );
    const wrapper = mountPanel([{ ...CONNECTION, capabilities: ['capture', 'tuner'] }]);
    await flushPromises();
    await openPanels(wrapper);
    expect(wrapper.find('[data-test="clip-unsupported"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="scope-record"]').exists()).toBe(false);
  });

  it('deletes a clip once the user confirms', async () => {
    vi.spyOn(dialog, 'confirm').mockResolvedValue(true);
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/clips')
        ? [
            {
              id: 4,
              module_id: 102,
              title: 'EOR rising',
              captured_at: '2026-08-12T18:00:00Z',
              duration_seconds: 10,
              channels: [],
            },
          ]
        : path.startsWith('/api/scope')
          ? { patch_id: 7, channels: [], devices: [] }
          : []
    );
    api.delete.mockResolvedValue({ ok: true });

    const wrapper = mountPanel();
    await flushPromises();
    await openPanels(wrapper);
    expect(wrapper.find('[data-test="clip-4"]').exists()).toBe(true);

    await wrapper.find('[data-test="clip-delete-4"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/clips/4');
    expect(wrapper.find('[data-test="clip-4"]').exists()).toBe(false);
  });

  const CAPTURE = {
    id: 8,
    title: 'Krell gate',
    caption: 'before tuning',
    captured_at: '2026-08-12T18:00:00Z',
    device_name: 'Bench scope',
    image_hash: null,
    channels: [],
  };

  const mountWithCapture = async () => {
    api.get.mockImplementation(async (path) =>
      path.startsWith('/api/scope') ? { patch_id: 7, channels: [], devices: [] } : [CAPTURE]
    );
    const wrapper = mountPanel();
    await flushPromises();
    await openPanels(wrapper);
    return wrapper;
  };

  it('saves a caption on a capture', async () => {
    api.put.mockResolvedValue({ ...CAPTURE, caption: 'after tuning' });
    const wrapper = await mountWithCapture();

    await wrapper.find('[data-test="capture-caption-8"]').setValue('after tuning');
    await wrapper.find('[data-test="capture-save-8"]').trigger('click');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/captures/8', { caption: 'after tuning' });
    expect(wrapper.find('[data-test="scope-error"]').exists()).toBe(false);
  });

  it('shows why a caption could not be saved', async () => {
    api.put.mockRejectedValue(new Error('capture belongs to someone else'));
    const wrapper = await mountWithCapture();

    await wrapper.find('[data-test="capture-caption-8"]').setValue('after tuning');
    await wrapper.find('[data-test="capture-save-8"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="scope-error"]').text()).toContain('someone else');
  });

  it('deletes a capture once the user confirms', async () => {
    const confirm = vi.spyOn(dialog, 'confirm').mockResolvedValue(true);
    api.delete.mockResolvedValue({ ok: true });
    const wrapper = await mountWithCapture();
    expect(wrapper.find('[data-test="capture-8"]').exists()).toBe(true);

    await wrapper.find('[data-test="capture-delete-8"]').trigger('click');
    await flushPromises();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete capture' }));
    expect(api.delete).toHaveBeenCalledWith('/api/captures/8');
    expect(wrapper.find('[data-test="capture-8"]').exists()).toBe(false);
    // The notes panel is told its list changed.
    expect(wrapper.emitted('captured')).toBeTruthy();
  });

  it('keeps the capture when the confirm is declined', async () => {
    vi.spyOn(dialog, 'confirm').mockResolvedValue(false);
    const wrapper = await mountWithCapture();

    await wrapper.find('[data-test="capture-delete-8"]').trigger('click');
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="capture-8"]').exists()).toBe(true);
  });

  it('shows why a capture could not be deleted', async () => {
    vi.spyOn(dialog, 'confirm').mockResolvedValue(true);
    api.delete.mockRejectedValue(new Error('capture is attached to a question'));
    const wrapper = await mountWithCapture();

    await wrapper.find('[data-test="capture-delete-8"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="scope-error"]').text()).toContain('attached to a question');
    expect(wrapper.find('[data-test="capture-8"]').exists()).toBe(true);
  });
});

describe('PatchNotesPanel', () => {
  it('lists patch notes with their captures and adds a new one', async () => {
    api.get.mockResolvedValue([
      {
        id: 4,
        title: 'Waveform — Krell',
        body: '| Channel | Signal | Reading |',
        captures: [{ id: 5, image_hash: 'abc', title: 'Krell gate' }],
        modules: [],
      },
    ]);
    api.post.mockResolvedValue({ id: 6 });

    const wrapper = mount(PatchNotesPanel, { props: { patchId: '7' }, global: testGlobal() });
    await flushPromises();
    await openPanels(wrapper);
    expect(api.get).toHaveBeenCalledWith('/api/notes?patch_id=7');
    expect(wrapper.find('[data-test="patch-note-4"]').text()).toContain('Waveform — Krell');
    expect(wrapper.find('[data-test="patch-note-capture-5"]').attributes('src')).toBe(
      '/api/captures/5/image'
    );

    await wrapper.find('[data-test="patch-note-body"]').setValue('Try a longer rise');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/notes', {
      title: undefined,
      body: 'Try a longer rise',
      patch_ids: [7],
    });
  });

  it('detaches a note without deleting it', async () => {
    api.get.mockResolvedValue([{ id: 4, title: 'Bench log', body: 'x', captures: [], modules: [] }]);
    api.post.mockResolvedValue({ ok: true });
    const wrapper = mount(PatchNotesPanel, { props: { patchId: '7' }, global: testGlobal() });
    await flushPromises();
    await openPanels(wrapper);

    await wrapper.find('[data-test="patch-note-detach-4"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/notes/4/detach', { patch_id: 7 });
    expect(wrapper.find('[data-test="patch-note-4"]').exists()).toBe(false);
  });
});

describe('devices store', () => {
  it('tracks connect, state and disconnect events', () => {
    testGlobal();
    const devices = useDevicesStore();
    devices.applyEvent({ kind: 'device', event: 'connected', device: { id: 1, name: 'a' } });
    expect(devices.connectionCount).toBe(1);

    devices.applyEvent({
      kind: 'device',
      event: 'state',
      device: { id: 1, name: 'a', channels: [{ index: 0 }] },
    });
    expect(devices.connectionCount).toBe(1);
    expect(devices.current.channels).toHaveLength(1);

    devices.applyEvent({ kind: 'job', event: 'progress', job: { id: 9 } });
    expect(devices.connectionCount).toBe(1);

    devices.applyEvent({ kind: 'device', event: 'disconnected', device: { id: 1 } });
    expect(devices.connectionCount).toBe(0);
    expect(devices.current).toBeNull();
  });

  it('reads the list once a session, and again whenever the feed comes up', async () => {
    testGlobal();
    const devices = useDevicesStore();
    api.get.mockResolvedValue([{ id: 1, connections: [{ id: 'conn-1', name: 'CVOsc' }] }]);

    await devices.ensureLoaded();
    expect(devices.connectionCount).toBe(1);
    expect(api.get).toHaveBeenCalledWith('/api/devices', { quiet: true });

    // Already read: a second page asking costs nothing.
    await devices.ensureLoaded();
    expect(api.get).toHaveBeenCalledTimes(1);

    // A socket that has just come up may have missed a disconnect.
    api.get.mockResolvedValue([{ id: 1, connections: [] }]);
    await devices.reload();
    expect(devices.connectionCount).toBe(0);
  });

  it('leaves the page saying what it knows when the list cannot be read', async () => {
    testGlobal();
    const devices = useDevicesStore();
    api.get.mockRejectedValue(new Error('offline'));

    await expect(devices.ensureLoaded()).resolves.toEqual([]);
    expect(devices.loaded).toBe(false);
    expect(devices.connectionCount).toBe(0);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { testGlobal, openRackRows } from '../setup.js';
import { clearToasts, toastState } from '../../src/toast.js';

vi.mock('../../src/api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const routerPush = vi.fn();
let currentRouteQuery = {};
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useRouter: () => ({ push: routerPush }),
    useRoute: () => ({ query: currentRouteQuery }),
  };
});

import { api } from '../../src/api.js';
import { dialog } from '../../src/dialog.js';
import RacksView from '../../src/views/RacksView.vue';

beforeEach(() => {
  vi.clearAllMocks();
  clearToasts();
  currentRouteQuery = {};
});

describe('RacksView', () => {
  const racksResponse = [
    { id: 1, name: 'main rack', module_count: 3, system_id: 7 },
    { id: 2, name: 'travel case', module_count: 1, system_id: null },
  ];
  const systemsResponse = [
    { id: 7, name: 'studio', rack_count: 1, module_count: 3 },
    { id: 8, name: 'live rig', rack_count: 0, module_count: 0 },
  ];

  // The view loads racks and systems together; a bare mockResolvedValue would
  // hand the rack list back for both.
  function mockLists(racks = racksResponse) {
    api.get.mockImplementation((path) =>
      Promise.resolve(path === '/api/systems' ? systemsResponse : racks)
    );
  }

  it('lists racks with module counts and creates a new one', async () => {
    mockLists();
    api.post.mockResolvedValue({ id: 3, name: 'studio', module_count: 0 });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    expect(wrapper.find('[data-test="rack-1"]').text()).toContain('main rack');
    expect(wrapper.find('[data-test="rack-1"]').text()).toContain('3');
    expect(wrapper.find('[data-test="rack-2"]').text()).toContain('travel case');

    await wrapper.find('[data-test="new-rack"]').setValue('studio');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/racks', { name: 'studio' });
  });

  // Each rack says how much of its rails is used, and the page adds them up.
  it('shows each rack s used HP against its capacity, and the total of all racks', async () => {
    const hp = (capacity, placed, inventory) => ({
      capacity_hp: capacity,
      placed_hp: placed,
      free_hp: capacity - placed,
      inventory_hp: inventory,
      unplaced_hp: inventory - placed,
      unknown_hp: 0,
    });
    mockLists([
      { ...racksResponse[0], hp: hp(104, 60, 72) },
      { ...racksResponse[1], hp: hp(42, 50, 50) },
    ]);
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    const main = wrapper.find('[data-test="hp-1"]');
    expect(main.text()).toContain('60 / 104 HP used');
    expect(main.text()).toContain('44 HP free');
    expect(main.text()).toContain('12 HP not yet placed');
    const travel = wrapper.find('[data-test="hp-2"]');
    expect(travel.text()).toContain('8 HP over');
    expect(travel.find('.hp-gauge').classes()).toContain('over');
    expect(wrapper.find('[data-test="all-racks-hp"]').text()).toContain('110 / 146 HP used');
  });

  // Asking about a rack opens from its row too: the panel lists the rack's
  // own questions and asks the next one with the rack as its scope.
  it('opens a rack s questions from its row and asks with the rack in scope', async () => {
    api.get.mockImplementation((path) =>
      Promise.resolve(
        path === '/api/systems' ? systemsResponse : path.startsWith('/api/questions') ? [] : racksResponse
      )
    );
    api.post.mockResolvedValue({ id: 9 });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    expect(wrapper.find('[data-test="rack-questions"]').exists()).toBe(false);

    await wrapper.find('[data-test="questions-1"]').trigger('click');
    await flushPromises();
    const panel = wrapper.find('[data-test="rack-questions"]');
    expect(panel.text()).toContain('main rack');
    expect(api.get).toHaveBeenCalledWith('/api/questions?rack_id=1');

    await panel.find('[data-test="ask-prompt"]').setValue('What is this case missing?');
    await panel.find('form').trigger('submit');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/questions', {
      prompt: 'What is this case missing?',
      rack_ids: [1],
    });

    await wrapper.find('[data-test="questions-1"]').trigger('click');
    expect(wrapper.find('[data-test="rack-questions"]').exists()).toBe(false);
  });

  // A rack has no page of its own, so the links it keeps open from its row.
  it('opens a rack s links from its row and closes them again', async () => {
    mockLists();
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    expect(wrapper.find('[data-test="rack-links"]').exists()).toBe(false);

    await wrapper.find('[data-test="links-1"]').trigger('click');
    await flushPromises();
    const panel = wrapper.find('[data-test="rack-links"]');
    expect(panel.text()).toContain('main rack');
    expect(api.get).toHaveBeenCalledWith('/api/links?rack_id=1');

    await wrapper.find('[data-test="links-1"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="rack-links"]').exists()).toBe(false);
  });

  it('marks the modules sound leaves a rack at, from the rack row, with the jacks in use if any', async () => {
    api.get.mockImplementation((path) => {
      if (path === '/api/systems') return Promise.resolve(systemsResponse);
      if (path === '/api/racks') return Promise.resolve(racksResponse);
      if (path === '/api/racks/2') {
        return Promise.resolve({
          id: 2,
          name: 'travel case',
          modules: [
            { id: 3, manufacturer: 'Intellijel', name: 'Outs' },
            { id: 4, manufacturer: 'Make Noise', name: 'Maths' },
          ],
          rows: [],
          outputs: [
            { id: 9, rack_id: 2, module_id: 3, manufacturer: 'Intellijel', module_name: 'Outs', jacks: [{ component_id: 31, component_name: 'L', component_type: 'input_jack' }] },
          ],
        });
      }
      if (path === '/api/modules/3' || path === '/api/modules/4') {
        return Promise.resolve({
          components: [
            { id: 31, type: 'input_jack', name: 'L' },
            { id: 32, type: 'input_jack', name: 'R' },
            { id: 33, type: 'knob', name: 'Level' },
            { id: 34, type: 'input_jack', name: 'Expander', port_kind: 'ribbon' },
            { id: 35, type: 'output_jack', name: 'Phones' },
            { id: 36, type: 'bidirectional_jack', name: 'Link' },
          ],
        });
      }
      return Promise.resolve({});
    });
    const outs = { id: 9, rack_id: 2, module_id: 3, manufacturer: 'Intellijel', module_name: 'Outs', jacks: [] };
    const maths = { id: 10, rack_id: 2, module_id: 4, manufacturer: 'Make Noise', module_name: 'Maths', jacks: [] };
    api.post.mockResolvedValue({ outputs: [{ ...outs, jacks: [{ component_id: 31, component_name: 'L' }] }, maths] });
    api.put.mockResolvedValue({
      outputs: [{ ...outs, jacks: [{ component_id: 31, component_name: 'L' }, { component_id: 32, component_name: 'R' }] }, maths],
    });
    api.delete.mockResolvedValue({ outputs: [] });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    expect(wrapper.find('[data-test="rack-outputs"]').exists()).toBe(false);

    await wrapper.find('[data-test="outputs-2"]').trigger('click');
    await flushPromises();
    const panel = wrapper.find('[data-test="rack-outputs"]');
    expect(panel.text()).toContain('Where sound leaves travel case');
    expect(panel.find('[data-test="rack-output-9"]').text()).toContain('Intellijel Outs — L');
    // A module already marked is not offered again.
    const options = panel.find('[data-test="rack-output-module"]').findAll('option');
    expect(options.find((o) => o.text() === 'Intellijel Outs').attributes('disabled')).toBeDefined();

    // A module alone is enough: the jacks are optional.
    await panel.find('[data-test="rack-output-module"]').setValue('2:4');
    await flushPromises();
    expect(api.get).toHaveBeenCalledWith('/api/modules/4', { quiet: true });
    // Only the jacks a cable reaches are offered.
    expect(panel.find('[data-test="rack-output-jacks"]').text()).not.toContain('Expander');
    expect(panel.find('[data-test="rack-output-jacks"]').text()).not.toContain('Level');
    // Sound leaves by a cable INTO a jack: inputs and bidirectional ones only.
    expect(panel.find('[data-test="rack-output-jacks"]').text()).not.toContain('Phones');
    expect(panel.find('[data-test="rack-output-jacks"]').text()).toContain('Link (bidirectional)');
    await panel.find('[data-test="add-rack-output"]').trigger('submit');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/racks/2/outputs', { module_id: 4, component_ids: [] });
    expect(wrapper.find('[data-test="rack-output-10"]').text()).toContain('the whole module');

    // The jacks of a marked module are changed in place, all at once.
    await wrapper.find('[data-test="edit-rack-output-9"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="rack-output-edit-jack-31"]').element.checked).toBe(true);
    await wrapper.find('[data-test="rack-output-edit-jack-32"]').setValue(true);
    await wrapper.find('[data-test="rack-output-edit-9"]').trigger('submit');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/2/outputs/9', { component_ids: [31, 32] });
    expect(wrapper.find('[data-test="rack-output-9"]').text()).toContain('L, R');

    await wrapper.find('[data-test="remove-rack-output-9"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/racks/2/outputs/9');
    expect(wrapper.find('[data-test="rack-outputs-empty"]').exists()).toBe(true);
  });

  // A rack in a system is patched towards the system's exits, so its own are
  // shown for what it goes back to, with no way to edit them here.
  it('points a rack in a system at the system for its outputs', async () => {
    api.get.mockImplementation((path) => {
      if (path === '/api/systems') return Promise.resolve(systemsResponse);
      if (path === '/api/racks') return Promise.resolve(racksResponse);
      if (path === '/api/racks/1') {
        return Promise.resolve({
          id: 1,
          name: 'main rack',
          system_id: 7,
          modules: [{ id: 3, manufacturer: 'Intellijel', name: 'Outs' }],
          rows: [],
          outputs: [
            { id: 9, rack_id: 1, module_id: 3, manufacturer: 'Intellijel', module_name: 'Outs', jacks: [{ component_id: 31, component_name: 'L' }] },
          ],
        });
      }
      return Promise.resolve({});
    });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="outputs-1"]').trigger('click');
    await flushPromises();
    const panel = wrapper.find('[data-test="rack-outputs"]');
    expect(panel.find('[data-test="outputs-in-system"]').exists()).toBe(true);
    expect(panel.find('[data-test="rack-output-9"]').exists()).toBe(true);
    expect(panel.find('[data-test="remove-rack-output-9"]').exists()).toBe(false);
    expect(panel.find('[data-test="add-rack-output"]').exists()).toBe(false);
    expect(panel.find('[data-test="edit-rack-output-9"]').exists()).toBe(false);
  });

  it('renders placed modules as panel images inside an organized rack row', async () => {
    api.get.mockImplementation((path) => {
      if (path === '/api/racks') return Promise.resolve(racksResponse);
      return Promise.resolve({
        id: 1,
        name: 'main rack',
        modules: [{ id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 1 }],
        rows: [{ id: 9, unit: 3, hp: 84, modules: [{ module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, panel: { url: '/api/panels/arp.svg', crop: { x: 0.1, y: 0, w: 0.5, h: 1 } } }] }],
      });
    });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);
    const row = wrapper.find('[data-test="rack-row-0"]');
    expect(row.find('img').attributes('src')).toBe('/api/panels/arp.svg');
    expect(row.find('.placed-module').attributes('style')).toContain('--module-hp: 2');
    // Only the front plate is drawn: the picture is blown up by its crop and
    // slid under the box, so the photo's blank backdrop stays outside it.
    expect(row.find('img').attributes('style')).toContain('width: 200%');
    expect(row.find('img').attributes('style')).toContain('left: -20%');
  });

  it('draws every module from one scale — HP across, rack units down', async () => {
    api.get.mockImplementation((path) => {
      if (path === '/api/racks') return Promise.resolve(racksResponse);
      return Promise.resolve({
        id: 1,
        name: 'main rack',
        modules: [
          { id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 1, panel: { url: '/api/panels/arp.svg' } },
          { id: 5, manufacturer: 'Make Noise', name: 'Maths', hp: 20, quantity: 1, panel: null },
        ],
        rows: [
          { id: 9, unit: 3, hp: 84, modules: [{ module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, panel: { url: '/api/panels/arp.svg' } }] },
          { id: 10, unit: 1, hp: 84, modules: [] },
        ],
      });
    });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);

    // A row is as tall as its unit count; a module as wide as its HP. Both
    // come from the same scale, so the panels keep their real proportions.
    expect(wrapper.find('[data-test="rack-row-0"] .rack-row-slots').attributes('style'))
      .toContain('--row-units: 3');
    expect(wrapper.find('[data-test="rack-row-1"] .rack-row-slots').attributes('style'))
      .toContain('--row-units: 1');
    // Inventory chips are the same picture drawn small — HP-wide too, so a
    // 2HP module does not sit in the list looking like a 20HP one.
    expect(wrapper.find('[data-test="available-module-5-0"]').attributes('style'))
      .toContain('--module-hp: 20');
  });

  // The organizer drags with plain mouse events, so a gesture is a press, a
  // move past the threshold, and a release. jsdom lays nothing out and has no
  // elementFromPoint, so what the cursor is over has to be said outright.
  const over = (element) => {
    document.elementFromPoint = () => element;
  };
  const mouse = (type, clientX = 0, clientY = 0) =>
    window.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true }));

  // Aiming is throttled to one frame (the organizer redraws every module in
  // every row, and measures every slot in the row, each time it happens), so
  // a gesture that would be several frames of a real drag needs the frames.
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

  async function pickUp(source, clientX = 0, clientY = 0) {
    await source.trigger('mousedown', { button: 0, clientX, clientY });
    mouse('mousemove', clientX + 20, clientY);
    await frame();
  }

  async function dropAt(clientX = 0, clientY = 0) {
    mouse('mousemove', clientX, clientY);
    await frame();
    mouse('mouseup', clientX, clientY);
    await flushPromises();
  }

  afterEach(() => {
    delete document.elementFromPoint;
  });

  it('persists the module id when a panel is dragged from inventory into a row', async () => {
    const detail = {
      id: 1,
      name: 'main rack',
      modules: [{ id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 1, panel: { url: '/api/panels/arp.svg' } }],
      rows: [{ id: 9, unit: 3, hp: 84, modules: [] }],
    };
    api.get.mockImplementation((path) => Promise.resolve(path === '/api/racks' ? racksResponse : detail));
    api.put.mockResolvedValue({ rows: [{ ...detail.rows[0], modules: [{ module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, panel: { url: '/api/panels/arp.svg' } }] }] });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);
    over(wrapper.find('[data-test="rack-row-0"] .rack-row-slots').element);
    await pickUp(wrapper.find('[data-test="available-module-4-0"]'));
    await dropAt(40, 10);
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [{ unit: 3, hp: 84, modules: [{ module_id: 4 }] }],
    });
    expect(wrapper.find('[data-test="rack-row-0"] img').attributes('src')).toBe('/api/panels/arp.svg');
  });

  // Two copies of the same module in one row, plus a third module, so a
  // reorder has to move the RIGHT copy rather than the first match by id.
  function reorderableDetail() {
    const arp = { module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2 };
    const maths = { module_id: 5, manufacturer: 'Make Noise', name: 'Maths', hp: 20 };
    return {
      id: 1,
      name: 'main rack',
      modules: [
        { id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 2 },
        { id: 5, manufacturer: 'Make Noise', name: 'Maths', hp: 20, quantity: 1 },
      ],
      rows: [{ id: 9, unit: 3, hp: 84, modules: [{ ...arp }, { ...maths }, { ...arp }] }],
    };
  }

  // The layout PUT is the source of truth for order, so echo the saved row
  // back the way the server would and the rendered row follows it.
  function echoLayout(detail) {
    const byId = new Map(detail.modules.map((module) => [module.id, module]));
    // Saving REPLACES the rack's rows, so every save hands back rows with
    // brand new ids — nothing on the page may identify a row by its id.
    let nextRowId = 100;
    api.put.mockImplementation((path, body) =>
      Promise.resolve({
        rows: body.rows.map((row, index) => ({
          ...detail.rows[index],
          id: nextRowId++,
          unit: row.unit,
          hp: row.hp,
          modules: row.modules.map(({ module_id: id }) => ({
            module_id: id,
            manufacturer: byId.get(id).manufacturer,
            name: byId.get(id).name,
            hp: byId.get(id).hp,
          })),
        })),
      })
    );
  }

  // jsdom lays nothing out, so give each slot the box it would really have:
  // 2HP, 20HP, 2HP at 9px per HP, laid end to end.
  function measureSlots(wrapper, widths) {
    let left = 0;
    for (const [index, slot] of wrapper.findAll('.placed-module').entries()) {
      const box = { left, width: widths[index], right: left + widths[index], top: 0, bottom: 100, height: 100 };
      slot.element.getBoundingClientRect = () => box;
      left += widths[index];
    }
  }

  // `rows: false` leaves every row folded, which is how the organizer opens
  // and what the collapsing tests are about. Everything else works IN a row,
  // so it opens them the way a person would.
  async function openReorderable(attachTo, { rows = true } = {}) {
    const detail = reorderableDetail();
    api.get.mockImplementation((path) =>
      Promise.resolve(path === '/api/racks' ? racksResponse : reorderableDetail())
    );
    echoLayout(detail);
    const wrapper = mount(RacksView, { global: testGlobal(), ...(attachTo ? { attachTo } : {}) });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    if (rows) await openRackRows(wrapper);
    return wrapper;
  }

  const placedNames = (wrapper) =>
    wrapper.findAll('.placed-module').map((slot) => slot.attributes('aria-label').split(',')[0]);

  it('drops a module between two others instead of appending it', async () => {
    const wrapper = await openReorderable();
    measureSlots(wrapper, [18, 180, 18]);
    const slots = wrapper.find('[data-test="rack-row-0"] .rack-row-slots');

    // Picked up the trailing ARP, aimed at the left half of Maths: it lands
    // between the two, not back on the end.
    over(slots.element);
    await pickUp(wrapper.find('[data-test="placed-module-0-2"]'), 200);
    mouse('mousemove', 30, 10);
    await frame();
    await flushPromises();
    expect(wrapper.find('[data-test="placed-module-0-1"]').classes()).toContain('drop-before');
    // The slot the module came out of stays in the row, dimmed, so the row
    // does not close up under the cursor mid-aim.
    expect(wrapper.find('[data-test="placed-module-0-2"]').classes()).toContain('in-hand');
    await dropAt(30, 10);

    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [{ unit: 3, hp: 84, modules: [{ module_id: 4 }, { module_id: 4 }, { module_id: 5 }] }],
    });
    expect(placedNames(wrapper)).toEqual(['2hp ARP', '2hp ARP', 'Make Noise Maths']);
  });

  it('leaves the row alone when a module is dropped back where it started', async () => {
    const wrapper = await openReorderable();
    measureSlots(wrapper, [18, 180, 18]);
    over(wrapper.find('[data-test="rack-row-0"] .rack-row-slots').element);
    await pickUp(wrapper.find('[data-test="placed-module-0-0"]'), 5);
    await dropAt(5, 10);
    expect(api.put).not.toHaveBeenCalled();
  });

  // A press with no travel is a click, not a gesture: the alt-click that
  // removes a placement, and the focus the arrow keys step from, both still
  // have to work.
  it('does not pick a module up until the cursor has actually moved', async () => {
    const wrapper = await openReorderable();
    over(wrapper.find('[data-test="rack-row-0"] .rack-row-slots').element);
    await wrapper.find('[data-test="placed-module-0-0"]').trigger('mousedown', { button: 0, clientX: 5, clientY: 5 });
    mouse('mousemove', 7, 6);
    expect(wrapper.find('[data-test="drag-ghost"]').exists()).toBe(false);
    mouse('mouseup', 7, 6);
    await flushPromises();
    expect(api.put).not.toHaveBeenCalled();
  });

  // Escape is the one thing a native drag gave for free.
  it('puts the module back where it was on Escape', async () => {
    const wrapper = await openReorderable();
    measureSlots(wrapper, [18, 180, 18]);
    const slots = wrapper.find('[data-test="rack-row-0"] .rack-row-slots');
    over(slots.element);
    await pickUp(wrapper.find('[data-test="placed-module-0-2"]'), 200);
    mouse('mousemove', 30, 10);
    await flushPromises();
    expect(wrapper.find('[data-test="drag-ghost"]').exists()).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="drag-ghost"]').exists()).toBe(false);
    // A release afterwards is not a drop that has been left over.
    await dropAt(30, 10);
    expect(api.put).not.toHaveBeenCalled();
    expect(placedNames(wrapper)).toEqual(['2hp ARP', 'Make Noise Maths', '2hp ARP']);
  });

  it('drags a placed module back out to the available list', async () => {
    const wrapper = await openReorderable();
    over(wrapper.find('[data-test="rack-row-0"] .rack-row-slots').element);
    await pickUp(wrapper.find('[data-test="placed-module-0-1"]'), 100);
    over(wrapper.find('[data-test="available-modules"]').element);
    await dropAt(10, 400);
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [{ unit: 3, hp: 84, modules: [{ module_id: 4 }, { module_id: 4 }] }],
    });
  });

  it('removes a row and saves the rows that are left', async () => {
    const wrapper = await openReorderable();
    await wrapper.find('[data-test="remove-row-0"]').trigger('click');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', { rows: [] });
    expect(wrapper.findAll('.rack-row')).toHaveLength(0);
  });

  // Saving REPLACES the rack's rows, so two saves in flight at once are what
  // left a rack holding two copies of every row. Whatever the organizer is
  // asked to do, only one save is ever in the air.
  it('never has two layout saves in flight at once', async () => {
    const wrapper = await openReorderable();
    let settle;
    api.put.mockImplementation(() => new Promise((resolve) => { settle = () => resolve({ rows: [] }); }));

    // A held arrow key: three saves asked for before the first one lands.
    const module = wrapper.find('[data-test="placed-module-0-0"]');
    await module.trigger('keydown.right');
    await module.trigger('keydown.right');
    await module.trigger('keydown.right');
    expect(api.put).toHaveBeenCalledTimes(1);

    // The ones asked for meanwhile are made as ONE save afterwards, from the
    // layout as it stands by then.
    settle();
    await flushPromises();
    expect(api.put).toHaveBeenCalledTimes(2);
  });

  // A rack whose STORED layout already places a module more often than the
  // rack holds it (duplicated rows, from two saves racing before the
  // organizer saved one at a time) is refused by the server on every save.
  // The organizer says which module is over-placed instead of spending a
  // round trip to be told, and the rows stay as edited so the duplicates can
  // actually be removed.
  it('refuses to save an over-placed layout, and saves once it is repaired', async () => {
    const doubled = {
      id: 1,
      name: 'mega rack',
      modules: [{ id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 1 }],
      rows: [
        { id: 9, unit: 3, hp: 84, modules: [{ module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2 }] },
        { id: 10, unit: 3, hp: 84, modules: [{ module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2 }] },
      ],
    };
    api.get.mockImplementation((path) => Promise.resolve(path === '/api/racks' ? racksResponse : doubled));
    api.put.mockResolvedValue({ rows: [doubled.rows[0]] });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);

    // Adding a row is enough to try a save, and it is stopped before the wire.
    await wrapper.find('[data-test="add-1u-row"]').trigger('click');
    await flushPromises();
    expect(api.put).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="layout-error"]').text()).toContain('2hp ARP (2 placed, 1 in the rack)');
    // The added row is still on screen: a refused save keeps the edit.
    expect(wrapper.findAll('.rack-row')).toHaveLength(3);

    // Take the duplicate away and the whole layout saves itself.
    await wrapper.find('[data-test="remove-row-1"]').trigger('click');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [{ unit: 3, hp: 84, modules: [{ module_id: 4 }] }, { unit: 1, hp: 84, modules: [] }],
    });
    expect(wrapper.find('[data-test="layout-error"]').exists()).toBe(false);
  });

  // Reloading the stored layout after a refusal used to undo the edit as
  // well, which is what made a rack in that state impossible to repair.
  it('keeps the rows on screen when the server refuses the save', async () => {
    const wrapper = await openReorderable();
    api.put.mockRejectedValue(new Error('row 1 exceeds its 84HP capacity'));
    api.get.mockClear();
    await wrapper.find('[data-test="remove-row-0"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="layout-error"]').text()).toContain('not saved');
    expect(api.get).not.toHaveBeenCalled();
    expect(wrapper.findAll('.rack-row')).toHaveLength(0);
  });

  // The refusal that started all this: a module dropped into a row with no
  // room left for it. The organizer is a long page, so saying it only in the
  // panel beside the rows is saying it where the user is not looking.
  it('says why a module would not fit, over the page as well as beside the rows', async () => {
    const detail = {
      id: 1,
      name: 'main rack',
      modules: [{ id: 5, manufacturer: 'Make Noise', name: 'Maths', hp: 20, quantity: 1 }],
      rows: [{ id: 9, unit: 3, hp: 4, modules: [] }],
    };
    api.get.mockImplementation((path) => Promise.resolve(path === '/api/racks' ? racksResponse : detail));
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);

    over(wrapper.find('[data-test="rack-row-0"] .rack-row-slots').element);
    await pickUp(wrapper.find('[data-test="available-module-5-0"]'));
    await dropAt(40, 10);

    expect(api.put).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="layout-error"]').text()).toContain('does not fit in this 4HP row');
    expect(toastState.items[0].kind).toBe('error');
    expect(toastState.items[0].message).toContain('Make Noise Maths (20HP) does not fit');
  });

  // The reason the drag is not a native HTML5 one: a native drag is a modal
  // gesture that swallows the wheel outright, so a row further down cannot be
  // reached with a module in hand. Following the mouse ourselves leaves the
  // wheel an ordinary event the view can take for the length of the gesture.
  it('scrolls the page with the wheel while a module is being dragged', async () => {
    const wrapper = await openReorderable();
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    over(wrapper.find('[data-test="rack-row-0"] .rack-row-slots').element);
    const wheel = (init = {}) => {
      const event = new WheelEvent('wheel', { deltaY: 120, cancelable: true, ...init });
      window.dispatchEvent(event);
      return event;
    };

    // Empty-handed the wheel is the browser's business.
    wheel();
    expect(scrollBy).not.toHaveBeenCalled();

    await pickUp(wrapper.find('[data-test="placed-module-0-0"]'), 5);
    const event = wheel();
    expect(scrollBy).toHaveBeenCalledWith(0, 120);
    expect(event.defaultPrevented).toBe(true);

    // And it is handed back the moment the module is put down.
    await dropAt(5, 10);
    wheel();
    expect(scrollBy).toHaveBeenCalledTimes(1);
    scrollBy.mockRestore();
  });

  it('slides a row wider than its box along on a shift-wheel mid-drag', async () => {
    const wrapper = await openReorderable();
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const row = wrapper.find('[data-test="rack-row-0"] .rack-row-slots').element;
    Object.defineProperty(row, 'scrollLeft', { value: 0, writable: true });
    over(row);

    await pickUp(wrapper.find('[data-test="placed-module-0-0"]'), 5);
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 90, shiftKey: true, cancelable: true }));
    expect(row.scrollLeft).toBe(90);
    expect(scrollBy).not.toHaveBeenCalled();

    // Without shift the page moves instead, even over a row.
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 90, cancelable: true }));
    expect(row.scrollLeft).toBe(90);
    expect(scrollBy).toHaveBeenCalledWith(0, 90);
    scrollBy.mockRestore();
  });

  it('steps the focused module along its row with the arrow keys', async () => {
    const wrapper = await openReorderable(document.body);
    await wrapper.find('[data-test="placed-module-0-0"]').trigger('keydown.right');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [{ unit: 3, hp: 84, modules: [{ module_id: 5 }, { module_id: 4 }, { module_id: 4 }] }],
    });
    expect(placedNames(wrapper)).toEqual(['Make Noise Maths', '2hp ARP', '2hp ARP']);
    // Focus follows the module that moved, so it can be stepped again.
    expect(document.activeElement).toBe(wrapper.find('[data-test="placed-module-0-1"]').element);

    await wrapper.find('[data-test="placed-module-0-0"]').trigger('keydown.left');
    await flushPromises();
    expect(api.put).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('pulls a module off the row with alt-click or right-click', async () => {
    const wrapper = await openReorderable();

    // Alt-click removes the trailing ARP; the other copy of it stays put.
    await wrapper.find('[data-test="placed-module-0-2"]').trigger('click', { altKey: true });
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [{ unit: 3, hp: 84, modules: [{ module_id: 4 }, { module_id: 5 }] }],
    });
    expect(placedNames(wrapper)).toEqual(['2hp ARP', 'Make Noise Maths']);

    // Right-click takes the next one the same way.
    await wrapper.find('[data-test="placed-module-0-1"]').trigger('contextmenu');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [{ unit: 3, hp: 84, modules: [{ module_id: 4 }] }],
    });
    expect(placedNames(wrapper)).toEqual(['2hp ARP']);
  });

  // The rows are a picture of the hardware, so each panel carries a dot for
  // every jack and control on it, in that type's colour — the same colours the
  // module page and the patch diagram draw the same panel in.
  it('marks the jacks and controls on each panel in the rows', async () => {
    const panel = {
      url: '/api/panels/arp.svg',
      width: 100,
      height: 300,
      crop: { x: 0, y: 0, w: 1, h: 1 },
      components: [
        { id: 1, component_id: 41, name: 'IN', type: 'input_jack', x: 0.5, y: 0.9 },
        { id: 2, component_id: 42, name: 'OUT', type: 'output_jack', x: 0.5, y: 0.7 },
        { id: 3, component_id: 43, name: 'RATE', type: 'knob', x: 0.5, y: 0.2 },
        // Placed off the front plate: out of frame, so not drawn — the same
        // rule the patch diagram follows.
        { id: 4, component_id: 44, name: 'GHOST', type: 'knob', x: 1.6, y: 0.2 },
      ],
    };
    const detail = {
      id: 1,
      name: 'main rack',
      modules: [{ id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 1 }],
      rows: [{ id: 9, unit: 3, hp: 84, modules: [{ module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, panel }] }],
    };
    api.get.mockImplementation((path) => Promise.resolve(path === '/api/racks' ? racksResponse : detail));
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);

    const markers = wrapper.findAll('[data-test="placed-module-0-0"] .panel-marker');
    expect(markers).toHaveLength(3);
    expect(markers[0].attributes('style')).toContain('top: 90%');
    const colors = markers.map((marker) => marker.attributes('style').match(/background: ([^;]+)/)[1]);
    expect(new Set(colors).size).toBe(3);
    // The key beside the rows names the three of them, and nothing else.
    expect(wrapper.findAll('[data-test="component-legend"] > span').map((s) => s.text())).toEqual([
      'input jack',
      'output jack',
      'knob',
    ]);

    // Untick and the panels are plain pictures again.
    await wrapper.find('[data-test="show-markers"]').setValue(false);
    expect(wrapper.findAll('.panel-marker')).toHaveLength(0);
    expect(wrapper.find('[data-test="component-legend"]').exists()).toBe(false);
  });

  // Alt-click on an available module is the no-drag way to place it: on a
  // tall case the row it belongs in is scrolled off the screen the chip is
  // on, and a drag cannot be aimed at a box that is not in view.
  function menuDetail() {
    return {
      id: 1,
      name: 'main rack',
      modules: [
        { id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 1 },
        { id: 5, manufacturer: 'Make Noise', name: 'Maths', hp: 20, quantity: 1 },
      ],
      rows: [
        { id: 9, unit: 3, hp: 84, modules: [] },
        { id: 10, unit: 1, hp: 4, modules: [] },
      ],
    };
  }

  async function openWithRows() {
    const detail = menuDetail();
    api.get.mockImplementation((path) =>
      Promise.resolve(path === '/api/racks' ? racksResponse : menuDetail())
    );
    echoLayout(detail);
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);
    return wrapper;
  }

  it('sends an available module to a row chosen from the alt-click menu', async () => {
    const wrapper = await openWithRows();
    expect(wrapper.find('[data-test="row-menu"]').exists()).toBe(false);

    await wrapper.find('[data-test="available-module-4-0"]').trigger('click', { altKey: true });
    await flushPromises();
    const items = wrapper.findAll('[data-test^="row-menu-"]');
    expect(items.map((item) => item.text().replace(/\s+/g, ' '))).toEqual([
      'Row 1 3U · 0/84HP',
      'Row 2 1U · 0/4HP',
    ]);

    // The second row: the module lands on the end of the row it was sent to.
    await wrapper.find('[data-test="row-menu-1"]').trigger('click');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/layout', {
      rows: [
        { unit: 3, hp: 84, modules: [] },
        { unit: 1, hp: 4, modules: [{ module_id: 4 }] },
      ],
    });
    // The menu is put away, and the chip with it — that copy is placed now.
    expect(wrapper.find('[data-test="row-menu"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="available-module-4-0"]').exists()).toBe(false);
    expect(placedNames(wrapper)).toEqual(['2hp ARP']);
  });

  // A row without the HP to take the module is listed but unpickable, rather
  // than accepting the click and refusing the save afterwards.
  it('offers no row that the module does not fit in', async () => {
    const wrapper = await openWithRows();
    // Second chip in the list: the flattened inventory numbers the copies.
    await wrapper.find('[data-test="available-module-5-1"]').trigger('contextmenu');
    await flushPromises();
    expect(wrapper.find('[data-test="row-menu-0"]').attributes('disabled')).toBeUndefined();
    const full = wrapper.find('[data-test="row-menu-1"]');
    expect(full.attributes('disabled')).toBeDefined();
    expect(full.attributes('title')).toContain('20HP needed, 4HP free');

    await full.trigger('click');
    await flushPromises();
    expect(api.put).not.toHaveBeenCalled();
    expect(toastState.items).toHaveLength(0);
  });

  it('keeps the menu open for a press inside it, and shuts it on any other key', async () => {
    const wrapper = await openWithRows();
    await wrapper.find('[data-test="available-module-4-0"]').trigger('click', { altKey: true });
    await flushPromises();

    // A key that is not Escape leaves it where it is — the menu's own buttons
    // are focused, and typing must not dismiss what is being read.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="row-menu"]').exists()).toBe(true);

    // A press INSIDE the menu is the press that picks a row, not one that
    // closes it before the click lands.
    const menu = wrapper.find('[data-test="row-menu"]').element;
    menu.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="row-menu"]').exists()).toBe(true);

    // Scrolling the page moves the chip out from under the menu, which is
    // pinned to where the cursor was: it goes.
    window.dispatchEvent(new Event('scroll'));
    await flushPromises();
    expect(wrapper.find('[data-test="row-menu"]').exists()).toBe(false);
  });

  it('says a rack with no rows has nowhere to put the module', async () => {
    // A rack whose rails have not been described yet: the menu opens and says
    // so, rather than offering an empty list that looks broken.
    api.get.mockImplementation((path) =>
      Promise.resolve(
        path === '/api/racks'
          ? racksResponse
          : {
              id: 1,
              name: 'main rack',
              modules: [{ id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 1 }],
              rows: [],
            }
      )
    );
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await wrapper.find('[data-test="available-module-4-0"]').trigger('contextmenu');
    await flushPromises();
    expect(wrapper.find('[data-test="row-menu-empty"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test^="row-menu-0"]')).toHaveLength(0);
  });

  it('closes the row menu on Escape and on a press elsewhere', async () => {
    const wrapper = await openWithRows();
    await wrapper.find('[data-test="available-module-4-0"]').trigger('click', { altKey: true });
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="row-menu"]').exists()).toBe(false);

    await wrapper.find('[data-test="available-module-4-0"]').trigger('click', { altKey: true });
    await flushPromises();
    mouse('mousedown');
    await flushPromises();
    expect(wrapper.find('[data-test="row-menu"]').exists()).toBe(false);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('leaves the row alone on a plain click', async () => {
    const wrapper = await openReorderable();
    await wrapper.find('[data-test="placed-module-0-0"]').trigger('click');
    await flushPromises();
    expect(api.put).not.toHaveBeenCalled();
    expect(placedNames(wrapper)).toHaveLength(3);
  });

  it('opens the organizer with every row collapsed, and expands one on demand', async () => {
    const wrapper = await openReorderable(undefined, { rows: false });
    const strip = () => wrapper.find('[data-test="rack-row-0"] .rack-row-slots');
    const toggle = () => wrapper.find('[data-test="row-collapse-0"]');
    const hidden = () => (strip().attributes('style') || '').includes('display: none');
    // A row nobody has opened is not BUILT: hiding it would still have
    // downloaded every panel picture in it. Nothing was saved either —
    // collapsing is view state, not layout.
    expect(strip().exists()).toBe(false);
    expect(toggle().attributes('aria-expanded')).toBe('false');
    expect(api.put).not.toHaveBeenCalled();

    await toggle().trigger('click');
    expect(strip().exists()).toBe(true);
    expect(hidden()).toBe(false);
    expect(toggle().attributes('aria-expanded')).toBe('true');

    // Folded again it STAYS built: closing and reopening is instant, and
    // nothing in it has to be fetched twice.
    await toggle().trigger('click');
    expect(strip().exists()).toBe(true);
    expect(hidden()).toBe(true);
    expect(api.put).not.toHaveBeenCalled();
  });

  // Every save re-creates the rack's rows with new ids, so a collapsed row
  // that was identified by its id sprang open again after each drop.
  it('keeps a row collapsed across a layout save', async () => {
    const wrapper = await openReorderable(undefined, { rows: false });
    const collapsed = (index) =>
      wrapper.find(`[data-test="row-collapse-${index}"]`).attributes('aria-expanded') === 'false';
    expect(collapsed(0)).toBe(true);

    await wrapper.find('[data-test="add-1u-row"]').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.rack-row')).toHaveLength(2);
    expect(collapsed(0)).toBe(true);
    // The row just added is not folded away, or it would look like nothing
    // happened.
    expect(collapsed(1)).toBe(false);
  });

  // The flags follow the rows they belong to when one above them goes.
  it('moves a collapsed state up when the row above it is removed', async () => {
    const wrapper = await openReorderable(undefined, { rows: false });
    const collapsed = (index) =>
      wrapper.find(`[data-test="row-collapse-${index}"]`).attributes('aria-expanded') === 'false';
    await wrapper.find('[data-test="add-1u-row"]').trigger('click');
    await flushPromises();
    expect(collapsed(1)).toBe(false);
    await wrapper.find('[data-test="row-collapse-1"]').trigger('click');
    expect(collapsed(1)).toBe(true);

    await wrapper.findAll('.rack-row')[0].find('button.danger').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.rack-row')).toHaveLength(1);
    expect(collapsed(0)).toBe(true);
  });

  // Adding a row to a case that is 84HP wide should not have to be corrected
  // to 84HP every time.
  async function organizerWithRows(rows, { open = true } = {}) {
    api.get.mockImplementation((path) => {
      if (path === '/api/racks') return Promise.resolve(racksResponse);
      return Promise.resolve({ id: 1, name: 'main rack', modules: [], rows });
    });
    api.put.mockResolvedValue({ rows });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    if (open) await openRackRows(wrapper);
    return wrapper;
  }

  const addedRow = () => api.put.mock.calls[0][1].rows.at(-1);

  it('collapses every row of a multi-row rack on load', async () => {
    const wrapper = await organizerWithRows(
      [
        { id: 9, unit: 3, hp: 84, modules: [] },
        { id: 10, unit: 1, hp: 84, modules: [] },
      ],
      { open: false }
    );
    const toggles = wrapper.findAll('[data-test^="row-collapse-"]');
    expect(toggles).toHaveLength(2);
    for (const toggle of toggles) expect(toggle.attributes('aria-expanded')).toBe('false');
  });

  // A stored panel is the multi-megabyte file the manufacturer published, and
  // a rack is two hundred of them: each is asked for at the size it is drawn,
  // and one in a row nobody has scrolled to is not fetched at all.
  it('asks for each panel at the size it is drawn, and lazily', async () => {
    const detail = {
      id: 1,
      name: 'main rack',
      modules: [{ id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, quantity: 2, panel: { url: '/api/panels/arp.png', crop: { x: 0, y: 0, w: 1, h: 1 } } }],
      rows: [{ id: 9, unit: 3, hp: 84, modules: [{ module_id: 4, manufacturer: '2hp', name: 'ARP', hp: 2, panel: { url: '/api/panels/arp.png', crop: { x: 0, y: 0, w: 1, h: 1 } } }] }],
    };
    api.get.mockImplementation((path) => Promise.resolve(path === '/api/racks' ? racksResponse : detail));
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="organize-1"]').trigger('click');
    await flushPromises();
    await openRackRows(wrapper);

    const placed = wrapper.find('[data-test="placed-module-0-0"] img');
    // 2HP drawn at 9px per HP is 18px wide: the smallest rendition, not the
    // 512px one every panel used to be asked for.
    expect(placed.attributes('src')).toBe('/api/panels/arp.png?w=128');
    expect(placed.attributes('loading')).toBe('lazy');
    expect(placed.attributes('decoding')).toBe('async');
    // The inventory chip is drawn smaller still, and asks for no more.
    const chip = wrapper.find('.module-chip img');
    expect(chip.attributes('src')).toBe('/api/panels/arp.png?w=128');
    expect(chip.attributes('loading')).toBe('lazy');
  });

  it('starts a new row at the width the rack is already built to', async () => {
    const wrapper = await organizerWithRows([
      { id: 9, unit: 3, hp: 84, modules: [] },
      { id: 10, unit: 1, hp: 84, modules: [] },
    ]);
    await wrapper.find('[data-test="add-3u-row"]').trigger('click');
    await flushPromises();
    expect(addedRow()).toEqual({ unit: 3, hp: 84, modules: [] });
  });

  it('falls back to a default width for the first row, or rows that disagree', async () => {
    const empty = await organizerWithRows([]);
    await empty.find('[data-test="add-3u-row"]').trigger('click');
    await flushPromises();
    expect(addedRow()).toEqual({ unit: 3, hp: 104, modules: [] });

    vi.clearAllMocks();
    const mixed = await organizerWithRows([
      { id: 9, unit: 3, hp: 84, modules: [] },
      { id: 10, unit: 3, hp: 60, modules: [] },
    ]);
    await mixed.find('[data-test="add-1u-row"]').trigger('click');
    await flushPromises();
    expect(addedRow()).toEqual({ unit: 1, hp: 104, modules: [] });
  });

  it('renames a rack', async () => {
    mockLists();
    api.put.mockResolvedValue({ id: 2, name: 'live case', module_count: 1 });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="rename-2"]').trigger('click');
    await wrapper.find('[data-test="rename-input-2"]').setValue('live case');
    await wrapper.find('[data-test="rack-2"] form').trigger('submit');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/2', { name: 'live case' });
  });

  it('queues a rack export and tells the user the download is automatic', async () => {
    mockLists();
    api.post.mockResolvedValue({ id: 12, type: 'export_rack', status: 'pending' });
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="export-1"]').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/racks/1/export');
    expect(wrapper.find('[data-test="notice"]').text()).toContain('downloads automatically');

    api.post.mockRejectedValue(new Error('Rack not found'));
    await wrapper.find('[data-test="export-2"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="error"]').text()).toContain('Rack not found');
  });

  it('deletes a rack after confirmation and surfaces errors', async () => {
    mockLists();
    api.delete.mockResolvedValue({ ok: true });
    vi.spyOn(dialog, 'confirm').mockResolvedValue(true);
    const wrapper = mount(RacksView, { global: testGlobal() });
    await flushPromises();
    await wrapper.find('[data-test="delete-2"]').trigger('click');
    await flushPromises();
    expect(api.delete).toHaveBeenCalledWith('/api/racks/2');
    expect(wrapper.find('[data-test="rack-2"]').exists()).toBe(false);

    api.delete.mockRejectedValue(new Error('nope'));
    await wrapper.find('[data-test="delete-1"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="error"]').text()).toContain('nope');
    vi.restoreAllMocks();
  });
});

describe('RacksView systems', () => {
  const racksResponse = [
    { id: 1, name: 'main rack', module_count: 3, system_id: 7 },
    { id: 2, name: 'travel case', module_count: 1, system_id: null },
  ];
  const systemsResponse = [
    { id: 7, name: 'studio', rack_count: 1, module_count: 3 },
    { id: 8, name: 'live rig', rack_count: 0, module_count: 0 },
  ];

  function mount_() {
    api.get.mockImplementation((path) =>
      Promise.resolve(path === '/api/systems' ? systemsResponse : racksResponse)
    );
    return mount(RacksView, { global: testGlobal() });
  }

  it('shows which system each rack is in', async () => {
    const wrapper = mount_();
    await flushPromises();
    expect(wrapper.find('[data-test="system-1"]').element.value).toBe('7');
    // A rack in no system shows the blank option.
    expect(wrapper.find('[data-test="system-2"]').element.value).toBe('');
  });

  it('puts a rack into a system and takes it out again', async () => {
    api.put.mockResolvedValue({ id: 2, name: 'travel case', system_id: 8 });
    const wrapper = mount_();
    await flushPromises();

    await wrapper.find('[data-test="system-2"]').setValue('8');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/2/system', { system_id: 8 });

    await wrapper.find('[data-test="system-1"]').setValue('');
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith('/api/racks/1/system', { system_id: null });
  });

  it('reports a refused assignment', async () => {
    api.put.mockRejectedValue(new Error('System not found'));
    const wrapper = mount_();
    await flushPromises();
    await wrapper.find('[data-test="system-2"]').setValue('8');
    await flushPromises();
    expect(wrapper.find('[data-test="error"]').text()).toContain('System not found');
  });
});

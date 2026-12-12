import { expect, test, type Page } from '@playwright/test';

/**
 * End-to-end tests against the production build + relay server.
 *
 * Determinism rules:
 * - The saved server is seeded to Local Simulation (or the stream endpoint
 *   is stubbed) so nothing depends on the live Hoggit feed.
 * - Esri tiles may fail to load; assertions never depend on tile pixels.
 * - Waits are on UI state, not fixed sleeps.
 */

const ACTIVE_SERVER_KEY = 'overlord_gci_active_server_v4';
const OPERATOR_STATE_KEY = 'overlord_gci_operator_state_v1';

async function seedServer(page: Page, serverId: string): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // storage unavailable; app falls back to defaults
      }
    },
    [ACTIVE_SERVER_KEY, serverId] as const
  );
}

async function gotoLocalSim(page: Page): Promise<void> {
  await seedServer(page, 'srv-local-sim');
  await page.goto('/');
  await expect(scopeCanvas(page)).toBeVisible();
  await expect(page.getByLabel('Target Server')).toHaveValue('srv-local-sim');
}

const scopeCanvas = (page: Page) =>
  page.getByRole('application', { name: /Tactical radar scope/ });

test.describe('Linesman GCI end to end', () => {
  test('loads, fetches the roster, and switching to Local Simulation populates contacts', async ({
    page,
  }) => {
    // Stub the relay stream so the initial GAW selection fails fast and
    // deterministically instead of depending on the live feed.
    await page.route('**/api/tacview/stream', (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'stubbed in e2e' }),
      })
    );
    await seedServer(page, 'srv-hoggit-gaw');
    await page.goto('/');

    await expect(page).toHaveTitle(/Linesman GCI/);
    await expect(scopeCanvas(page)).toBeVisible();

    const serverSelect = page.getByLabel('Target Server');
    // Authoritative roster replaces the 2-entry placeholder list.
    await expect
      .poll(async () => serverSelect.locator('option').count())
      .toBeGreaterThan(2);
    await expect(serverSelect).toHaveValue('srv-hoggit-gaw');

    await serverSelect.selectOption('srv-local-sim');
    await expect(page.getByRole('button', { name: /Contacts \(13\)/ })).toBeVisible();
    // Default selected contact is populated in the inspector.
    await expect(page.getByText('Viper 1-1').first()).toBeVisible();
    await expect(page.getByText('Active BRAA Vectors')).toBeVisible();
    // Three clocks: real Zulu, browser-local and mission time.
    await expect(page.getByText('ZULU', { exact: true })).toBeVisible();
    await expect(page.getByText('LOCAL', { exact: true })).toBeVisible();
    await expect(page.getByText('MISSION', { exact: true })).toBeVisible();
    // Local Simulation mission clock starts at 14:00Z.
    await expect(page.getByText(/^14:\d{2}:\d{2}Z$/).first()).toBeVisible();
  });

  test('scratch pad persists notes across reload and closes with Escape', async ({ page }) => {
    await gotoLocalSim(page);
    await page.getByRole('button', { name: /Scratch Pad/ }).click();
    const notes = page.getByLabel('Scratch pad notes');
    await expect(notes).toBeVisible();
    await notes.fill('freq 251.0\nTOT 1415Z');
    // Debounced save, then reload: notes are restored from localStorage.
    await page.waitForTimeout(400);
    await page.reload();
    await expect(scopeCanvas(page)).toBeVisible();
    await page.getByRole('button', { name: /Scratch Pad/ }).click();
    await expect(page.getByLabel('Scratch pad notes')).toHaveValue('freq 251.0\nTOT 1415Z');
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('Scratch pad notes')).toBeHidden();
  });

  test('coordinate format switches to MGRS and persists', async ({ page }) => {
    await gotoLocalSim(page);
    // Inspector detailed-coords block lists all three formats.
    await expect(page.getByText('MGRS', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'LAYERS' }).click();
    await page.getByRole('button', { name: 'MGRS', exact: true }).click();
    await expect(page.getByRole('button', { name: 'MGRS', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.reload();
    await expect(scopeCanvas(page)).toBeVisible();
    await page.getByRole('button', { name: 'LAYERS' }).click();
    await expect(page.getByRole('button', { name: 'MGRS', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('track label toggle and trail length persist', async ({ page }) => {
    await gotoLocalSim(page);
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    const labels = page.getByLabel('Track Labels');
    await expect(labels).toBeChecked();
    await labels.uncheck();
    await page.getByLabel('Trail Length').fill('40');
    await page.reload();
    await expect(scopeCanvas(page)).toBeVisible();
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await expect(page.getByLabel('Track Labels')).not.toBeChecked();
    await expect(page.getByLabel('Trail Length')).toHaveValue('40');
  });

  test('server on a non-Hoggit theatre resolves its theatre data', async ({ page }) => {
    await page.route('**/api/tacview/servers', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { servers: Array<Record<string, unknown>> };
      body.servers[0].theaterId = 'kola';
      await route.fulfill({ json: body });
    });
    await page.route('**/api/tacview/stream', (route) =>
      route.fulfill({ status: 403, json: { error: 'stubbed' } })
    );
    await page.goto('/');
    await expect(scopeCanvas(page)).toBeVisible();
    await page.getByRole('button', { name: 'Servers', exact: true }).click();
    await expect(page.getByText(/Kola/)).toBeVisible();
  });

  test('tagging a track applies profile rings and @tag search finds it', async ({ page }) => {
    await gotoLocalSim(page);
    // Create a CAP profile in the Layers tab.
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await page.getByLabel('Profile name', { exact: true }).fill('CAP');
    await page.getByLabel('Profile tags').fill('cap');
    await page.getByLabel('Profile warning radius NM').fill('40');
    await page.getByLabel('Profile threat radius NM').fill('20');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('@cap · WR 40 · TR 20')).toBeVisible();
    // Tag the selected track in the inspector.
    await page.getByLabel('Add tag').fill('cap');
    await page.getByLabel('Add tag').press('Enter');
    await expect(page.getByText('Profile rings: WR 40 NM TR 20 NM')).toBeVisible();
    // @tag search filters the track list to the tagged track.
    await page.getByRole('button', { name: /Contacts/ }).click();
    await page.getByPlaceholder(/Filter unit/).fill('@cap');
    await expect(page.getByText(/Viper 1-1/).first()).toBeVisible();
    // Tags and profiles survive reload.
    await page.reload();
    await expect(scopeCanvas(page)).toBeVisible();
    await expect(page.getByText('Profile rings: WR 40 NM TR 20 NM')).toBeVisible();
  });

  test('roster multi-select bulk-tags tracks and type tags apply by airframe', async ({
    page,
  }) => {
    await gotoLocalSim(page);
    // CAP profile so the type tag visibly drives profile rings.
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await page.getByLabel('Profile name', { exact: true }).fill('CAP');
    await page.getByLabel('Profile tags').fill('cap');
    await page.getByLabel('Profile warning radius NM').fill('40');
    await page.getByLabel('Profile threat radius NM').fill('20');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('@cap · WR 40 · TR 20')).toBeVisible();

    // Roster: tick both Vipers and bulk-tag them.
    await page.getByRole('button', { name: 'Airspace Roster' }).click();
    await expect(page.getByRole('heading', { name: 'Airspace Contact Roster' })).toBeVisible();
    await page.getByLabel('Select Viper 1-1').check();
    await page.getByLabel('Select Viper 1-2').check();
    await expect(page.getByText('2 selected')).toBeVisible();
    await page.getByLabel('Bulk add tag').fill('cap');
    await page.getByLabel('Bulk add tag').press('Enter');
    const viperRow = page.getByRole('row').filter({ hasText: 'Viper 1-2' });
    await expect(viperRow.getByText('@cap')).toBeVisible();

    // Type-tag the Hornet's airframe from the bulk bar.
    await page.getByRole('button', { name: 'Clear selection' }).click();
    await page.getByLabel('Select Hornet 2-1').check();
    await page.getByLabel('Bulk add tag').fill('cap');
    await page.getByRole('button', { name: 'Tag type', exact: true }).click();
    const hornetRow = page.getByRole('row').filter({ hasText: 'Hornet 2-1' });
    await expect(hornetRow.getByText('@cap')).toBeVisible();

    // @tag search on the scope finds bulk-tagged and type-tagged tracks.
    // The left panel remembers its Layers tab across view switches.
    await page.getByRole('button', { name: 'Radar Scope' }).click();
    await page.getByRole('button', { name: /Contacts/ }).click();
    await page.getByPlaceholder(/Filter unit/).fill('@cap');
    await expect(page.getByText(/Viper 1-1/).first()).toBeVisible();
    await expect(page.getByText(/Viper 1-2/).first()).toBeVisible();
    await expect(page.getByText(/Hornet 2-1/).first()).toBeVisible();
    await expect(page.getByText(/Hawg 3-1/)).toBeHidden();

    // Selecting the Hornet shows the type tag and profile rings.
    await page.getByText(/Hornet 2-1/).first().click();
    await expect(page.getByText(/Type tags — all F\/A-18C Lot 20/)).toBeVisible();
    await expect(page.getByText('Profile rings: WR 40 NM TR 20 NM')).toBeVisible();
  });

  test('roster fits without horizontal scroll with long content', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // Long unbreakable type tags (as on busy servers with long names)
    // must truncate/wrap inside their column, not widen the table.
    await page.addInitScript(
      ([key, value]) => {
        try {
          window.localStorage.setItem(key, value);
        } catch {
          // storage unavailable
        }
      },
      [
        OPERATOR_STATE_KEY,
        JSON.stringify({
          typeTags: {
            'f-16cm block 50': [
              'very-long-unbreakable-tag-name-0123456789',
              'another-extremely-long-tag-for-roster',
              'third-long-tag-that-would-overflow',
            ],
            'f/a-18c lot 20': ['carrier-air-wing-long-tag-name-012345'],
          },
        }),
      ] as const
    );
    await gotoLocalSim(page);
    await page.getByRole('button', { name: 'Airspace Roster' }).click();
    await expect(page.getByRole('heading', { name: 'Airspace Contact Roster' })).toBeVisible();
    await expect(page.getByText(/very-long-unbreakable/).first()).toBeVisible();
    const overflow = await page.getByTestId('roster-table-scroll').evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
  });

  test('public roster API and server manager never expose endpoints', async ({ page, request }) => {
    const res = await request.get('/api/tacview/servers');
    expect(res.ok()).toBeTruthy();
    const body = (await res.json()) as {
      servers: Array<Record<string, unknown>>;
      policy: Record<string, unknown>;
    };
    expect(body.servers.length).toBeGreaterThan(2);
    for (const server of body.servers) {
      expect(server).not.toHaveProperty('host');
      expect(server).not.toHaveProperty('port');
      expect(server).not.toHaveProperty('password');
    }
    expect(body.policy).not.toHaveProperty('allowedHosts');
    expect(body.policy).not.toHaveProperty('allowedPorts');

    await gotoLocalSim(page);
    await page.getByRole('button', { name: 'Servers' }).click();
    const dialog = page.getByRole('dialog', { name: /Operator server roster/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Preselected Server Roster \(\d+\)/)).toBeVisible();
    await expect(dialog.getByText('Operator-managed Tacview ACMI endpoint').first()).toBeVisible();
    const dialogText = await dialog.innerText();
    expect(dialogText).not.toContain('hoggitworld.com');
    expect(dialogText).not.toContain('42674');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('keyboard pan and zoom change the scope view', async ({ page }) => {
    await gotoLocalSim(page);
    // Pause the simulation so pixel changes are attributable to the keyboard.
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

    const canvas = scopeCanvas(page);
    await canvas.focus();
    await expect(canvas).toBeFocused();

    const before = await canvas.screenshot();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(async () => (await canvas.screenshot()).equals(before))
      .toBe(false);

    const afterPan = await canvas.screenshot();
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await expect
      .poll(async () => (await canvas.screenshot()).equals(afterPan))
      .toBe(false);

    // Zero recentres on bullseye without error and keeps the canvas usable.
    await page.keyboard.press('0');
    await expect(canvas).toBeVisible();
  });

  test('watch bubble can be added and operator state survives reload', async ({ page }) => {
    await gotoLocalSim(page);

    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await expect(page.getByText(/Watch Bubbles \(2\)/)).toBeVisible();

    await page.getByRole('button', { name: 'Watch Bubble', exact: true }).click();
    const canvas = scopeCanvas(page);
    const box = await canvas.boundingBox();
    if (!box) throw new Error('scope canvas has no bounding box');
    // Click away from the centre bullseye/handles to drop a new zone.
    await page.mouse.click(box.x + box.width * 0.62, box.y + box.height * 0.38);

    await expect(page.getByText(/Watch Bubbles \(3\)/)).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate((key) => window.localStorage.getItem(key) ?? '', OPERATOR_STATE_KEY)
      )
      .toContain('Watch Sector 3');

    await page.reload();
    await expect(page.getByRole('button', { name: /Contacts \(13\)/ })).toBeVisible();
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await expect(page.getByText(/Watch Bubbles \(3\)/)).toBeVisible();
    await expect(page.getByLabel('Watch Bubble Label').last()).toHaveValue('Watch Sector 3');
  });

  test('ACMI sample sortie loads into playback; import modal Escape closes with focus return', async ({
    page,
  }) => {
    await gotoLocalSim(page);

    const importButton = page.getByRole('button', { name: 'ACMI & Feed' });
    await importButton.click();
    const dialog = page.getByRole('dialog', { name: /Import Tacview ACMI/ });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(importButton).toBeFocused();

    await importButton.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Load Sample Sortie' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/ACMI: Operation Caucasus Resolve/)).toBeVisible();
    await expect(page.getByLabel('ACMI Timeline')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Return to Server' })).toBeVisible();

    await page.getByRole('button', { name: 'Return to Server' }).click();
    await expect(page.getByLabel('Target Server')).toBeVisible();
  });

  test('zipped .acmi upload parses in the worker and plays back', async ({ page }) => {
    await gotoLocalSim(page);
    await page.getByRole('button', { name: 'ACMI & Feed' }).click();
    const dialog = page.getByRole('dialog', { name: /Import Tacview ACMI/ });
    await expect(dialog).toBeVisible();

    const acmiText = [
      'FileType=text/acmi/tacview',
      'FileVersion=2.2',
      '0,ReferenceTime=2026-12-06T14:00:00Z',
      '0,ReferenceLatitude=42',
      '0,ReferenceLongitude=41',
      '#0',
      '101,T=0|0|7620|0|0|90|0|0|90,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=E2E Viper',
      '102,T=0.2|0.1|9144|0|0|270|0|0|270,Name=Su-27,Type=Air+FixedWing,Color=Red,CallSign=E2E Flanker',
      '#2',
      '101,T=0.01|0|7620|0|0|90|0|0|90',
      '102,T=0.19|0.1|9144|0|0|270|0|0|270',
      '#4',
      '101,T=0.02|0|7620|0|0|90|0|0|90',
      '102,T=0.18|0.1|9144|0|0|270|0|0|270',
      '',
    ].join('\n');

    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'e2e-sortie.acmi',
      mimeType: 'application/zip',
      buffer: makeStoredZip('e2e-sortie.txt.acmi', acmiText),
    });

    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expect(page.getByText(/ACMI: e2e-sortie/)).toBeVisible();
    await expect(page.getByLabel('ACMI Timeline')).toBeVisible();
    await expect(page.getByText('E2E Viper').first()).toBeVisible();
  });

  test('picture call groups hostile air and Escape returns focus', async ({ page }) => {
    await gotoLocalSim(page);
    const pictureButton = page.getByRole('button', { name: 'Picture Call' });
    await pictureButton.click();

    const dialog = page.getByRole('dialog', { name: /Tactical picture call/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/picture: (single group|two groups|\d+ groups)/)).toBeVisible();
    await expect(dialog.getByText(/Lead group/)).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(pictureButton).toBeFocused();
  });

  test('mobile inspector drawer opens and Escape closes it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoLocalSim(page);

    const inspectorButton = page.getByRole('button', { name: 'Inspector' });
    await expect(inspectorButton).toBeVisible();
    await expect(inspectorButton).toHaveAttribute('aria-expanded', 'false');

    await inspectorButton.click();
    await expect(inspectorButton).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Active BRAA Vectors')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(inspectorButton).toHaveAttribute('aria-expanded', 'false');
  });

  test('ground visibility selector is constrained by server policy and persists', async ({
    page,
  }) => {
    await page.route('**/api/tacview/servers', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          servers: [
            {
              id: 'srv-local-sim',
              name: 'Local Simulation',
              kind: 'LOCAL_SIM',
              theaterId: 'caucasus',
              groundUnits: { friendly: true, enemy: false },
              allowedGroundModes: ['friendly', 'none'],
            },
          ],
          policy: { mode: 'strict', allowPrivate: false },
        }),
      })
    );
    await gotoLocalSim(page);
    await page.getByRole('button', { name: /Layers & Zones/ }).click();
    await expect(page.getByText('Ground Units', { exact: true })).toBeVisible();
    const all = page.getByRole('button', { name: 'All', exact: true });
    const friendly = page.getByRole('button', { name: 'Friendly', exact: true });
    const enemy = page.getByRole('button', { name: 'Enemy', exact: true });
    const none = page.getByRole('button', { name: 'None', exact: true });
    await expect(all).toBeDisabled();
    await expect(enemy).toBeDisabled();
    await expect(friendly).toBeEnabled();
    // Default clamps to the most permissive allowed mode.
    await expect(friendly).toHaveAttribute('aria-pressed', 'true');
    await none.click();
    await expect(none).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(scopeCanvas(page)).toBeVisible();
    await page.getByRole('button', { name: /Layers & Zones/ }).click();
    await expect(page.getByRole('button', { name: 'None', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('drawing tools: markpoint, route, export GeoJSON, delete, persistence', async ({ page }) => {
    await gotoLocalSim(page);
    const canvas = scopeCanvas(page);
    const box = await canvas.boundingBox();
    if (!box) throw new Error('scope canvas has no bounding box');
    const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // Place a markpoint.
    await page.getByTestId('tool-markpoint').click();
    let pt = at(0.6, 0.35);
    await page.mouse.click(pt.x, pt.y);

    // Plot a 3-waypoint route and finish with the toolbar button.
    await page.getByTestId('tool-route').click();
    for (const [fx, fy] of [[0.35, 0.65], [0.5, 0.5], [0.68, 0.42]] as const) {
      pt = at(fx, fy);
      await page.mouse.click(pt.x, pt.y);
    }
    await page.getByTestId('tool-finish-drawing').click();

    // Both annotations listed in the Layers tab panel.
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await expect(page.getByTestId('annotation-panel')).toBeVisible();
    await expect(page.getByTestId('annotation-item')).toHaveCount(2);
    await expect(page.getByTestId('annotation-item').filter({ hasText: 'Route 1' })).toBeVisible();

    // Export all as GeoJSON and assert download content.
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('annotation-export-geojson').click();
    const download = await downloadPromise;
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const geojson = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    expect(geojson.type).toBe('FeatureCollection');
    expect(geojson.features).toHaveLength(2);
    const kinds = geojson.features.map((f: { properties: { linesmanKind: string } }) => f.properties.linesmanKind).sort();
    expect(kinds).toEqual(['MARKPOINT', 'ROUTE']);
    const route = geojson.features.find(
      (f: { properties: { linesmanKind: string } }) => f.properties.linesmanKind === 'ROUTE'
    );
    expect(route.geometry.coordinates).toHaveLength(3);

    // Persistence across reload.
    await expect
      .poll(async () =>
        page.evaluate((key) => window.localStorage.getItem(key) ?? '', OPERATOR_STATE_KEY)
      )
      .toContain('annotationsByTheater');
    await page.reload();
    await expect(scopeCanvas(page)).toBeVisible();
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await expect(page.getByTestId('annotation-item')).toHaveCount(2);

    // Delete the route via the panel.
    await page.getByTestId('annotation-item').filter({ hasText: 'Route 1' }).click();
    await page.getByTestId('annotation-delete').click();
    await expect(page.getByTestId('annotation-item')).toHaveCount(1);
  });

  test('operator profile saves, restores after a change, persists, palette loads', async ({
    page,
  }) => {
    // Loading over unsaved changes asks first; accept and record it.
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });
    await gotoLocalSim(page);
    await page.getByRole('button', { name: 'Layers & Zones' }).click();

    // Save the current setup (track labels on) as a named profile.
    await page.getByLabel('Operator profile name').fill('E2E Profile');
    await page.getByRole('button', { name: 'Save current' }).click();
    await expect(
      page.getByRole('button', { name: 'Load operator profile E2E Profile' })
    ).toBeVisible();
    await expect(page.getByText('Saved operator profile "E2E Profile".')).toBeVisible();
    // Header indicator names the active profile, clean.
    const indicator = page.getByRole('button', { name: /Active operator profile E2E Profile/ });
    await expect(indicator).toBeVisible();
    await expect(indicator).not.toHaveAccessibleName(/unsaved changes/);

    // Change a setting: the profile goes dirty, loading restores it.
    const labels = page.getByLabel('Track Labels');
    await expect(labels).toBeChecked();
    await labels.uncheck();
    await expect(indicator).toHaveAccessibleName(/unsaved changes/);
    await page.getByRole('button', { name: 'Load operator profile E2E Profile' }).click();
    await expect(labels).toBeChecked();
    expect(dialogs.some((message) => message.includes('will be discarded'))).toBe(true);

    // Profiles (and the active selection) survive reload.
    await page.reload();
    await expect(scopeCanvas(page)).toBeVisible();
    await expect(indicator).toBeVisible();
    await page.getByRole('button', { name: 'Layers & Zones' }).click();
    await expect(
      page.getByRole('button', { name: 'Load operator profile E2E Profile' })
    ).toBeVisible();

    // The command palette loads it too.
    await page.getByLabel('Track Labels').uncheck();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await page.getByLabel('Command palette search').fill('Load profile: E2E');
    await expect(
      palette.getByRole('option', { name: /Load profile: E2E Profile/ })
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.getByLabel('Track Labels')).toBeChecked();
  });

  test('interface tour walks the views and restores the starting view', async ({ page }) => {
    await gotoLocalSim(page);
    // Start from the roster so view restoration is observable.
    await page.getByRole('button', { name: 'Airspace Roster' }).click();
    await expect(page.getByRole('heading', { name: 'Airspace Contact Roster' })).toBeVisible();

    const tourButton = page.getByRole('button', { name: 'Start interface tour' });
    await tourButton.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Welcome to Linesman GCI' })).toBeVisible();
    // Step count is derived, not hard-coded, so sibling PRs adding tour
    // steps don't break this test on merge.
    await expect(dialog.getByText(/^1 \/ \d+$/)).toBeVisible();
    const nextUntil = async (heading: string) => {
      for (let i = 0; i < 30; i++) {
        if (await dialog.getByRole('heading', { name: heading, exact: true }).isVisible().catch(() => false)) return;
        await dialog.getByRole('button', { name: /Next/ }).click();
      }
      throw new Error(`tour never reached step: ${heading}`);
    };

    await nextUntil('Drawing tools and routes');
    await expect(page.getByTestId('tool-route')).toBeVisible();

    // Step through to Layers: the tour switches view and panel tab itself.
    await nextUntil('Layers, zones and tag profiles');
    await expect(page.getByText('Base Map Layer')).toBeVisible();
    await expect(page.getByText('Base Map Layer')).toBeVisible();

    // Next step covers the server-enforced ground-unit selector.
    await dialog.getByRole('button', { name: /Next/ }).click();
    await expect(
      page.getByRole('heading', { name: 'Ground unit visibility' })
    ).toBeVisible();
    await expect(page.getByText('Ground Units', { exact: true })).toBeVisible();

    // Then saved operator profiles, scrolled into view in the Layers tab.
    await dialog.getByRole('button', { name: /Next/ }).click();
    await expect(
      page.getByRole('heading', { name: 'Operator profiles', exact: true })
    ).toBeVisible();
    await expect(page.getByLabel('Operator profile name')).toBeVisible();

    // Back returns through Ground/Layers to Contacts; arrow keys work too.
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('heading', { name: 'Contacts', exact: true })).toBeVisible();

    // Walk the rest: inspector, roster and threat views are shown in turn.
    await nextUntil('Threat Matrix');
    await expect(page.getByText('REDFOR Unit Proximity Matrix')).toBeVisible();

    await nextUntil('Map Explorer');
    await expect(page.getByLabel('Explorer theatre')).toBeVisible();

    await nextUntil('Command palette');
    await expect(page.getByRole('button', { name: 'Open command palette' })).toBeVisible();

    await nextUntil('You are set');
    await dialog.getByRole('button', { name: /Finish/ }).click();
    await expect(dialog).toBeHidden();

    // The view the tour was opened from is restored, focus back on Tour.
    await expect(page.getByRole('heading', { name: 'Airspace Contact Roster' })).toBeVisible();
    await expect(tourButton).toBeFocused();

    // Reopening and pressing Escape closes without changing the view.
    await tourButton.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Welcome to Linesman GCI' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Airspace Contact Roster' })).toBeVisible();
  });
  test('map explorer browses theatres and airbases without touching the feed', async ({
    page,
  }) => {
    const streamRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/tacview/stream')) streamRequests.push(req.url());
    });
    await gotoLocalSim(page);
    await expect(page.getByRole('button', { name: /Contacts \(13\)/ })).toBeVisible();

    await page.getByRole('button', { name: 'Map Explorer' }).click();
    await expect(page.getByRole('heading', { name: 'Map Explorer' })).toBeVisible();
    await expect(
      page.getByRole('application', { name: /Map explorer/ })
    ).toBeVisible();
    // No scope tools in the read-only explorer.
    await expect(page.getByRole('button', { name: /BRAA Vector/ })).toBeHidden();

    // Switch theatre independently of the feed (Local Sim is Caucasus).
    const theatreSelect = page.getByLabel('Explorer theatre');
    await theatreSelect.selectOption('syria');
    await expect(page.getByText(/Airbases \(225 of 225\)/)).toBeVisible();

    // Search + list selection shows airbase details.
    await page.getByLabel('Search airbases').fill('Akrotiri');
    await expect(page.getByText(/Airbases \(1 of 225\)/)).toBeVisible();
    await page.getByRole('button', { name: /Akrotiri/ }).click();
    const details = page.getByLabel('Airbase details');
    await expect(details).toBeVisible();
    await expect(details.getByText('LCRA')).toBeVisible();
    await expect(details.getByText('BLUE')).toBeVisible();
    await expect(details.getByText(/69 ft/)).toBeVisible();
    await expect(details.getByText(/111°/)).toBeVisible();
    await expect(details.getByText(/Bullseye BRAA/)).toBeVisible();

    // New theatres from the refreshed map data browse the same way.
    await theatreSelect.selectOption('germany');
    await expect(page.getByText(/Airbases \(247 of 247\)/)).toBeVisible();
    await page.getByLabel('Search airbases').fill('Wittstock');
    await expect(page.getByText(/Airbases \(1 of 247\)/)).toBeVisible();

    // All theatres fuses every theatre into one view, zoomed right back
    // to frame the full extent, with headroom to zoom out further.
    await theatreSelect.selectOption('all');
    await expect(page.getByText(/Airbases \(830 of 830\)/)).toBeVisible();
    await expect(
      page.getByLabel(/Viewport width 16500 nautical miles/)
    ).toBeVisible();
    // No single bullseye and no annotation drawing in the fused view.
    await expect(page.getByLabel('Bullseye grid')).toBeDisabled();
    await expect(page.getByTestId('tool-markpoint')).toBeHidden();
    // Extents toggle sits left of Recenter, on by default, and toggles.
    const extentsButton = page.getByRole('button', { name: 'Extents' });
    await expect(extentsButton).toBeVisible();
    await expect(extentsButton).toHaveAttribute('aria-pressed', 'true');
    const extentsBox = await extentsButton.boundingBox();
    const recenterBox = await page
      .getByRole('button', { name: 'Recenter' })
      .boundingBox();
    expect(extentsBox).not.toBeNull();
    expect(recenterBox).not.toBeNull();
    expect(extentsBox!.x + extentsBox!.width).toBeLessThanOrEqual(
      recenterBox!.x + 1
    );
    await extentsButton.click();
    await expect(extentsButton).toHaveAttribute('aria-pressed', 'false');
    await extentsButton.click();
    await expect(extentsButton).toHaveAttribute('aria-pressed', 'true');
    const zoomOut = page.getByRole('button', { name: 'Zoom Out' });
    await zoomOut.click();
    await expect(
      page.getByLabel(/Viewport width 20000 nautical miles/)
    ).toBeVisible();
    await zoomOut.click();
    await expect(
      page.getByLabel(/Viewport width 20000 nautical miles/)
    ).toBeVisible();

    // Search matches airbase and home theatre; details name the theatre
    // and BRAA is against its bullseye.
    await page.getByLabel('Search airbases').fill('Wittstock');
    await expect(page.getByText(/Airbases \(1 of 830\)/)).toBeVisible();
    await page.getByRole('button', { name: /Wittstock/ }).click();
    await expect(details.getByText('Germany', { exact: true })).toBeVisible();
    await expect(details.getByText(/Bullseye BRAA \(Germany\)/)).toBeVisible();

    // Another theatre, then Escape clears the selection. The Extents
    // toggle is fused-view only.
    await theatreSelect.selectOption('caucasus');
    await expect(page.getByText(/Airbases \(21 of 21\)/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Extents' })).toBeHidden();
    await page.getByRole('button', { name: /Batumi/ }).click();
    await expect(page.getByLabel('Airbase details').getByText('UGSB')).toBeVisible();
    await page.getByRole('application', { name: /Map explorer/ }).click({
      position: { x: 5, y: 5 },
    });
    await expect(page.getByLabel('Airbase details')).toBeHidden();

    // Zoom to airfield scale: list select centres at 12 NM, then the
    // zoom-in button reaches the 4 NM floor and stops there.
    await page.getByRole('button', { name: /Batumi/ }).click();
    await expect(page.getByLabel(/Viewport width 12 nautical miles/)).toBeVisible();
    const zoomIn = page.getByRole('button', { name: 'Zoom In' });
    for (let i = 0; i < 8; i++) await zoomIn.click();
    await expect(page.getByLabel(/Viewport width 4\.0 nautical miles/)).toBeVisible();
    await expect(page.getByLabel('Airbase details').getByText('UGSB')).toBeVisible();
    // Scale bar stays sub-NM and truthful at this zoom.
    await expect(page.getByText(/0\.(1|2|25|5) NM/)).toBeVisible();

    // Back to the scope: feed, theatre and contacts untouched, and the
    // explorer never opened a stream connection.
    await page.getByRole('button', { name: 'Radar Scope' }).click();
    await expect(scopeCanvas(page)).toBeVisible();
    await expect(page.getByLabel('Target Server')).toHaveValue('srv-local-sim');
    await expect(page.getByRole('button', { name: /Contacts \(13\)/ })).toBeVisible();
    expect(streamRequests).toEqual([]);
  });

  test('3D terrain layer mounts MapLibre and switches back to 2D', async ({ page }) => {
    await gotoLocalSim(page);
    await page.getByLabel('Map Layer').selectOption('maplibre-3d');
    // Either the GL map mounts or the WebGL fallback explains itself;
    // both are acceptable in headless CI, a crash is not.
    const gl = page.getByTestId('maplibre-3d');
    const fallback = page.getByTestId('maplibre-3d-fallback');
    await expect(gl.or(fallback)).toBeVisible({ timeout: 20000 });
    if (await gl.isVisible()) {
      await expect(gl.locator('canvas.maplibregl-canvas')).toBeVisible({
        timeout: 20000,
      });
    }
    await page.getByLabel('Map Layer').selectOption('esri-dark-gray');
    await expect(scopeCanvas(page)).toBeVisible();
  });

  test('command palette jumps to theatre and track, Escape returns focus', async ({ page }) => {
    await gotoLocalSim(page);
    await expect(page.getByRole('button', { name: /Contacts \(13\)/ })).toBeVisible();

    // Ctrl+K opens, theatre search + Enter opens Map Explorer on it.
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    const search = page.getByLabel('Command palette search');
    await expect(search).toBeFocused();
    await search.fill('syria');
    await expect(palette.getByRole('option', { name: /Syria/ }).first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Map Explorer' })).toBeVisible();
    await expect(page.getByLabel('Explorer theatre')).toHaveValue('syria');

    // Track search selects and centres on the scope. Flanker is not the
    // default selection, so the inspector changing proves the jump.
    await page.keyboard.press('Control+k');
    await expect(palette).toBeVisible();
    await search.fill('flanker 41');
    await expect(palette.getByRole('option', { name: /Flanker 41/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(scopeCanvas(page)).toBeVisible();
    await expect(page.getByText('Flanker 41').first()).toBeVisible();

    // '?' lists shortcuts; Escape closes and focus returns to the
    // header button that opened it.
    const paletteButton = page.getByRole('button', { name: 'Open command palette' });
    await paletteButton.click();
    await expect(palette).toBeVisible();
    await search.fill('?');
    await expect(
      palette.getByRole('option', { name: /Open command palette/ }).first()
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(paletteButton).toBeFocused();
    // Selection survived the palette Escape (it must not clear tracks).
    await expect(page.getByText('Flanker 41').first()).toBeVisible();
  });
});

/** Minimal stored-method (no compression) ZIP writer for the upload fixture. */
function makeStoredZip(entryName: string, text: string): Buffer {
  const encoder = new TextEncoder();
  const name = encoder.encode(entryName);
  const data = encoder.encode(text);
  const crc = crc32(data);

  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, 20, true);
  local.setUint32(14, crc, true);
  local.setUint32(18, data.length, true);
  local.setUint32(22, data.length, true);
  local.setUint16(26, name.length, true);

  const centralOffset = 30 + name.length + data.length;
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, 20, true);
  central.setUint16(6, 20, true);
  central.setUint32(16, crc, true);
  central.setUint32(20, data.length, true);
  central.setUint32(24, data.length, true);
  central.setUint16(28, name.length, true);

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true);
  end.setUint16(10, 1, true);
  end.setUint32(12, 46 + name.length, true);
  end.setUint32(16, centralOffset, true);

  return Buffer.concat([
    Buffer.from(local.buffer),
    Buffer.from(name),
    Buffer.from(data),
    Buffer.from(central.buffer),
    Buffer.from(name),
    Buffer.from(end.buffer),
  ]);
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

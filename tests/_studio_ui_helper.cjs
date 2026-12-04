'use strict';

/**
 * Shared real-user Studio UI navigation helpers for Playwright browser tests.
 * Uses the visible Studio topbar (#topWriteBtn, #topBackHubBtn, #topModulesBtn,
 * #topExportMenuBtn, #topBookTitlePill) on desktop viewports and falls back to
 * legacy sidebar buttons when visible (e.g. narrow viewports).
 */

async function enterDefaultProject(page) {
  if (!await page.evaluate(() => document.body.classList.contains('is-project-hub'))) return;
  const openBtn = page.locator('#projectList [data-project-open="default-project"], #projectList [data-project-open]').first();
  await openBtn.waitFor({state: 'visible', timeout: 15000});
  await openBtn.click();
  await page.waitForFunction(() => !document.body.classList.contains('is-project-hub'), null, {timeout: 15000});
}

async function openView(page, targetView) {
  if (targetView === 'library') {
    if (await page.evaluate(() => document.body.classList.contains('is-project-hub') || (typeof view !== 'undefined' && view === 'library'))) {
      return;
    }
    const backBtn = page.locator('#topBackHubBtn');
    if (await backBtn.isVisible()) {
      await backBtn.click();
      return;
    }
    const legacy = page.locator('[data-view="library"]');
    if (await legacy.isVisible()) {
      await legacy.click();
      return;
    }
    await backBtn.waitFor({state: 'visible', timeout: 10000});
    await backBtn.click();
    return;
  }

  if (await page.evaluate(() => document.body.classList.contains('is-project-hub'))) {
    await enterDefaultProject(page);
  }

  if (targetView === 'editor') {
    const topWrite = page.locator('#topWriteBtn');
    if (await topWrite.isVisible()) {
      await topWrite.click();
      return;
    }
    const sidebarNav = page.locator('[data-view="editor"]');
    if (await sidebarNav.isVisible()) {
      await sidebarNav.click();
      return;
    }
    await topWrite.waitFor({state: 'visible', timeout: 10000});
    await topWrite.click();
    return;
  }

  const sidebarNav = page.locator(`[data-view="${targetView}"]`);
  if (await sidebarNav.isVisible()) {
    await sidebarNav.click();
    return;
  }

  const menuItem = page.locator(`#topModulesMenu [data-top-view="${targetView}"]`);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 20)));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!await menuItem.isVisible()) {
      const modulesBtn = page.locator('#topModulesBtn');
      await modulesBtn.waitFor({state: 'visible', timeout: 10000});
      await modulesBtn.click();
      await menuItem.waitFor({state: 'visible', timeout: 5000});
    }
    try {
      await menuItem.click({timeout: 5000});
      return;
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
}

async function clickExportAction(page, selector) {
  const item = page.locator(selector);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 20)));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!await item.isVisible()) {
      const menuBtn = page.locator('#topExportMenuBtn');
      await menuBtn.waitFor({state: 'visible', timeout: 10000});
      await menuBtn.click();
      await item.waitFor({state: 'visible', timeout: 5000});
    }
    try {
      await item.click({timeout: 8000});
      return;
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
}

async function clickProjectProfile(page) {
  const legacy = page.locator('#editProjectBtn');
  if (await legacy.isVisible()) {
    await legacy.click();
    return;
  }
  const pill = page.locator('#topBookTitlePill');
  if (await pill.isVisible()) {
    await pill.click();
    return;
  }
  const item = page.locator('#topModulesMenu [data-top-project-profile]');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 20)));
  const modulesBtn = page.locator('#topModulesBtn');
  await modulesBtn.waitFor({state: 'visible', timeout: 10000});
  await modulesBtn.click();
  await item.waitFor({state: 'visible', timeout: 5000});
  await item.click();
}

async function openWorkbenchSection(page, sectionId) {
  const reopen = page.locator('[data-right-pane-reopen]');
  if (await reopen.isVisible()) {
    await reopen.click();
  }
  const results = page.locator('#workbenchResults');
  if (await results.isVisible()) {
    const section = page.locator('#' + sectionId);
    if (!await section.isVisible()) {
      const tab = page.locator(`#workbenchResults [data-rail-section="${sectionId}"]`);
      await tab.waitFor({state: 'visible', timeout: 5000});
      await tab.click();
    }
    await section.waitFor({state: 'visible', timeout: 5000});
    return;
  }
  const chatBtn = page.locator(`#agentChat [data-chat-result="${sectionId}"]`);
  if (await chatBtn.isVisible()) {
    await chatBtn.click();
    await page.locator('#' + sectionId).waitFor({state: 'visible', timeout: 5000});
    return;
  }
  const modeTab = page.locator('#agentChat [data-right-pane-tab="results"]');
  if (await modeTab.isVisible()) {
    await modeTab.click();
    await results.waitFor({state: 'visible', timeout: 5000});
    const section = page.locator('#' + sectionId);
    if (!await section.isVisible()) {
      await page.locator(`#workbenchResults [data-rail-section="${sectionId}"]`).click();
    }
    await section.waitFor({state: 'visible', timeout: 5000});
    return;
  }
  await chatBtn.click();
  await page.locator('#' + sectionId).waitFor({state: 'visible', timeout: 5000});
}

async function closeWorkbenchResults(page) {
  const results = page.locator('#workbenchResults');
  if (!await results.isVisible()) return;
  const closeBtn = page.locator('#workbenchResults [data-workbench-results-close]');
  if (await closeBtn.isVisible()) {
    await closeBtn.click();
  } else {
    const chatTab = page.locator('#workbenchResults [data-right-pane-tab="chat"]');
    if (await chatTab.isVisible()) await chatTab.click();
  }
  await results.waitFor({state: 'hidden', timeout: 5000});
}

async function openChapterAnalysis(page) {
  const direct = page.locator('[data-action="chapterAnalysis"]');
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  const moreSummary = page.locator('details.studio-toolbar-more > summary');
  if (await moreSummary.isVisible()) {
    await moreSummary.click();
    const item = page.locator('.studio-toolbar-more-panel [data-action="chapterAnalysis"]');
    await item.waitFor({state: 'visible', timeout: 5000});
    await item.click();
    return;
  }
  await openView(page, 'memory');
  await direct.waitFor({state: 'visible', timeout: 10000});
  await direct.click();
}

module.exports = {
  enterDefaultProject,
  openView,
  clickExportAction,
  clickProjectProfile,
  openWorkbenchSection,
  closeWorkbenchResults,
  openChapterAnalysis,
};
